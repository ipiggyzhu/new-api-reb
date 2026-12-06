/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import { z } from 'zod'

import {
  CHANNEL_STATUS,
  ERROR_MESSAGES,
  MODEL_FETCHABLE_TYPES,
  UPSTREAM_KEEPALIVE_DEFAULT_ACTIVE_WINDOW_MINUTES,
  UPSTREAM_KEEPALIVE_DEFAULT_INTERVAL_MINUTES,
  UPSTREAM_KEEPALIVE_MAX_ACTIVE_WINDOW_MINUTES,
  UPSTREAM_KEEPALIVE_MAX_INTERVAL_MINUTES,
  UPSTREAM_KEEPALIVE_MIN_ACTIVE_WINDOW_MINUTES,
  UPSTREAM_KEEPALIVE_MIN_INTERVAL_MINUTES,
} from '../constants'
import type { Channel, ChannelInfo, UpdateChannelRequest } from '../types'
import {
  CHANNEL_TYPE_ADVANCED_CUSTOM,
  advancedCustomConfigUsesRelativeUpstreamPath,
  parseAdvancedCustomConfig,
  stringifyAdvancedCustomConfig,
  validateAdvancedCustomConfig,
} from './advanced-custom'

// ============================================================================
// Form Validation Schema
// ============================================================================

/**
 * Which client a channel's upstream requests are dressed as.
 *
 * 'off' is the form-level stand-in for the backend's empty string: Radix Select
 * reserves '' as a value, so it cannot be a SelectItem. Named profiles select
 * the client the upstream accepts, independently of the channel's API type.
 *
 * The family names are a stored contract shared with the backend
 * (constant.ClientHeaderFamily*) and the channel-test header presets; renaming
 * one drops whatever is already saved under the old name.
 */
export const SYNTHETIC_CLIENT_HEADER_PROFILES = [
  'off',
  'claude',
  'openai',
  'codex',
  'gemini',
  'generic',
] as const

export type SyntheticClientHeaderProfile =
  (typeof SYNTHETIC_CLIENT_HEADER_PROFILES)[number]

function parseSyntheticClientHeaderProfile(
  parsed: Record<string, unknown>,
  channelType: number
): SyntheticClientHeaderProfile {
  const stored = parsed.synthetic_client_headers_profile
  if (typeof stored === 'string' && stored !== '') {
    const known = SYNTHETIC_CLIENT_HEADER_PROFILES.find(
      (profile) => profile === stored
    )
    if (known) return known
  } else if (!parsed.synthetic_client_headers) {
    return 'off'
  }

  // Compatibility for unmigrated responses: materialize the former default
  // once when loading the form. Changing the channel type must not change it.
  // Mirrors common.ChannelType2APIType and constant.ClientHeaderFamilyForAPIType.
  switch (channelType) {
    case 14:
    case 33:
    case 41:
      return 'claude'
    case 57:
      return 'codex'
    case 24:
      return 'gemini'
    case 4:
    case 11:
    case 15:
    case 16:
    case 17:
    case 18:
    case 20:
    case 21:
    case 23:
    case 25:
    case 26:
    case 27:
    case 34:
    case 35:
    case 37:
    case 38:
    case 39:
    case 40:
    case 42:
    case 43:
    case 44:
    case 45:
    case 46:
    case 47:
    case 48:
    case 49:
    case 51:
    case 53:
    case 56:
    case 58:
      return 'generic'
    default:
      return 'openai'
  }
}

function parseOptionalJson(value: string | undefined): unknown {
  if (!value?.trim()) return undefined
  return JSON.parse(value)
}

function isJsonObjectValue(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isOptionalJsonObject(value: string | undefined): boolean {
  try {
    const parsed = parseOptionalJson(value)
    return parsed === undefined || isJsonObjectValue(parsed)
  } catch {
    return false
  }
}

function isOptionalModelMapping(value: string | undefined): boolean {
  try {
    const parsed = parseOptionalJson(value)
    if (parsed === undefined) return true
    if (!isJsonObjectValue(parsed)) return false
    return Object.values(parsed).every((item) => typeof item === 'string')
  } catch {
    return false
  }
}

function isOptionalStatusCodeMapping(value: string | undefined): boolean {
  try {
    const parsed = parseOptionalJson(value)
    if (parsed === undefined) return true
    if (!isJsonObjectValue(parsed)) return false
    return Object.entries(parsed).every(([from, to]) => {
      const fromCode = Number(from)
      const toCode = Number(to)
      return (
        Number.isInteger(fromCode) &&
        Number.isInteger(toCode) &&
        fromCode >= 100 &&
        fromCode <= 599 &&
        toCode >= 100 &&
        toCode <= 599
      )
    })
  } catch {
    return false
  }
}

function isCodexCredential(value: string | undefined): boolean {
  try {
    const parsed = parseOptionalJson(value)
    if (parsed === undefined) return true
    return (
      isJsonObjectValue(parsed) &&
      typeof parsed.access_token === 'string' &&
      parsed.access_token.trim().length > 0 &&
      typeof parsed.account_id === 'string' &&
      parsed.account_id.trim().length > 0
    )
  } catch {
    return false
  }
}

function isVertexJsonKey(value: string | undefined): boolean {
  try {
    const parsed = parseOptionalJson(value)
    if (parsed === undefined) return true
    if (Array.isArray(parsed)) {
      return parsed.every((item) => isJsonObjectValue(item))
    }
    return isJsonObjectValue(parsed)
  } catch {
    return false
  }
}

function addRequiredIssue(
  ctx: z.RefinementCtx,
  path: string,
  message: string
): void {
  ctx.addIssue({
    code: z.ZodIssueCode.custom,
    path: [path],
    message,
  })
}

export const channelFormSchema = z
  .object({
    name: z.string().min(1, ERROR_MESSAGES.REQUIRED_NAME),
    type: z.number().min(0, ERROR_MESSAGES.REQUIRED_TYPE),
    base_url: z.string().optional(),
    key: z.string(),
    openai_organization: z.string().optional(),
    models: z.string().min(1, ERROR_MESSAGES.REQUIRED_MODELS),
    group: z.array(z.string()).min(1, ERROR_MESSAGES.REQUIRED_GROUP),
    model_mapping: z
      .string()
      .optional()
      .refine(
        isOptionalModelMapping,
        'Model mapping must be a JSON object with string values'
      ),
    priority: z.number().optional(),
    max_concurrency: z
      .number()
      .int()
      .min(0, 'Concurrency limit cannot be negative')
      .optional(),
    weight: z.number().optional(),
    test_model: z.string().optional(),
    auto_ban: z.number().optional(),
    status: z.number(),
    status_code_mapping: z
      .string()
      .optional()
      .refine(
        isOptionalStatusCodeMapping,
        'Status code mapping must use valid HTTP status codes'
      ),
    tag: z.string().optional(),
    remark: z
      .string()
      .max(255, 'Remark must be less than 255 characters')
      .optional(),
    setting: z
      .string()
      .optional()
      .refine(isOptionalJsonObject, ERROR_MESSAGES.INVALID_JSON),
    param_override: z
      .string()
      .optional()
      .refine(isOptionalJsonObject, ERROR_MESSAGES.INVALID_JSON),
    header_override: z
      .string()
      .optional()
      .refine(isOptionalJsonObject, ERROR_MESSAGES.INVALID_JSON),
    settings: z
      .string()
      .optional()
      .refine(isOptionalJsonObject, ERROR_MESSAGES.INVALID_JSON),
    advanced_custom: z.string().optional(),
    other: z.string().optional(),
    // Multi-key options (not sent to backend directly)
    multi_key_mode: z.enum(['single', 'batch', 'multi_to_single']).optional(),
    multi_key_type: z.enum(['random', 'polling']).optional(),
    batch_add_set_key_prefix_2_name: z.boolean().optional(),
    key_mode: z.enum(['append', 'replace']).optional(), // For editing; 'append' converts a single-key channel to multi-key
    // Channel extra settings (stored in setting JSON, not sent directly)
    force_format: z.boolean().optional(),
    thinking_to_content: z.boolean().optional(),
    proxy: z.string().optional(),
    pass_through_body_enabled: z.boolean().optional(),
    responses_reasoning_fallback: z.boolean().optional(),
    // 'off' rather than '' for the same Radix Select reason as the profile below.
    claude_tool_result_images: z
      .enum(['off', 'hoist', 'placeholder'])
      .optional(),
    websocket_transport: z.boolean().optional(),
    synthetic_client_headers: z.boolean().optional(),
    // 'off' rather than '' because Radix Select reserves the empty string as a
    // value; buildSettingJSON maps it back to '' for the backend.
    synthetic_client_headers_profile: z
      .enum(SYNTHETIC_CLIENT_HEADER_PROFILES)
      .optional(),
    cli_version_profile: z.string().optional(),
    // Off: the TLS fingerprint follows the header profile. On: tls_fingerprint
    // replaces only the TLS layer. buildSettingJSON writes '' when off.
    tls_fingerprint_enabled: z.boolean().optional(),
    tls_fingerprint: z.string().optional(),
    // UI-only identity switch. TLS is selected through the CLI version, while
    // saved legacy TLS overrides survive until explicitly reset.
    custom_client_identity_enabled: z.boolean().optional(),
    // Independent key environments: every key wears its own captured CLI
    // version, device and session. The backend assigns the versions.
    key_environments: z.boolean().optional(),
    client_device_seed: z.string().optional(),
    client_session_seed: z.string().optional(),
    system_prompt: z.string().optional(),
    system_prompt_override: z.boolean().optional(),
    // Type-specific settings (stored in settings JSON)
    is_enterprise_account: z.boolean().optional(), // OpenRouter specific
    vertex_key_type: z.enum(['json', 'api_key']).optional(), // Vertex AI specific
    aws_key_type: z.enum(['ak_sk', 'api_key']).optional(), // AWS specific
    azure_responses_version: z.string().optional(), // Azure specific
    // Field passthrough controls (stored in settings JSON)
    allow_service_tier: z.boolean().optional(), // OpenAI/Anthropic
    disable_store: z.boolean().optional(), // OpenAI only
    allow_safety_identifier: z.boolean().optional(), // OpenAI only
    allow_include_obfuscation: z.boolean().optional(), // OpenAI: include usage obfuscation
    allow_inference_geo: z.boolean().optional(), // OpenAI/Anthropic: inference geography
    allow_speed: z.boolean().optional(), // Anthropic: speed mode control
    claude_beta_query: z.boolean().optional(), // Anthropic: beta query passthrough
    disable_task_polling_sleep: z.boolean().optional(),
    // Upstream model update settings (stored in settings JSON)
    upstream_model_update_check_enabled: z.boolean().optional(),
    upstream_model_update_auto_sync_enabled: z.boolean().optional(),
    upstream_model_update_ignored_models: z.string().optional(),
    // Upstream keepalive (stored in settings JSON); bounds match the backend
    upstream_keepalive_enabled: z.boolean().optional(),
    upstream_keepalive_interval_minutes: z
      .number()
      .int()
      .min(
        UPSTREAM_KEEPALIVE_MIN_INTERVAL_MINUTES,
        'Keepalive interval must be at least 5 minutes'
      )
      .max(
        UPSTREAM_KEEPALIVE_MAX_INTERVAL_MINUTES,
        'Keepalive interval must be at most 10080 minutes'
      )
      .optional(),
    upstream_keepalive_active_window_minutes: z
      .number()
      .int()
      .min(
        UPSTREAM_KEEPALIVE_MIN_ACTIVE_WINDOW_MINUTES,
        'Keepalive active window must be at least 5 minutes'
      )
      .max(
        UPSTREAM_KEEPALIVE_MAX_ACTIVE_WINDOW_MINUTES,
        'Keepalive active window must be at most 10080 minutes'
      )
      .optional(),
  })
  .superRefine((data, ctx) => {
    if (
      data.websocket_transport &&
      !data.key_environments &&
      (data.synthetic_client_headers_profile === 'claude' ||
        data.synthetic_client_headers_profile === 'codex') &&
      data.cli_version_profile
        ?.trim()
        .startsWith(`${data.synthetic_client_headers_profile}-`)
    ) {
      addRequiredIssue(
        ctx,
        'cli_version_profile',
        'CLI version profiles require HTTPS HTTP/1.1; disable WebSocket transport'
      )
    }

    if ([3, 8, 36, 45].includes(data.type) && !data.base_url?.trim()) {
      addRequiredIssue(
        ctx,
        'base_url',
        'Base URL is required for this channel type'
      )
    }

    if (data.type === CHANNEL_TYPE_ADVANCED_CUSTOM) {
      const advancedCustomConfig = parseAdvancedCustomConfig(
        data.advanced_custom
      )
      const advancedCustomError =
        validateAdvancedCustomConfig(advancedCustomConfig)
      if (advancedCustomError) {
        addRequiredIssue(ctx, 'advanced_custom', advancedCustomError.message)
      }
      if (
        advancedCustomConfigUsesRelativeUpstreamPath(advancedCustomConfig) &&
        !data.base_url?.trim()
      ) {
        addRequiredIssue(
          ctx,
          'base_url',
          'Base URL is required when an advanced route uses an upstream path'
        )
      }
    }

    if ([3, 18, 21, 39, 41, 49].includes(data.type) && !data.other?.trim()) {
      addRequiredIssue(
        ctx,
        'other',
        'This channel type requires additional configuration'
      )
    }

    if (data.type === 57) {
      if (data.multi_key_mode && data.multi_key_mode !== 'single') {
        addRequiredIssue(
          ctx,
          'multi_key_mode',
          'Codex channels do not support batch creation'
        )
      }
      if (data.key?.trim() && !isCodexCredential(data.key)) {
        addRequiredIssue(
          ctx,
          'key',
          'Codex credential must be a JSON object with access_token and account_id'
        )
      }
    }

    if (
      data.type === 41 &&
      data.vertex_key_type === 'json' &&
      data.key?.trim() &&
      !isVertexJsonKey(data.key)
    ) {
      addRequiredIssue(
        ctx,
        'key',
        'Vertex AI service account key must be valid JSON'
      )
    }

    if (
      data.type === 41 &&
      data.vertex_key_type === 'api_key' &&
      data.multi_key_mode &&
      data.multi_key_mode !== 'single'
    ) {
      addRequiredIssue(
        ctx,
        'multi_key_mode',
        'Vertex AI API Key mode does not support batch creation'
      )
    }
  })

export type ChannelFormValues = z.infer<typeof channelFormSchema>

// ============================================================================
// Default Form Values
// ============================================================================

export const CHANNEL_FORM_DEFAULT_VALUES: ChannelFormValues = {
  name: '',
  type: 1,
  base_url: '',
  key: '',
  openai_organization: '',
  models: '',
  group: ['default'],
  model_mapping: '',
  priority: 0,
  max_concurrency: 0,
  weight: 0,
  test_model: '',
  auto_ban: 1,
  status: CHANNEL_STATUS.ENABLED,
  status_code_mapping: '',
  tag: '',
  remark: '',
  setting: '',
  param_override: '',
  header_override: '',
  settings: '{}',
  other: '',
  multi_key_mode: 'single',
  multi_key_type: 'random',
  batch_add_set_key_prefix_2_name: false,
  key_mode: 'append',
  // Channel extra settings
  force_format: false,
  thinking_to_content: false,
  proxy: '',
  pass_through_body_enabled: false,
  responses_reasoning_fallback: false,
  claude_tool_result_images: 'off',
  websocket_transport: false,
  synthetic_client_headers: false,
  synthetic_client_headers_profile: 'off',
  cli_version_profile: '',
  tls_fingerprint_enabled: false,
  tls_fingerprint: '',
  custom_client_identity_enabled: false,
  key_environments: false,
  client_device_seed: '',
  client_session_seed: '',
  system_prompt: '',
  system_prompt_override: false,
  // Type-specific settings
  is_enterprise_account: false,
  vertex_key_type: 'json',
  aws_key_type: 'ak_sk',
  azure_responses_version: '',
  // Field passthrough controls
  allow_service_tier: false,
  disable_store: false,
  allow_safety_identifier: false,
  allow_include_obfuscation: false,
  allow_inference_geo: false,
  allow_speed: false,
  claude_beta_query: false,
  disable_task_polling_sleep: false,
  upstream_model_update_check_enabled: false,
  upstream_model_update_auto_sync_enabled: false,
  upstream_model_update_ignored_models: '',
  upstream_keepalive_enabled: false,
  upstream_keepalive_interval_minutes:
    UPSTREAM_KEEPALIVE_DEFAULT_INTERVAL_MINUTES,
  upstream_keepalive_active_window_minutes:
    UPSTREAM_KEEPALIVE_DEFAULT_ACTIVE_WINDOW_MINUTES,
  advanced_custom: '',
}

// ============================================================================
// Transform Functions
// ============================================================================

/**
 * Transform Channel from API to Form default values
 */
export function transformChannelToFormDefaults(
  channel: Channel
): ChannelFormValues {
  // Parse channel extra settings from setting field
  let extraSettings = {
    force_format: false,
    thinking_to_content: false,
    proxy: '',
    pass_through_body_enabled: false,
    responses_reasoning_fallback: false,
    claude_tool_result_images: 'off' as 'off' | 'hoist' | 'placeholder',
    websocket_transport: false,
    synthetic_client_headers: false,
    synthetic_client_headers_profile: 'off' as SyntheticClientHeaderProfile,
    cli_version_profile: '',
    tls_fingerprint_enabled: false,
    tls_fingerprint: '',
    custom_client_identity_enabled: false,
    key_environments: false,
    client_device_seed: '',
    client_session_seed: '',
    system_prompt: '',
    system_prompt_override: false,
  }

  if (channel.setting) {
    try {
      const parsed = JSON.parse(channel.setting)
      const tlsFingerprint =
        typeof parsed.tls_fingerprint === 'string'
          ? parsed.tls_fingerprint.trim()
          : ''
      const deviceSeed =
        typeof parsed.client_device_seed === 'string'
          ? parsed.client_device_seed.trim()
          : ''
      const sessionSeed =
        typeof parsed.client_session_seed === 'string'
          ? parsed.client_session_seed.trim()
          : ''
      extraSettings = {
        force_format: parsed.force_format || false,
        thinking_to_content: parsed.thinking_to_content || false,
        proxy: parsed.proxy || '',
        pass_through_body_enabled: parsed.pass_through_body_enabled || false,
        responses_reasoning_fallback:
          parsed.responses_reasoning_fallback || false,
        claude_tool_result_images:
          parsed.claude_tool_result_images === 'hoist' ||
          parsed.claude_tool_result_images === 'placeholder'
            ? parsed.claude_tool_result_images
            : 'off',
        websocket_transport: parsed.websocket_transport || false,
        synthetic_client_headers: parsed.synthetic_client_headers || false,
        synthetic_client_headers_profile: parseSyntheticClientHeaderProfile(
          parsed,
          channel.type
        ),
        cli_version_profile:
          typeof parsed.cli_version_profile === 'string'
            ? parsed.cli_version_profile.trim()
            : '',
        tls_fingerprint_enabled: tlsFingerprint !== '',
        tls_fingerprint: tlsFingerprint,
        custom_client_identity_enabled: deviceSeed !== '' || sessionSeed !== '',
        key_environments: parsed.key_environments === true,
        client_device_seed: deviceSeed,
        client_session_seed: sessionSeed,
        system_prompt: parsed.system_prompt || '',
        system_prompt_override: parsed.system_prompt_override || false,
      }
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('Failed to parse channel setting:', error)
    }
  }

  // Parse type-specific settings from settings field
  let vertexKeyType: 'json' | 'api_key' = 'json'
  let azureResponsesVersion = ''
  let isEnterpriseAccount = false
  let awsKeyType: 'ak_sk' | 'api_key' = 'ak_sk'
  let allowServiceTier = false
  let disableStore = false
  let allowSafetyIdentifier = false
  let allowIncludeObfuscation = false
  let allowInferenceGeo = false
  let allowSpeed = false
  let claudeBetaQuery = false
  let disableTaskPollingSleep = false
  let upstreamModelUpdateCheckEnabled = false
  let upstreamModelUpdateAutoSyncEnabled = false
  let upstreamModelUpdateIgnoredModels = ''
  let upstreamKeepaliveEnabled = false
  let upstreamKeepaliveIntervalMinutes =
    UPSTREAM_KEEPALIVE_DEFAULT_INTERVAL_MINUTES
  let upstreamKeepaliveActiveWindowMinutes =
    UPSTREAM_KEEPALIVE_DEFAULT_ACTIVE_WINDOW_MINUTES
  let advancedCustom = ''

  if (channel.settings) {
    try {
      const parsed = JSON.parse(channel.settings)
      vertexKeyType = parsed.vertex_key_type || 'json'
      azureResponsesVersion = parsed.azure_responses_version || ''
      isEnterpriseAccount = parsed.openrouter_enterprise === true
      awsKeyType = parsed.aws_key_type || 'ak_sk'
      allowServiceTier = parsed.allow_service_tier === true
      disableStore = parsed.disable_store === true
      allowSafetyIdentifier = parsed.allow_safety_identifier === true
      allowIncludeObfuscation = parsed.allow_include_obfuscation === true
      allowInferenceGeo = parsed.allow_inference_geo === true
      allowSpeed = parsed.allow_speed === true
      claudeBetaQuery = parsed.claude_beta_query === true
      disableTaskPollingSleep = parsed.disable_task_polling_sleep === true
      upstreamModelUpdateCheckEnabled =
        parsed.upstream_model_update_check_enabled === true
      upstreamModelUpdateAutoSyncEnabled =
        parsed.upstream_model_update_auto_sync_enabled === true
      upstreamModelUpdateIgnoredModels = Array.isArray(
        parsed.upstream_model_update_ignored_models
      )
        ? parsed.upstream_model_update_ignored_models.join(',')
        : ''
      upstreamKeepaliveEnabled = parsed.upstream_keepalive_enabled === true
      // 0 or absent means the backend default
      if (
        typeof parsed.upstream_keepalive_interval_minutes === 'number' &&
        parsed.upstream_keepalive_interval_minutes > 0
      ) {
        upstreamKeepaliveIntervalMinutes =
          parsed.upstream_keepalive_interval_minutes
      }
      if (
        typeof parsed.upstream_keepalive_active_window_minutes === 'number' &&
        parsed.upstream_keepalive_active_window_minutes > 0
      ) {
        upstreamKeepaliveActiveWindowMinutes =
          parsed.upstream_keepalive_active_window_minutes
      }
      if (parsed.advanced_custom) {
        advancedCustom = stringifyAdvancedCustomConfig(parsed.advanced_custom)
      }
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('Failed to parse channel settings:', error)
    }
  }

  return {
    name: channel.name || '',
    type: channel.type,
    base_url: channel.base_url || '',
    key: '', // Never populate key from backend for security
    openai_organization: channel.openai_organization || '',
    models: channel.models || '',
    group: parseGroups(channel.group || 'default'),
    model_mapping: channel.model_mapping || '',
    priority: channel.priority || 0,
    max_concurrency: channel.max_concurrency || 0,
    weight: channel.weight || 0,
    test_model: channel.test_model || '',
    auto_ban: channel.auto_ban ?? 1,
    status: channel.status,
    status_code_mapping: channel.status_code_mapping || '',
    tag: channel.tag || '',
    remark: channel.remark || '',
    setting: channel.setting || '',
    param_override: channel.param_override || '',
    header_override: channel.header_override || '',
    settings: channel.settings || '{}',
    other: channel.other || '',
    multi_key_mode: channel.channel_info.is_multi_key
      ? 'multi_to_single'
      : 'single',
    multi_key_type: channel.channel_info.multi_key_mode || 'random',
    batch_add_set_key_prefix_2_name: false,
    // Multi-key channels append by default; a single-key channel keeps replacing
    // its key unless the admin explicitly converts it to multi-key
    key_mode: channel.channel_info.is_multi_key ? 'append' : 'replace',
    // Channel extra settings
    ...extraSettings,
    // Type-specific settings
    is_enterprise_account: isEnterpriseAccount,
    vertex_key_type: vertexKeyType,
    azure_responses_version: azureResponsesVersion,
    aws_key_type: awsKeyType,
    allow_service_tier: allowServiceTier,
    disable_store: disableStore,
    allow_include_obfuscation: allowIncludeObfuscation,
    allow_inference_geo: allowInferenceGeo,
    allow_speed: allowSpeed,
    claude_beta_query: claudeBetaQuery,
    disable_task_polling_sleep: disableTaskPollingSleep,
    allow_safety_identifier: allowSafetyIdentifier,
    upstream_model_update_check_enabled: upstreamModelUpdateCheckEnabled,
    upstream_model_update_auto_sync_enabled: upstreamModelUpdateAutoSyncEnabled,
    upstream_model_update_ignored_models: upstreamModelUpdateIgnoredModels,
    upstream_keepalive_enabled: upstreamKeepaliveEnabled,
    upstream_keepalive_interval_minutes: upstreamKeepaliveIntervalMinutes,
    upstream_keepalive_active_window_minutes:
      upstreamKeepaliveActiveWindowMinutes,
    advanced_custom: advancedCustom,
  }
}

/**
 * Build the setting JSON string from form extra settings
 */
function buildSettingJSON(formData: ChannelFormValues): string {
  const syntheticProfile = formData.synthetic_client_headers_profile ?? 'off'
  const selectedVersion = (formData.cli_version_profile ?? '').trim()
  const cliVersion =
    (syntheticProfile === 'claude' || syntheticProfile === 'codex') &&
    selectedVersion.startsWith(`${syntheticProfile}-`)
      ? selectedVersion
      : ''
  const customIdentity =
    syntheticProfile !== 'off' &&
    formData.custom_client_identity_enabled !== false
  const keyEnvironments =
    (syntheticProfile === 'claude' || syntheticProfile === 'codex') &&
    formData.key_environments === true
  const settingObj = {
    ...JSON.parse(formData.setting?.trim() || '{}'),
    force_format: formData.force_format || false,
    thinking_to_content: formData.thinking_to_content || false,
    proxy: formData.proxy || '',
    pass_through_body_enabled: formData.pass_through_body_enabled || false,
    responses_reasoning_fallback:
      formData.responses_reasoning_fallback || false,
    claude_tool_result_images:
      formData.claude_tool_result_images === 'hoist' ||
      formData.claude_tool_result_images === 'placeholder'
        ? formData.claude_tool_result_images
        : '',
    websocket_transport: formData.websocket_transport || false,
    // Both fields are written together, always. The backend reads the profile
    // and only falls back to the boolean for rows saved before the profile
    // existed — so writing an empty profile while leaving the boolean set would
    // resurrect the old default profile instead of turning it off. Writing the
    // pair also keeps a rollback to the previous image reading the same state.
    synthetic_client_headers: syntheticProfile !== 'off',
    synthetic_client_headers_profile:
      syntheticProfile === 'off' ? '' : syntheticProfile,
    cli_version_profile: cliVersion,
    key_environments: keyEnvironments,
    // Cache lifetime follows the caller now; drop the pool cache mode a
    // channel saved before that still carries.
    key_environment_cache_ttl: undefined,
    // Explicitly overwrite the stored fingerprint when its override is off.
    // In independent mode this is saved for use when that mode is turned off;
    // the selected key's CLI profile controls the effective TLS handshake.
    tls_fingerprint:
      (keyEnvironments || !cliVersion) &&
      syntheticProfile !== 'off' &&
      formData.tls_fingerprint_enabled
        ? (formData.tls_fingerprint ?? '').trim()
        : '',
    client_device_seed: customIdentity
      ? (formData.client_device_seed ?? '').trim()
      : '',
    client_session_seed: customIdentity
      ? (formData.client_session_seed ?? '').trim()
      : '',
    system_prompt: formData.system_prompt || '',
    system_prompt_override: formData.system_prompt_override || false,
  }
  return JSON.stringify(settingObj)
}

/**
 * Build the settings JSON string (for type-specific config like vertex_key_type)
 */
function buildSettingsJSON(formData: ChannelFormValues): string {
  let settingsObj: Record<string, unknown> = {}

  // Try to parse existing settings first
  if (formData.settings && formData.settings !== '{}') {
    try {
      settingsObj = JSON.parse(formData.settings)
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('Failed to parse existing settings:', error)
    }
  }

  // Add vertex_key_type for Vertex AI channels (type 41)
  if (formData.type === 41) {
    settingsObj.vertex_key_type = formData.vertex_key_type || 'json'
  } else if ('vertex_key_type' in settingsObj) {
    delete settingsObj.vertex_key_type
  }

  // Add azure_responses_version for Azure channels (type 3)
  if (formData.type === 3 && formData.azure_responses_version) {
    settingsObj.azure_responses_version = formData.azure_responses_version
  } else if ('azure_responses_version' in settingsObj) {
    delete settingsObj.azure_responses_version
  }

  // Add enterprise account setting for OpenRouter (type 20)
  if (formData.type === 20) {
    settingsObj.openrouter_enterprise = formData.is_enterprise_account === true
  } else if ('openrouter_enterprise' in settingsObj) {
    delete settingsObj.openrouter_enterprise
  }

  // Add aws_key_type for AWS channels (type 33)
  if (formData.type === 33) {
    settingsObj.aws_key_type = formData.aws_key_type || 'ak_sk'
  } else if ('aws_key_type' in settingsObj) {
    delete settingsObj.aws_key_type
  }

  // Field passthrough controls:
  // - OpenAI (type 1) and Anthropic (type 14): allow_service_tier
  // - OpenAI only: disable_store, allow_safety_identifier
  if (formData.type === 1 || formData.type === 14 || formData.type === 57) {
    settingsObj.allow_service_tier = formData.allow_service_tier === true
  } else if ('allow_service_tier' in settingsObj) {
    delete settingsObj.allow_service_tier
  }

  if (formData.type === 1 || formData.type === 57) {
    settingsObj.disable_store = formData.disable_store === true
    settingsObj.allow_safety_identifier =
      formData.allow_safety_identifier === true
    settingsObj.allow_include_obfuscation =
      formData.allow_include_obfuscation === true
    settingsObj.allow_inference_geo = formData.allow_inference_geo === true
  } else {
    if ('disable_store' in settingsObj) delete settingsObj.disable_store
    if ('allow_safety_identifier' in settingsObj) {
      delete settingsObj.allow_safety_identifier
    }
    if ('allow_include_obfuscation' in settingsObj) {
      delete settingsObj.allow_include_obfuscation
    }
    if (formData.type !== 14 && 'allow_inference_geo' in settingsObj) {
      delete settingsObj.allow_inference_geo
    }
  }

  // Anthropic (type 14): claude_beta_query, allow_inference_geo, allow_speed
  if (formData.type === 14) {
    settingsObj.allow_inference_geo = formData.allow_inference_geo === true
    settingsObj.allow_speed = formData.allow_speed === true
    settingsObj.claude_beta_query = formData.claude_beta_query === true
  } else {
    if ('allow_speed' in settingsObj) delete settingsObj.allow_speed
    if ('claude_beta_query' in settingsObj) delete settingsObj.claude_beta_query
  }

  settingsObj.disable_task_polling_sleep =
    formData.disable_task_polling_sleep === true

  // Upstream model update settings (for model-fetchable channel types)
  if (MODEL_FETCHABLE_TYPES.has(formData.type)) {
    settingsObj.upstream_model_update_check_enabled =
      formData.upstream_model_update_check_enabled === true
    settingsObj.upstream_model_update_auto_sync_enabled =
      settingsObj.upstream_model_update_check_enabled === true &&
      formData.upstream_model_update_auto_sync_enabled === true
    settingsObj.upstream_model_update_ignored_models = [
      ...new Set(
        String(formData.upstream_model_update_ignored_models || '')
          .split(',')
          .map((model) => model.trim())
          .filter(Boolean)
      ),
    ]
    if (
      !Array.isArray(settingsObj.upstream_model_update_last_detected_models) ||
      settingsObj.upstream_model_update_check_enabled !== true
    ) {
      settingsObj.upstream_model_update_last_detected_models = []
    }
    if (typeof settingsObj.upstream_model_update_last_check_time !== 'number') {
      settingsObj.upstream_model_update_last_check_time = 0
    }
  } else if (settingsObj.upstream_model_update_check_enabled === true) {
    // The backend's scheduled scan looks only at the stored check switch, not
    // at the channel type. A check that is stored as on for any other type
    // must therefore be savable from the form, or it could never be switched
    // off. Only the two switches are written; everything else stays as stored.
    settingsObj.upstream_model_update_check_enabled =
      formData.upstream_model_update_check_enabled === true
    const autoSyncEnabled =
      settingsObj.upstream_model_update_check_enabled === true &&
      formData.upstream_model_update_auto_sync_enabled === true
    // The backend stores a scanned channel whose auto-sync is off without
    // this key. It stays absent then, so that an untouched save sends the
    // stored settings back as they were.
    if (
      autoSyncEnabled ||
      'upstream_model_update_auto_sync_enabled' in settingsObj
    ) {
      settingsObj.upstream_model_update_auto_sync_enabled = autoSyncEnabled
    }
  }

  // Upstream keepalive. upstream_keepalive_last_time is written by the backend
  // task and survives through the merge above.
  settingsObj.upstream_keepalive_enabled =
    formData.upstream_keepalive_enabled === true
  settingsObj.upstream_keepalive_interval_minutes =
    formData.upstream_keepalive_interval_minutes ||
    UPSTREAM_KEEPALIVE_DEFAULT_INTERVAL_MINUTES
  settingsObj.upstream_keepalive_active_window_minutes =
    formData.upstream_keepalive_active_window_minutes ||
    UPSTREAM_KEEPALIVE_DEFAULT_ACTIVE_WINDOW_MINUTES

  if (formData.type === CHANNEL_TYPE_ADVANCED_CUSTOM) {
    const advancedCustomConfig = parseAdvancedCustomConfig(
      formData.advanced_custom
    )
    if (advancedCustomConfig) {
      settingsObj.advanced_custom = advancedCustomConfig
    }
  } else if ('advanced_custom' in settingsObj) {
    delete settingsObj.advanced_custom
  }

  // Saving the channel is the gesture that retries the WebSocket handshake, so the
  // backend's detected-unsupported flag has to be dropped here. This function
  // merges into the existing settings rather than rebuilding them, so without an
  // explicit delete the flag would survive every save and the channel could never
  // leave the SSE fallback.
  delete settingsObj.websocket_unsupported

  return JSON.stringify(settingsObj)
}

// Older gateways may acknowledge a mode field they ignored.
export function channelKeyModeMatches(
  request: UpdateChannelRequest,
  saved?: ChannelInfo
): boolean {
  return (
    (request.mode === undefined ||
      saved?.is_multi_key === (request.mode === 'multi_to_single')) &&
    (request.multi_key_mode === undefined ||
      (saved?.is_multi_key === true &&
        saved.multi_key_mode === request.multi_key_mode))
  )
}

function normalizeBaseUrl(value: string | undefined): string {
  return String(value || '')
    .trim()
    .replace(/\/+$/, '')
}

/**
 * Transform form data to API payload for creating channel
 */
export function transformFormDataToCreatePayload(formData: ChannelFormValues): {
  mode: 'single' | 'batch' | 'multi_to_single'
  multi_key_mode?: 'random' | 'polling'
  batch_add_set_key_prefix_2_name?: boolean
  channel: Partial<Channel>
} {
  const mode = formData.multi_key_mode || 'single'

  const channel: Partial<Channel> = {
    name: formData.name,
    type: formData.type,
    base_url: normalizeBaseUrl(formData.base_url) || null,
    key: formData.key,
    openai_organization: formData.openai_organization || null,
    models: formData.models,
    group: formatGroups(formData.group),
    model_mapping: formData.model_mapping || null,
    priority: formData.priority || null,
    max_concurrency: formData.max_concurrency ?? 0,
    weight: formData.weight || null,
    test_model: formData.test_model || null,
    auto_ban: formData.auto_ban ?? 1,
    status: formData.status,
    status_code_mapping: formData.status_code_mapping || null,
    tag: formData.tag || null,
    remark: formData.remark || '',
    setting: buildSettingJSON(formData),
    param_override: formData.param_override || null,
    header_override: formData.header_override || null,
    settings: buildSettingsJSON(formData),
    other: formData.other || '',
  }

  // Clean up empty strings to null for optional fields
  Object.keys(channel).forEach((key) => {
    if (channel[key as keyof typeof channel] === '') {
      ;(channel as Record<string, unknown>)[key] = null
    }
  })

  return {
    mode,
    multi_key_mode:
      mode === 'multi_to_single' ? formData.multi_key_type : undefined,
    batch_add_set_key_prefix_2_name:
      mode === 'batch' ? formData.batch_add_set_key_prefix_2_name : undefined,
    channel,
  }
}

/**
 * Transform form data to API payload for updating channel
 */
export function transformFormDataToUpdatePayload(
  formData: ChannelFormValues,
  channelId: number,
  original?: ChannelInfo
): UpdateChannelRequest {
  const payload: UpdateChannelRequest = {
    id: channelId,
    name: formData.name,
    type: formData.type,
    base_url: normalizeBaseUrl(formData.base_url) || null,
    openai_organization: formData.openai_organization || null,
    models: formData.models,
    group: formatGroups(formData.group),
    model_mapping: formData.model_mapping || null,
    priority: formData.priority ?? 0,
    max_concurrency: formData.max_concurrency ?? 0,
    weight: formData.weight ?? 0,
    test_model: formData.test_model || null,
    auto_ban: formData.auto_ban ?? 1,
    status_code_mapping: formData.status_code_mapping || null,
    tag: formData.tag || null,
    remark: formData.remark || '',
    setting: buildSettingJSON(formData),
    param_override: formData.param_override || null,
    header_override: formData.header_override || null,
    settings: buildSettingsJSON(formData),
    other: formData.other || '',
  }

  // Only include key if it was changed (not empty)
  if (formData.key && formData.key.trim()) {
    payload.key = formData.key
  }

  if (original) {
    const multi = formData.multi_key_mode === 'multi_to_single'
    if (multi !== original.is_multi_key) {
      payload.mode = multi ? 'multi_to_single' : 'single'
    }
    if (
      multi &&
      (!original.is_multi_key ||
        original.multi_key_mode !== formData.multi_key_type)
    ) {
      payload.multi_key_mode = formData.multi_key_type
    }
    if (multi && payload.key) {
      payload.key_mode = original.is_multi_key ? formData.key_mode : 'append'
    }
  }

  // Clean up empty strings to null for optional fields
  Object.keys(payload).forEach((key) => {
    if (payload[key as keyof typeof payload] === '') {
      ;(payload as Record<string, unknown>)[key] = null
    }
  })

  // Send explicit empty strings for nullable fields so GORM updates can clear them.
  payload.base_url = normalizeBaseUrl(formData.base_url) || ''
  payload.openai_organization = formData.openai_organization || ''
  payload.test_model = formData.test_model || ''
  payload.tag = formData.tag || ''
  payload.remark = formData.remark || ''
  payload.model_mapping = formData.model_mapping || ''
  payload.status_code_mapping = formData.status_code_mapping || ''
  payload.param_override = formData.param_override || ''
  payload.header_override = formData.header_override || ''

  return payload
}

// ============================================================================
// Validation Helpers
// ============================================================================

/**
 * Validate JSON string
 */
export function validateJSON(value: string): boolean {
  if (!value || value.trim() === '') return true
  try {
    JSON.parse(value)
    return true
  } catch {
    return false
  }
}

/**
 * Validate model mapping format
 */
export function validateModelMapping(value: string): boolean {
  if (!value || value.trim() === '') return true
  return validateJSON(value)
}

/**
 * Parse models string to array
 */
export function parseModels(models: string): string[] {
  if (!models) return []
  return models
    .split(',')
    .map((m) => m.trim())
    .filter((m) => m.length > 0)
}

/**
 * Parse groups string to array
 */
export function parseGroups(groups: string): string[] {
  if (!groups) return []
  return groups
    .split(',')
    .map((g) => g.trim())
    .filter((g) => g.length > 0)
}

/**
 * Format models array to string
 */
export function formatModels(models: string[]): string {
  return models.join(',')
}

/**
 * Format groups array to string
 */
export function formatGroups(groups: string[]): string {
  return groups.join(',')
}
