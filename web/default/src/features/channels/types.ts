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

// ============================================================================
// Channel Schema & Types
// ============================================================================

export const channelInfoSchema = z.object({
  is_multi_key: z.boolean().default(false),
  multi_key_size: z.number().default(0),
  multi_key_status_list: z.record(z.string(), z.number()).optional(),
  multi_key_disabled_reason: z.record(z.string(), z.string()).optional(),
  multi_key_disabled_time: z.record(z.string(), z.number()).optional(),
  multi_key_polling_index: z.number().default(0),
  multi_key_mode: z.enum(['random', 'polling']).default('random'),
})

export type ChannelInfo = z.infer<typeof channelInfoSchema>

export const channelSchema = z.object({
  id: z.number(),
  type: z.number(),
  key: z.string(),
  openai_organization: z.string().nullish(),
  test_model: z.string().nullish(),
  status: z.number(), // 1: enabled, 0: manual disabled, 2: auto disabled
  name: z.string(),
  weight: z.number().nullish(),
  created_time: z.number(),
  test_time: z.number(),
  response_time: z.number(), // in milliseconds
  base_url: z.string().nullish(),
  other: z.string().default(''),
  balance: z.number().default(0), // in USD
  balance_updated_time: z.number(),
  models: z.string().default(''),
  group: z.string().default('default'),
  used_quota: z.number().default(0),
  model_mapping: z.string().nullish(),
  status_code_mapping: z.string().nullish(),
  priority: z.number().nullish(),
  /**
   * What dynamic scoring has moved this channel's priority and weight to, refreshed
   * on the projection interval. Null means no projection is in force — scoring off,
   * its store unreachable, or every route idle — and the cell shows `priority` /
   * `weight` instead.
   *
   * Distinct from `priority`/`weight`, which stay the admin baseline: those are what
   * an edit writes and what the tier ladder is built from. Never send these back.
   */
  effective_priority: z.number().nullish(),
  effective_weight: z.number().nullish(),
  max_concurrency: z.number().nullish(),
  /**
   * Requests this channel is serving right now. Not a stored column: the list
   * endpoint sends it as a separate id-keyed gauge and the table folds it onto
   * the row, so it is absent everywhere else a Channel is parsed.
   */
  in_flight: z.number().nullish(),
  /**
   * Dynamic scoring's current effect on this channel, folded on the same way
   * in_flight is: a separate id-keyed endpoint rather than a stored column.
   *
   * Absent when the feature is off or the channel has no scored traffic. The
   * configured `priority` above never changes — scoring shifts a channel only
   * within one request's candidate ranking, so this is the only place the effect
   * is observable.
   */
  dynamic_score: z
    .object({
      active: z.number(),
      total: z.number(),
      adjusted: z.number(),
      min_offset: z.number(),
      max_offset: z.number(),
      weighted: z.number(),
      min_weight_factor: z.number(),
      max_weight_factor: z.number(),
      idle: z.number(),
    })
    .nullish(),
  auto_ban: z.number().nullish(),
  other_info: z.string().default(''),
  tag: z.string().nullish(),
  setting: z.string().nullish(),
  param_override: z.string().nullish(),
  header_override: z.string().nullish(),
  remark: z.string().default(''),
  max_input_tokens: z.number().default(0),
  channel_info: channelInfoSchema.default({
    is_multi_key: false,
    multi_key_size: 0,
    multi_key_polling_index: 0,
    multi_key_mode: 'random',
  }),
  settings: z.string().default('{}'), // other_settings JSON
})

export type Channel = z.infer<typeof channelSchema>

export type UpdateChannelRequest = Partial<Channel> & {
  mode?: 'single' | 'multi_to_single'
  multi_key_mode?: 'random' | 'polling'
  key_mode?: 'append' | 'replace'
  allow_unassigned?: boolean
}

// ============================================================================
// Channel Settings Types
// ============================================================================

export interface ChannelSettings {
  force_format?: boolean
  thinking_to_content?: boolean
  proxy?: string
  pass_through_body_enabled?: boolean
  responses_reasoning_fallback?: boolean
  /** '' as received, 'hoist' moves tool_result images after the tool results, 'placeholder' also drops those of earlier turns */
  claude_tool_result_images?: string
  /** @deprecated superseded by synthetic_client_headers_profile; kept in sync by the backend */
  synthetic_client_headers?: boolean
  /** '' off, or an explicit client family; legacy 'auto' is normalized on read/save */
  synthetic_client_headers_profile?: string
  cli_version_profile?: string
  key_environments?: boolean
  /**
   * Explicit TLS ClientHello id. '' means the fingerprint follows
   * synthetic_client_headers_profile (Claude Code / Codex headers bring that
   * CLI's handshake); a value replaces only the TLS layer.
   */
  tls_fingerprint?: string
  /** Saved rotation seeds, not literal upstream device/session IDs. */
  client_device_seed?: string
  client_session_seed?: string
  system_prompt?: string
  system_prompt_override?: boolean
  /**
   * Opt this channel's /v1/responses traffic onto the Responses API WebSocket
   * transport. Records intent only: when a handshake proves the upstream refuses
   * the upgrade, other_settings.websocket_unsupported is set and wins over this,
   * so the switch can read on while traffic runs on SSE.
   */
  websocket_transport?: boolean
}

export interface ChannelOtherSettings {
  azure_responses_version?: string
  vertex_key_type?: 'json' | 'api_key'
  openrouter_enterprise?: boolean
  aws_key_type?: 'ak_sk' | 'api_key'
  allow_service_tier?: boolean
  disable_store?: boolean
  allow_safety_identifier?: boolean
  allow_include_obfuscation?: boolean
  allow_inference_geo?: boolean
  allow_speed?: boolean
  claude_beta_query?: boolean
  disable_task_polling_sleep?: boolean
  upstream_model_update_check_enabled?: boolean
  upstream_model_update_auto_sync_enabled?: boolean
  upstream_model_update_ignored_models?: string[]
  upstream_model_update_last_check_time?: number
  upstream_model_update_last_detected_models?: string[]
  upstream_keepalive_enabled?: boolean
  upstream_keepalive_interval_minutes?: number
  upstream_keepalive_active_window_minutes?: number
  /** Unix seconds of the last keepalive send; written by the backend task. */
  upstream_keepalive_last_time?: number
  /**
   * Written by the backend after a handshake proved the upstream refuses the
   * WebSocket upgrade. Read-only in the UI: surface it as a downgrade notice next
   * to the websocket_transport switch, and clear it on save so re-saving the
   * channel is what retries.
   */
  websocket_unsupported?: boolean
  advanced_custom?: AdvancedCustomConfig
}

export interface AdvancedCustomConfig {
  advanced_routes?: AdvancedCustomRoute[]
}

export interface AdvancedCustomRoute {
  incoming_path?: string
  upstream_path?: string
  converter?: AdvancedCustomConverter
  models?: string[]
  auth?: AdvancedCustomRouteAuth
}

export interface AdvancedCustomRouteAuth {
  type?: AdvancedCustomAuthType
  name?: string
  value?: string
}

export type AdvancedCustomConverter =
  | 'none'
  | 'anthropic_messages_to_openai_chat_completions'
  | 'openai_chat_completions_to_anthropic_messages'
  | 'openai_chat_completions_to_openai_responses'
  | 'openai_responses_to_openai_chat_completions'
  | 'openai_responses_to_gemini_generate_content'
  | 'gemini_generate_content_to_openai_chat_completions'
  | 'openai_chat_completions_to_gemini_generate_content'

export type AdvancedCustomAuthType = 'none' | 'header' | 'query'

// ============================================================================
// API Response Types
// ============================================================================

export interface GetChannelsResponse {
  success: boolean
  message?: string
  data?: {
    items: Channel[]
    total: number
    page: number
    page_size: number
    /**
     * Live in-flight request count per channel id, sent next to the rows because
     * it is server process state rather than a stored column. Absent ids are
     * idle.
     */
    in_flight?: Record<string, number>
    type_counts?: Record<string, number>
  }
}

export interface SearchChannelsResponse {
  success: boolean
  message?: string
  data?: {
    items: Channel[]
    total: number
    in_flight?: Record<string, number>
    type_counts?: Record<string, number>
  }
}

export interface GetChannelResponse {
  success: boolean
  message?: string
  data?: Channel
}

/**
 * Response of the standalone in-flight gauge endpoint, polled far more often
 * than the channel list itself.
 */
export interface ChannelInFlightResponse {
  success: boolean
  message?: string
  data?: {
    in_flight?: Record<string, number>
  }
}

/**
 * One channel's dynamic scores reduced to what a list cell can show. Mirrors
 * pkg/channel_score.ChannelScoreSummary.
 *
 * `adjusted` of `active` is the honest headline: a bare offset range reads the
 * same whether one key or every key moved. There is deliberately no average —
 * tier offsets are ordinal and request-local, so averaging them yields a number
 * that corresponds to nothing.
 */
export interface ChannelScoreSummary {
  active: number
  total: number
  adjusted: number
  min_offset: number
  max_offset: number
  /**
   * Keys whose weight factor left 1.0, with the range across them. A channel can
   * sit at offset 0 while being handed half the traffic, which the offset fields
   * alone would render as untouched.
   */
  weighted: number
  min_weight_factor: number
  max_weight_factor: number
  idle: number
}

/**
 * Response of the per-channel score summary endpoint.
 *
 * The scope flags are not decoration: under Redis these counts describe one
 * instance's mirror rather than the cluster, so a cell that showed the numbers
 * without them would present a partial view as the whole truth.
 */
export interface ChannelTLSFingerprint {
  id: string
  label: string
  /** Header profile this fingerprint is the default for, if any */
  client_family?: string
}

export interface ChannelTLSFingerprintsResponse {
  success: boolean
  message?: string
  data?: ChannelTLSFingerprint[]
  cli_profiles?: CLIVersionProfileOption[]
}

export interface CLIVersionProfileOption {
  id: string
  family: string
  version: string
  label: string
  ja3_md5: string
  /** '' for the default cache mode, '1h' for a 1h-cache capture */
  cache_ttl?: string
  /** Admitted to the independent key environment pool */
  auto_assign?: boolean
}

export interface ChannelDynamicScoreSummaryResponse {
  success: boolean
  message?: string
  data?: {
    enabled?: boolean
    usable?: boolean
    redis_configured?: boolean
    instance_local?: boolean
    complete?: boolean
    summaries?: Record<string, ChannelScoreSummary>
  }
}

export interface ChannelOpsResponse {
  success: boolean
  message?: string
  data?: {
    retry_times: number
  }
}

export interface ChannelTestResponse {
  success: boolean
  message?: string
  error_code?: string
  time?: number
  data?: {
    response_time?: number
    error?: string
  }
}

export interface ChannelBalanceResponse {
  success: boolean
  message?: string
  balance?: number
  currency?: string
}

export interface FetchModelsResponse {
  success: boolean
  message?: string
  data?: string[]
}

export interface CopyChannelResponse {
  success: boolean
  message?: string
  data?: {
    id: number
    /** The source ran independent key environments; the copy is disabled. */
    key_environments?: boolean
  }
}

// ============================================================================
// Multi-Key Management Types
// ============================================================================

export interface KeyStatus {
  index: number
  status: number // 1: enabled, 2: manual disabled, 3: auto disabled
  disabled_time?: number
  reason?: string
  key_preview?: string
  /** The key proxy password arrives masked. */
  proxy?: string
  /** Version the key's environment wears (independent key environments) */
  cli_profile?: string
  /** False for a key the pool could not cover; it serves no traffic */
  key_env_assigned?: boolean
}

/** One key's planned environment in a reassignment preview */
export interface KeyEnvironmentAssignment {
  index: number
  profile_id: string
  previous_profile_id: string
  downgrade: boolean
}

export type MultiKeyConfirmAction = {
  type:
    | 'enable'
    | 'disable'
    | 'delete'
    | 'enable-all'
    | 'disable-all'
    | 'delete-disabled'
  keyIndex?: number
}

export interface MultiKeyStatusResponse {
  success: boolean
  message?: string
  data?: {
    keys: KeyStatus[]
    total: number
    page: number
    page_size: number
    total_pages: number
    enabled_count: number
    manual_disabled_count: number
    auto_disabled_count: number
    key_environments?: boolean
    unassigned_count?: number
  }
}

// ============================================================================
// API Request Parameters
// ============================================================================

export type ChannelSortBy =
  | 'id'
  | 'name'
  | 'priority'
  | 'balance'
  | 'response_time'
  | 'test_time'

export type ChannelSortOrder = 'asc' | 'desc'

export interface GetChannelsParams {
  p?: number
  page_size?: number
  status?: string // 'enabled', 'disabled', or empty for all
  type?: number
  group?: string
  id_sort?: boolean
  tag_mode?: boolean
  sort_by?: ChannelSortBy
  sort_order?: ChannelSortOrder
}

export interface SearchChannelsParams {
  keyword?: string
  group?: string
  model?: string
  status?: string
  type?: number
  id_sort?: boolean
  tag_mode?: boolean
  sort_by?: ChannelSortBy
  sort_order?: ChannelSortOrder
  p?: number
  page_size?: number
}

export interface ChannelTestParams {
  test_model?: string
}

export interface CopyChannelParams {
  suffix?: string
  reset_balance?: boolean
}

export interface MultiKeyManageParams {
  channel_id: number
  action:
    | 'get_key_status'
    | 'disable_key'
    | 'enable_key'
    | 'enable_all_keys'
    | 'disable_all_keys'
    | 'delete_key'
    | 'delete_disabled_keys'
    | 'preview_key_environments'
    | 'reassign_key_environments'
    | 'set_key_env'
  key_index?: number
  page?: number
  page_size?: number
  status?: number // 1=enabled, 2=manual_disabled, 3=auto_disabled
  /** get_key_status: only keys without a key environment version */
  unassigned?: boolean
  /** reassign_key_environments: confirmed leaving keys unassigned */
  allow_unassigned?: boolean
  /** set_key_env: omitted keeps the value; empty clears it. */
  cli_profile?: string
  proxy?: string
}

export interface BatchDeleteParams {
  ids: number[]
}

export interface BatchSetTagParams {
  ids: number[]
  tag: string | null
}

export interface TagOperationParams {
  tag: string
  new_tag?: string
  priority?: number
  weight?: number
  model_mapping?: string
  models?: string
  groups?: string
}

// ============================================================================
// Form Data Types
// ============================================================================

export interface ChannelFormData {
  name: string
  type: number
  base_url: string
  key: string
  openai_organization?: string
  models: string
  group: string
  model_mapping?: string
  priority?: number
  weight?: number
  test_model?: string
  auto_ban?: number
  status: number
  status_code_mapping?: string
  tag?: string
  remark?: string
  setting?: string
  param_override?: string
  header_override?: string
  settings?: string
  other?: string
  // Multi-key specific
  multi_key_mode?: 'single' | 'batch' | 'multi_to_single'
  multi_key_type?: 'random' | 'polling'
  batch_add_set_key_prefix_2_name?: boolean
}

// ============================================================================
// Add Channel Request (special structure)
// ============================================================================

export interface AddChannelRequest {
  mode: 'single' | 'batch' | 'multi_to_single'
  multi_key_mode?: 'random' | 'polling'
  batch_add_set_key_prefix_2_name?: boolean
  /** Confirms saving independent key environments that leave keys unassigned */
  allow_unassigned?: boolean
  channel: Partial<Channel>
}
