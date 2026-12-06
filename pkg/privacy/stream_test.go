package privacy

import (
	"fmt"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
)

func TestPrivacyStreamSplitReferencesAcrossProtocols(t *testing.T) {
	for _, protocol := range []string{"chat", "claude", "responses", "gemini", "arguments"} {
		t.Run(protocol, func(t *testing.T) {
			session := NewSession()
			secret := "fixture-中文-\"quote\\slash\nline"
			require.NoError(t, session.Add(secret))
			ref := session.Mask(secret)
			stream := &Stream{Session: session, RestoreTools: true}
			var wire, output strings.Builder
			chunks := []string{"before " + ref[:3], ref[3:19], ref[19:] + " after"}
			if protocol == "arguments" {
				chunks = []string{`{"password":"` + ref[:3], ref[3:19], ref[19:] + `"}`}
			}
			for _, chunk := range chunks {
				encoded, err := common.Marshal(chunk)
				require.NoError(t, err)
				var event string
				switch protocol {
				case "chat":
					event = fmt.Sprintf(`{"choices":[{"index":1,"delta":{"content":%s}}]}`, encoded)
				case "claude":
					event = fmt.Sprintf(`{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":%s}}`, encoded)
				case "responses":
					event = fmt.Sprintf(`{"type":"response.output_text.delta","output_index":0,"content_index":0,"delta":%s}`, encoded)
				case "gemini":
					event = fmt.Sprintf(`{"candidates":[{"index":0,"content":{"parts":[{"text":%s}]}}]}`, encoded)
				case "arguments":
					event = fmt.Sprintf(`{"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":%s}}]}}]}`, encoded)
				}
				wire.WriteString("data: " + event + "\r\n\r\n")
			}
			wire.WriteString("data: [DONE]\n\n")
			// A network write can end inside UTF-8, JSON escapes or an SSE delimiter.
			for _, b := range []byte(wire.String()) {
				out, err := stream.Write([]byte{b}, false)
				require.NoError(t, err)
				output.Write(out)
			}
			out, err := stream.Write(nil, true)
			require.NoError(t, err)
			output.Write(out)
			var content strings.Builder
			for _, event := range strings.Split(output.String(), "\n\n") {
				data := strings.TrimPrefix(event, "data: ")
				if !gjson.Valid(data) {
					continue
				}
				path := map[string]string{"chat": "choices.0.delta.content", "claude": "delta.text", "responses": "delta", "gemini": "candidates.0.content.parts.0.text", "arguments": "choices.0.delta.tool_calls.0.function.arguments"}[protocol]
				content.WriteString(gjson.Get(data, path).String())
			}
			if protocol == "arguments" {
				require.True(t, gjson.Valid(content.String()), content.String())
				assert.Equal(t, secret, gjson.Get(content.String(), "password").String())
			} else {
				assert.Equal(t, "before "+secret+" after", content.String())
			}
			assert.Contains(t, output.String(), "data: [DONE]")
		})
	}
}

func TestPrivacyStreamParallelToolsAndTerminalPartial(t *testing.T) {
	s := NewSession()
	require.NoError(t, s.Add("fixture-A"))
	require.NoError(t, s.Add("fixture-B"))
	a, b := s.Mask("fixture-A"), s.Mask("fixture-B")
	stream := &Stream{Session: s, RestoreTools: true}
	var output strings.Builder
	for _, item := range []struct {
		index int
		text  string
	}{{0, a[:20]}, {1, b[:20]}, {0, a[20:]}, {1, b[20:]}} {
		data, err := common.Marshal(map[string]any{"choices": []any{map[string]any{"index": item.index, "delta": map[string]any{"content": item.text}}}})
		require.NoError(t, err)
		out, err := stream.Write([]byte("data: "+string(data)+"\n\n"), false)
		require.NoError(t, err)
		output.Write(out)
	}
	assert.Contains(t, output.String(), "fixture-A")
	assert.Contains(t, output.String(), "fixture-B")
	out, err := stream.Write([]byte("data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"literal __NA_\"}}]}\n\ndata: [DONE]\n\n"), true)
	require.NoError(t, err)
	assert.Contains(t, string(out), "literal __NA_")
}

func TestPrivacyStreamScriptAfterCompletedText(t *testing.T) {
	for _, tc := range []struct{ name, delta, done, next string }{
		{"responses_text", `{"type":"response.reasoning_summary_text.delta","output_index":0,"delta":"summary_"}`, `{"type":"response.reasoning_summary_text.done","output_index":0}`, `{"type":"response.custom_tool_call_input.delta","output_index":1,"delta":"count += 1\n"}`},
		{"responses_item", `{"type":"response.output_text.delta","output_index":0,"delta":"summary_"}`, `{"type":"response.output_item.done","output_index":0}`, `{"type":"response.function_call_arguments.delta","output_index":1,"delta":"count += 1\n"}`},
		{"messages_block", `{"type":"content_block_delta","index":0,"delta":{"text":"summary_"}}`, `{"type":"content_block_stop","index":0}`, `{"type":"content_block_delta","index":1,"delta":{"partial_json":"count += 1\n"}}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := NewSession()
			require.NoError(t, s.AddDeclared("fixture-value"))
			stream := &Stream{Session: s}
			out, err := stream.Write([]byte("data: "+tc.delta+"\n\ndata: "+tc.done+"\n\n"), false)
			require.NoError(t, err)
			assert.Contains(t, string(out), "summary_")
			// One more event than the pending-frame budget, without ending the response.
			out, err = stream.Write([]byte(strings.Repeat("data: "+tc.next+"\n\n", 513)), false)
			require.NoError(t, err)
			assert.Equal(t, 513, strings.Count(string(out), "count += 1"))
		})
	}
}

func TestPrivacyStreamDoneDoesNotFinishAnotherItem(t *testing.T) {
	s := NewSession()
	require.NoError(t, s.AddDeclared("fixture-value"))
	ref := s.Mask("fixture-value")
	stream := &Stream{Session: s}
	wire := fmt.Sprintf("data: {\"type\":\"response.output_text.delta\",\"output_index\":12,\"delta\":%q}\n\ndata: {\"type\":\"response.output_item.done\",\"output_index\":1}\n\ndata: {\"type\":\"response.output_text.delta\",\"output_index\":12,\"delta\":%q}\n\n", ref[:12], ref[12:])
	out, err := stream.Write([]byte(wire), false)
	require.NoError(t, err)
	assert.Contains(t, string(out), "fixture-value")
	assert.NotContains(t, string(out), ref[:12])
}
