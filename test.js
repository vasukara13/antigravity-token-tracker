'use strict';

const assert = require('assert');
const {
  parseTranscriptContent,
  getContextLimit,
  extractUserPromptText,
  TranscriptStore,
} = require('./parser');

// 1. Unit test: synthetic transcript with multi-step prompts, cache hits, model switch, and truncated line
const sample = [
  JSON.stringify({
    step_index: 0,
    type: 'USER_INPUT',
    created_at: '2026-12-07T10:00:00Z',
    content: '<USER_REQUEST>\nFix bug A\n</USER_REQUEST>\n<ADDITIONAL_METADATA>ignored</ADDITIONAL_METADATA>',
  }),
  JSON.stringify({
    step_index: 1,
    type: 'PLANNER_RESPONSE',
    model: 'gemini-4-neon-low',
    input_tokens: 10000,
    cache_read_tokens: 0,
    output_tokens: 200,
  }),
  JSON.stringify({
    step_index: 3,
    type: 'PLANNER_RESPONSE',
    model: 'gemini-4-neon-low',
    input_tokens: 2000,
    cache_read_tokens: 10000,
    output_tokens: 500,
  }),
  JSON.stringify({
    step_index: 4,
    type: 'USER_INPUT',
    created_at: '2026-12-07T10:01:00Z',
    content: '<USER_REQUEST>\nNow test it\n</USER_REQUEST>',
  }),
  JSON.stringify({
    step_index: 5,
    type: 'PLANNER_RESPONSE',
    model: 'claude-sonnet-5-5-high',
    input_tokens: 15000,
    cache_read_tokens: 0,
    output_tokens: 800,
  }),
  '{"step_index":6,"type":"PLANNER_RESPONSE","input_tokens":', // partial streaming write
].join('\n');

const res = parseTranscriptContent(sample, 'test-conv', 1700000000000);
assert.strictEqual(res.promptCount, 2);
assert.strictEqual(res.callCount, 3);
assert.strictEqual(res.model, 'claude-sonnet-5-5-high');
assert.strictEqual(res.contextTokens, 15000);
assert.strictEqual(res.contextLimit, 200000);
assert.strictEqual(res.totalFreshInput, 27000);
assert.strictEqual(res.totalCacheRead, 10000);
assert.strictEqual(res.totalInput, 37000);
assert.strictEqual(res.totalOutput, 1500);
assert.strictEqual(res.totalTokens, 38500);

assert.strictEqual(res.prompts[0].text, 'Fix bug A');
assert.strictEqual(res.prompts[0].calls, 2);
assert.strictEqual(res.prompts[0].freshInput, 12000);
assert.strictEqual(res.prompts[0].cacheRead, 10000);
assert.strictEqual(res.prompts[0].output, 700);
assert.strictEqual(res.prompts[0].contextEnd, 12000);

assert.strictEqual(res.prompts[1].text, 'Now test it');
assert.strictEqual(res.prompts[1].calls, 1);
assert.strictEqual(res.prompts[1].contextEnd, 15000);
assert.strictEqual(res.prompts[1].contextDelta, 3000);

// 2. Unit test: context limits & prompt extraction
assert.strictEqual(getContextLimit('gemini-4-neon-high'), 1048576);
assert.strictEqual(getContextLimit('claude-sonnet-5-5-medium'), 200000);
assert.strictEqual(getContextLimit('custom-model', { default: 50000 }), 50000);
assert.strictEqual(extractUserPromptText('plain text prompt'), 'plain text prompt');

console.log('[PASS] Unit tests passed.');

// 3. Integration test against real Antigravity brain transcripts
const store = new TranscriptStore();
const snap1 = store.scan();
const snap2 = store.scan(); // exercises mtime cache
assert.strictEqual(snap1.conversations.length, snap2.conversations.length);
assert.ok(snap1.conversations.length > 0, 'Expected at least 1 real conversation');

const latest = snap1.conversations[0];
console.log(`[PASS] Real scan: ${snap1.global.conversationCount} chats, global total=${snap1.global.totalTokens.toLocaleString()} tokens`);
console.log(`       Latest chat "${latest.title}" (${latest.model}): ctx=${latest.contextTokens.toLocaleString()}/${latest.contextLimit.toLocaleString()} (${latest.contextPct.toFixed(2)}%), prompts=${latest.promptCount}, in=${latest.totalInput.toLocaleString()}, out=${latest.totalOutput.toLocaleString()}`);
