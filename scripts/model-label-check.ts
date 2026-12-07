// Offline self-check for the live model label (card c177c): only Meta's own ids read "via Meta Model API".
// Run: node scripts/model-label-check.ts
import assert from 'node:assert/strict'
import { isMetaModel, liveModelLabel, liveModelLabels } from '../shared/utils/model-label.ts'

assert.equal(liveModelLabel('muse-spark-1.3'), 'Muse Spark 1.3 via Meta Model API')
assert.equal(liveModelLabel('meta/muse-spark-1.3'), 'Muse Spark 1.3 via Meta Model API')
assert.equal(liveModelLabel('muse-image-1.0'), 'Muse Image 1.0 via Meta Model API')
assert.equal(liveModelLabel('muse-voice-transcribe-1.0'), 'muse-voice-transcribe-1.0 via Meta Model API')
assert.equal(liveModelLabel('sol-6.1'), 'sol-6.1')
assert.equal(liveModelLabel('luna-6'), 'luna-6')
assert.equal(liveModelLabel('openai/gpt-x'), 'openai/gpt-x')
assert.equal(liveModelLabel('canontracker-extract-staging'), 'canontracker-extract-staging')
assert.equal(liveModelLabel('gpt-6.1-sol'), 'gpt-6.1-sol')
assert.equal(liveModelLabels('muse-spark-1.3 + gpt-6.1-sol'), 'Muse Spark 1.3 via Meta Model API + gpt-6.1-sol')
assert.equal(isMetaModel('meta/llama-4'), false, 'only muse-* is Meta Model API here')
console.log('model-label-check: ok')
