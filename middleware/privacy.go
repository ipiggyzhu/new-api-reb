package middleware

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/pkg/privacy"
	relayconstant "github.com/QuantumNous/new-api/relay/constant"
	"github.com/QuantumNous/new-api/setting/system_setting"
	"github.com/gin-gonic/gin"
)

var privacySessions *privacy.Store
var privacyStoreError error
var privacyStoreMu sync.Mutex
var largePrivacyRequest = make(chan struct{}, 1)

func getPrivacyStore() (*privacy.Store, error) {
	privacyStoreMu.Lock()
	defer privacyStoreMu.Unlock()
	if privacySessions == nil && privacyStoreError == nil {
		privacySessions, privacyStoreError = privacy.NewStoreWithSecret(1024, 30*time.Minute, common.CryptoSecret)
	}
	return privacySessions, privacyStoreError
}

// PromptPrivacy must run after authentication and before any body caching,
// distribution, token counting, billing, or debug logging.
func PromptPrivacy() gin.HandlerFunc {
	return func(c *gin.Context) {
		cfg := *system_setting.GetPrivacySetting()
		mode := c.GetHeader("X-New-Api-Privacy")
		if !cfg.Enabled && mode == "" {
			c.Next()
			return
		}
		if mode != "" && mode != "on" {
			privacyAbort(c, http.StatusBadRequest, "privacy_invalid_mode", "X-New-Api-Privacy must be on")
			return
		}
		// A request that asks for protection itself is refused when the promise
		// cannot be kept. The site-wide switch covers every route of the gateway,
		// so there it protects the text it can read and lets the rest through,
		// answering "bypass" for a request it did not inspect.
		bestEffort := mode == ""
		allowBypass := bestEffort
		switch relayconstant.Path2RelayMode(c.Request.URL.Path) {
		case relayconstant.RelayModeChatCompletions, relayconstant.RelayModeCompletions, relayconstant.RelayModeResponses, relayconstant.RelayModeResponsesCompact, relayconstant.RelayModeGemini:
			allowBypass = false
		}
		if c.FullPath() == "/v1/messages" {
			allowBypass = false
		}
		contentType := c.GetHeader("Content-Type")
		mediaType, _, mediaErr := mime.ParseMediaType(contentType)
		isJSON := mediaErr == nil && mediaType == "application/json"
		if c.GetHeader("Upgrade") != "" || c.GetHeader("Sec-WebSocket-Key") != "" || c.Request.Method != http.MethodPost || !isJSON {
			// A malformed or lookalike JSON type must not turn protection into a bypass.
			if !allowBypass || !isJSON && strings.HasPrefix(strings.ToLower(strings.TrimSpace(contentType)), "application/json") {
				privacyAbort(c, http.StatusBadRequest, "privacy_unsupported_request", privacy.ErrUnsupported.Error())
				return
			}
			c.Header("X-New-Api-Privacy", "bypass")
			c.Next()
			return
		}
		// Downstream binding is case-sensitive. Preserve the original parameters
		// for privacy inspection and normalize only the media type itself.
		base, _, _ := strings.Cut(contentType, ";")
		c.Request.Header.Set("Content-Type", mediaType+contentType[len(base):])
		store, storeErr := getPrivacyStore()
		if storeErr != nil || c.GetInt("id") <= 0 {
			privacyAbort(c, http.StatusServiceUnavailable, "privacy_unavailable", "privacy unavailable")
			return
		}
		incoming := c.Request.Body
		limit := privacy.BodyLimit()
		var buffer bytes.Buffer
		_, err := io.CopyN(&buffer, incoming, min(4<<20, limit)+1)
		if err == nil && int64(buffer.Len()) <= limit {
			// Reserve before buffering the remainder, even for compressed or
			// chunked requests whose original size is unknown.
			select {
			case largePrivacyRequest <- struct{}{}:
				defer func() { <-largePrivacyRequest }()
			default:
				_ = incoming.Close()
				c.Header("Retry-After", "2")
				privacyAbort(c, http.StatusServiceUnavailable, "privacy_busy", "another large protected request is in progress; retry shortly")
				return
			}
			_, err = buffer.ReadFrom(io.LimitReader(incoming, limit+1-int64(buffer.Len())))
		}
		body := buffer.Bytes()
		_ = incoming.Close()
		if (err != nil && err != io.EOF) || int64(len(body)) > limit {
			privacyAbort(c, http.StatusRequestEntityTooLarge, "privacy_body_limit", fmt.Sprintf("protected request could not be read within the %d MiB body limit", limit>>20))
			return
		}
		var object map[string]json.RawMessage
		if common.Unmarshal(body, &object) != nil || object == nil {
			if !allowBypass {
				privacyAbort(c, http.StatusBadRequest, "privacy_invalid_json", "invalid privacy JSON request")
				return
			}
			// The route's own handler decides what a malformed body deserves.
			c.Request.Body = io.NopCloser(bytes.NewReader(body))
			c.Header("X-New-Api-Privacy", "bypass")
			c.Next()
			return
		}
		defer clear(body)
		var input struct {
			SensitiveValues []string `json:"sensitive_values"`
		}
		if raw, ok := object["new_api_privacy"]; ok {
			if common.Unmarshal(raw, &input) != nil {
				privacyAbort(c, http.StatusBadRequest, "privacy_invalid_options", "invalid new_api_privacy options")
				return
			}
			delete(object, "new_api_privacy")
		}
		toolMode := c.GetHeader("X-New-Api-Privacy-Tools")
		if toolMode != "" && toolMode != "opaque" && toolMode != "restore" {
			privacyAbort(c, http.StatusBadRequest, "privacy_invalid_tools_mode", "X-New-Api-Privacy-Tools must be opaque or restore")
			return
		}
		restoreTools := cfg.RestoreToolArguments
		if toolMode != "" {
			restoreTools = toolMode == "restore"
		}
		sessionID := c.GetHeader("X-New-Api-Privacy-Session")
		if raw := object["previous_response_id"]; !bestEffort && len(raw) > 0 && string(raw) != "null" && string(raw) != `""` && sessionID == "" {
			privacyAbort(c, http.StatusConflict, "privacy_session_required", "previous_response_id requires X-New-Api-Privacy-Session from the preceding response")
			return
		}
		owner := fmt.Sprintf("%d:%d", c.GetInt("id"), c.GetInt("token_id"))
		session, sessionID, err := store.Open(owner, sessionID)
		if err != nil {
			privacyAbort(c, http.StatusConflict, "privacy_session_unavailable", privacy.ErrSession.Error())
			return
		}
		session.ProtectIPs = cfg.ProtectIPs
		session.BestEffort = bestEffort
		defer session.Clear()
		for _, value := range input.SensitiveValues {
			if err := session.AddDeclared(value); err != nil {
				code := "privacy_limit"
				if errors.Is(err, privacy.ErrDeclaredValue) {
					code = "privacy_invalid_declared_value"
				}
				privacyAbort(c, http.StatusBadRequest, code, err.Error())
				return
			}
		}
		data, err := common.Marshal(object)
		if err == nil && !bestEffort {
			err = privacy.ValidateTextRequest(data)
		}
		if err != nil {
			privacyAbort(c, http.StatusBadRequest, "privacy_unsupported_content", "privacy requires valid text content and client-side tools")
			return
		}
		protected, err := session.ProtectJSON(data, privacy.Options{ProtectIPs: cfg.ProtectIPs})
		clear(data)
		if err != nil {
			privacyProtectionAbort(c, err)
			return
		}
		privacyOptions := privacy.Options{ProtectIPs: cfg.ProtectIPs}
		bodySecrets := len(session.Values)
		c.Request.URL.RawQuery, err = session.ProtectQuery(c.Request.URL.RawQuery, privacyOptions)
		if err != nil {
			privacyAbort(c, http.StatusBadRequest, "privacy_protection_failed", err.Error())
			return
		}
		c.Request.URL.Path, err = session.ProtectText("url", c.Request.URL.Path, privacyOptions)
		if err != nil {
			privacyAbort(c, http.StatusBadRequest, "privacy_protection_failed", err.Error())
			return
		}
		c.Request.URL.RawPath = ""
		c.Request.RequestURI = c.Request.URL.EscapedPath()
		if c.Request.URL.RawQuery != "" {
			c.Request.RequestURI += "?" + c.Request.URL.RawQuery
		}
		for name, values := range c.Request.Header {
			switch strings.ToLower(name) {
			case "authorization", "x-api-key", "api-key", "x-goog-api-key", "x-new-api-privacy", "x-new-api-privacy-session", "x-new-api-privacy-tools":
				continue
			default:
				for i, value := range values {
					prefix := ""
					if strings.EqualFold(name, "Content-Type") {
						// Keep the downstream parser's media type intact; parameters
						// use the same discovery and references as body text.
						separator := strings.IndexByte(value, ';')
						if separator < 0 {
							continue
						}
						prefix, value = value[:separator+1], value[separator+1:]
					}
					values[i], err = session.ProtectText(name, value, privacyOptions)
					if err != nil {
						privacyAbort(c, http.StatusBadRequest, "privacy_protection_failed", err.Error())
						return
					}
					values[i] = prefix + values[i]
				}
			}
		}
		// Only URL or header discoveries made after the body scan require
		// revisiting its values. The session is still local to this handler.
		if len(session.Values) != bodySecrets {
			finalProtected, err := session.MaskJSON(protected)
			clear(protected)
			if err != nil {
				privacyProtectionAbort(c, err)
				return
			}
			protected = finalProtected
		}
		if err = store.Save(owner, sessionID, session); err != nil {
			privacyAbort(c, http.StatusServiceUnavailable, "privacy_session_limit", "privacy session capacity exceeded")
			return
		}
		// Clear every legacy raw-body cache. Retries and passthrough read only
		// protected bytes; original input is never handed to disk BodyStorage.
		common.CleanupBodyStorage(c)
		c.Set(common.KeyRequestBody, nil)
		c.Set(gin.BodyBytesKey, nil)
		c.Request.Body = io.NopCloser(bytes.NewReader(protected))
		c.Request.GetBody = func() (io.ReadCloser, error) { return io.NopCloser(bytes.NewReader(protected)), nil }
		c.Request.ContentLength = int64(len(protected))
		c.Request.Header.Set("Content-Length", fmt.Sprint(len(protected)))
		c.Request.Header.Del("X-New-Api-Privacy")
		c.Request.Header.Del("X-New-Api-Privacy-Session")
		c.Request.Header.Del("X-New-Api-Privacy-Tools")
		c.Set(privacy.ContextKey, session)
		c.Header("X-New-Api-Privacy", "on")
		c.Header("X-New-Api-Privacy-Session", sessionID)
		c.Header("Cache-Control", "no-store")
		toolsMode := "opaque"
		if restoreTools {
			toolsMode = "restore"
		}
		c.Header("X-New-Api-Privacy-Tools", toolsMode)
		original := c.Writer
		writer := &privacyResponseWriter{ResponseWriter: original, session: session, restoreTools: restoreTools}
		c.Writer = writer
		defer func() { c.Writer = original }()
		c.Next()
		_ = c.Request.Body.Close()
		defer clear(protected)
		// Only ciphertext is kept across requests. Egress sanitization can add
		// references for channel-provided system prompts/parameter overrides.
		if err := store.Save(owner, sessionID, session); err != nil {
			// The initial mapping is already saved; do not log any secret material.
			common.SysError("privacy session update failed")
		}
		if err := writer.finish(); err != nil {
			common.SysError("privacy response encoding failed")
		}
	}
}

func privacyAbort(c *gin.Context, status int, code, message string) {
	c.AbortWithStatusJSON(status, gin.H{"type": "error", "error": gin.H{"type": code, "code": code, "message": message}})
}

func privacyProtectionAbort(c *gin.Context, err error) {
	if errors.Is(err, privacy.ErrBodyLimit) {
		privacyAbort(c, http.StatusRequestEntityTooLarge, "privacy_body_limit", err.Error())
		return
	}
	privacyAbort(c, http.StatusBadRequest, "privacy_protection_failed", err.Error())
}

type privacyResponseWriter struct {
	gin.ResponseWriter
	mu           sync.Mutex
	session      *privacy.Session
	restoreTools bool
	stream       *privacy.Stream
	body         []byte
	failed       error
	// direct is set once the response turned out to be something this layer
	// does not rewrite; from then on it is written as it comes.
	direct bool
}

// unreadable reports a response that carries no text to restore: generated
// speech, images and other files. Buffering it would delay or truncate it.
func (w *privacyResponseWriter) unreadable() bool {
	if w.direct {
		return true
	}
	contentType := strings.ToLower(w.Header().Get("Content-Type"))
	for _, prefix := range []string{"audio/", "image/", "video/", "application/octet-stream", "application/pdf", "application/zip"} {
		if strings.HasPrefix(contentType, prefix) {
			return true
		}
	}
	return false
}

func (w *privacyResponseWriter) Write(data []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.failed != nil {
		return 0, w.failed
	}
	if w.unreadable() {
		w.direct = true
		return w.ResponseWriter.Write(data)
	}
	w.Header().Del("Content-Length")
	if strings.HasPrefix(w.Header().Get("Content-Type"), "text/event-stream") {
		if w.stream == nil {
			w.stream = &privacy.Stream{Session: w.session, RestoreTools: w.restoreTools}
		}
		out, err := w.stream.Write(data, false)
		if err == nil && len(out) > 0 {
			_, err = w.ResponseWriter.Write(out)
		}
		w.failed = err
		if err != nil {
			return 0, err
		}
	} else {
		if len(w.body)+len(data) > 16<<20 {
			if !w.session.BestEffort {
				w.failed = privacy.ErrLimit
				return 0, w.failed
			}
			// Several generated images in one JSON answer outgrow the buffer;
			// deliver them unrestored rather than fail a paid request.
			w.direct = true
			if _, err := w.ResponseWriter.Write(w.body); err != nil {
				w.failed = err
				return 0, err
			}
			w.body = nil
			return w.ResponseWriter.Write(data)
		}
		w.body = append(w.body, data...)
	}
	return len(data), nil
}

func (w *privacyResponseWriter) WriteString(value string) (int, error) { return w.Write([]byte(value)) }

func (w *privacyResponseWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func (w *privacyResponseWriter) Flush() {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.unreadable() {
		w.ResponseWriter.Flush()
		return
	}
	w.Header().Del("Content-Length")
	// Keep deferred JSON responses uncommitted; SSE headers may be flushed for
	// heartbeats while a reference waits for its next delta.
	if w.stream != nil || strings.HasPrefix(w.Header().Get("Content-Type"), "text/event-stream") {
		w.ResponseWriter.Flush()
	}
}

func (w *privacyResponseWriter) finish() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.failed != nil {
		if !w.ResponseWriter.Written() {
			w.ResponseWriter.Header().Set("Content-Type", "application/json")
			w.ResponseWriter.WriteHeader(http.StatusBadGateway)
			_, _ = w.ResponseWriter.Write([]byte(`{"error":{"type":"privacy_response_failed","message":"privacy response processing failed"}}`))
		}
		return w.failed
	}
	if w.direct {
		return nil
	}
	w.Header().Del("Content-Length")
	if w.stream != nil {
		out, err := w.stream.Write(nil, true)
		if err != nil {
			return err
		}
		if len(out) > 0 {
			if _, err = w.ResponseWriter.Write(out); err != nil {
				return err
			}
		}
		w.ResponseWriter.Flush()
		return nil
	}
	if len(w.body) == 0 {
		return nil
	}
	contentType := strings.ToLower(w.Header().Get("Content-Type"))
	var out []byte
	var err error
	trimmed := bytes.TrimSpace(w.body)
	if strings.Contains(contentType, "json") || (len(trimmed) > 0 && (trimmed[0] == '{' || trimmed[0] == '[')) {
		out, err = w.session.RestoreJSON(w.body, w.restoreTools)
		if err != nil {
			return errors.New("invalid privacy response JSON")
		}
	} else if strings.HasPrefix(contentType, "text/") {
		out = []byte(w.session.Restore(string(w.body)))
	} else {
		out = w.body
	}
	_, err = w.ResponseWriter.Write(out)
	return err
}
