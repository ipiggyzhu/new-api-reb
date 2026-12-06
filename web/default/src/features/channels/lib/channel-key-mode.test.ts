import assert from 'node:assert/strict'
import { test } from 'node:test'

import { channelInfoSchema, channelSchema } from '../types'
import {
  channelKeyModeMatches,
  transformChannelToFormDefaults,
  transformFormDataToUpdatePayload,
} from './channel-form'

test('edit shows the saved mode and submits only explicit selection changes without a credential', () => {
  const channel = channelSchema.parse({
    id: 2,
    type: 1,
    name: 'pool',
    key: '',
    status: 1,
    created_time: 0,
    test_time: 0,
    response_time: 0,
    balance_updated_time: 0,
    channel_info: {
      is_multi_key: true,
      multi_key_size: 2,
      multi_key_mode: 'random',
    },
  })
  const form = transformChannelToFormDefaults(channel)
  assert.equal(form.multi_key_mode, 'multi_to_single')
  const save = (edit: Partial<typeof form>) =>
    transformFormDataToUpdatePayload(
      { ...form, ...edit },
      channel.id,
      channel.channel_info
    )
  assert.equal(save({}).mode, undefined)
  assert.equal(save({}).multi_key_mode, undefined)
  assert.equal(save({ multi_key_type: 'polling' }).multi_key_mode, 'polling')
  assert.equal(save({ multi_key_type: 'polling' }).key, undefined)
  assert.equal(save({ multi_key_mode: 'single' }).mode, 'single')
  assert.equal(save({ multi_key_mode: 'single' }).multi_key_mode, undefined)
  const single = save({ multi_key_mode: 'single', key: 'fixture-selected' })
  assert.equal(single.mode, 'single')
  assert.equal(single.key, 'fixture-selected')
  assert.equal(single.key_mode, undefined)
  assert.equal(single.multi_key_mode, undefined)
  channel.channel_info.is_multi_key = false
  assert.equal(transformChannelToFormDefaults(channel).multi_key_mode, 'single')
  assert.equal(save({ multi_key_type: 'polling' }).mode, 'multi_to_single')
  assert.equal(save({ key: 'fixture-second' }).key_mode, 'append')
  assert.equal(
    save({ multi_key_mode: 'single', key: 'fixture-new' }).key_mode,
    undefined
  )
  channel.channel_info.is_multi_key = true
  assert.equal(
    save({ key_mode: 'replace', key: 'fixture-new' }).key_mode,
    'replace'
  )
  assert.equal(save({ key_mode: 'replace', key: ' ' }).key_mode, undefined)
})

test('mode changes are confirmed by the saved selection, not the success flag', () => {
  const saved = channelInfoSchema.parse({
    is_multi_key: true,
    multi_key_mode: 'polling',
  })
  assert.equal(channelKeyModeMatches({ mode: 'single' }, saved), false)
  assert.equal(
    channelKeyModeMatches({ mode: 'multi_to_single' }, undefined),
    false
  )
  assert.equal(
    channelKeyModeMatches({ multi_key_mode: 'random' }, saved),
    false
  )
  assert.equal(
    channelKeyModeMatches(
      { mode: 'multi_to_single', multi_key_mode: 'polling' },
      saved
    ),
    true
  )
  assert.equal(
    channelKeyModeMatches(
      { mode: 'single' },
      { ...saved, is_multi_key: false }
    ),
    true
  )
  assert.equal(
    channelKeyModeMatches(
      { multi_key_mode: 'polling' },
      { ...saved, is_multi_key: false }
    ),
    false
  )
  assert.equal(channelKeyModeMatches({}, undefined), true)
})
