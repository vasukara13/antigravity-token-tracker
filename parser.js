'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const DEFAULT_LIMITS = {
  gemini: 1048576,
  claude: 200000,
  gpt: 128000,
  default: 1048576,
};

function getContextLimit(model, limits = DEFAULT_LIMITS) {
  const m = (model || '').toLowerCase();
  const merged = { ...DEFAULT_LIMITS, ...(limits || {}) };
  for (const [key, val] of Object.entries(merged)) {
    if (key !== 'default' && m.includes(key.toLowerCase()) && Number(val) > 0) {
      return Number(val);
    }
  }
  return Number(merged.default) || DEFAULT_LIMITS.default;
}

function extractUserPromptText(raw) {
  if (!raw || typeof raw !== 'string') return '(empty prompt)';
  const match = raw.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  const text = (match ? match[1] : raw).trim();
  return text || '(empty prompt)';
}

function formatTokens(n) {
  const num = Number(n) || 0;
  if (num >= 1000000) return (num / 1000000).toFixed(2) + 'M';
  if (num >= 1000) return (num / 1000).toFixed(1) + 'k';
  return String(num);
}

function parseTranscriptContent(content, id, mtimeMs, limits = DEFAULT_LIMITS) {
  const lines = content.split(/\r?\n/);
  const prompts = [];
  let currentPrompt = null;

  let totalFreshInput = 0;
  let totalCacheRead = 0;
  let totalOutput = 0;
  let callCount = 0;
  let latestModel = '';
  let latestContextTokens = 0;
  let peakContextTokens = 0;

  const ensurePrompt = (step) => {
    if (!currentPrompt) {
      currentPrompt = {
        index: 0,
        stepIndex: step.step_index ?? 0,
        createdAt: step.created_at || '',
        text: '(Session init / automated)',
        model: step.model || '',
        calls: 0,
        freshInput: 0,
        cacheRead: 0,
        totalInput: 0,
        output: 0,
        total: 0,
        contextStart: latestContextTokens,
        contextEnd: latestContextTokens,
        contextDelta: 0,
      };
      prompts.push(currentPrompt);
    }
    return currentPrompt;
  };

  for (const line of lines) {
    if (!line || line[0] !== '{') continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      // Skip partially written trailing line while agent is streaming
      continue;
    }

    if (obj.type === 'USER_INPUT') {
      const promptNum = prompts.length === 0 || prompts[0].index !== 0
        ? prompts.length + 1
        : prompts.length;
      currentPrompt = {
        index: promptNum,
        stepIndex: obj.step_index ?? 0,
        createdAt: obj.created_at || '',
        text: extractUserPromptText(obj.content),
        model: latestModel,
        calls: 0,
        freshInput: 0,
        cacheRead: 0,
        totalInput: 0,
        output: 0,
        total: 0,
        contextStart: latestContextTokens,
        contextEnd: latestContextTokens,
        contextDelta: 0,
      };
      prompts.push(currentPrompt);
      continue;
    }

    const hasTokens =
      typeof obj.input_tokens === 'number' ||
      typeof obj.output_tokens === 'number' ||
      typeof obj.cache_read_tokens === 'number';

    if (obj.type === 'PLANNER_RESPONSE' || hasTokens) {
      const fresh = Number(obj.input_tokens) || 0;
      const cached = Number(obj.cache_read_tokens) || 0;
      const out = Number(obj.output_tokens) || 0;
      if (fresh === 0 && cached === 0 && out === 0) continue;

      const p = ensurePrompt(obj);
      const stepContext = fresh + cached;

      if (obj.model) {
        latestModel = obj.model;
        p.model = obj.model;
      }

      p.calls += 1;
      p.freshInput += fresh;
      p.cacheRead += cached;
      p.totalInput += fresh + cached;
      p.output += out;
      p.total += fresh + cached + out;
      if (stepContext > 0) {
        p.contextEnd = stepContext;
        p.contextDelta = p.contextEnd - p.contextStart;
        latestContextTokens = stepContext;
        if (stepContext > peakContextTokens) peakContextTokens = stepContext;
      }

      totalFreshInput += fresh;
      totalCacheRead += cached;
      totalOutput += out;
      callCount += 1;
    }
  }

  const contextLimit = getContextLimit(latestModel, limits);
  const contextPct = contextLimit > 0 ? Math.min(100, (latestContextTokens / contextLimit) * 100) : 0;
  const totalInput = totalFreshInput + totalCacheRead;
  const cacheHitPct = totalInput > 0 ? (totalCacheRead / totalInput) * 100 : 0;
  const firstUserPrompt = prompts.find((p) => p.index > 0) || prompts[0];
  const title = firstUserPrompt
    ? firstUserPrompt.text.replace(/\s+/g, ' ').slice(0, 72)
    : id.slice(0, 8);

  return {
    id,
    title,
    updatedAt: mtimeMs,
    model: latestModel || 'unknown',
    contextTokens: latestContextTokens,
    peakContextTokens,
    contextLimit,
    contextPct,
    totalFreshInput,
    totalCacheRead,
    totalInput,
    cacheHitPct,
    totalOutput,
    totalTokens: totalInput + totalOutput,
    callCount,
    promptCount: prompts.filter((p) => p.index > 0).length,
    prompts,
  };
}

class TranscriptStore {
  constructor(brainDir) {
    this.brainDir = brainDir || path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
    this.cache = new Map(); // id -> { mtimeMs, size, data }
  }

  scan(limits = DEFAULT_LIMITS) {
    if (!fs.existsSync(this.brainDir)) {
      return { conversations: [], global: this._emptyGlobal() };
    }

    let entries;
    try {
      entries = fs.readdirSync(this.brainDir, { withFileTypes: true });
    } catch {
      return { conversations: [], global: this._emptyGlobal() };
    }

    const seen = new Set();
    const conversations = [];

    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const id = ent.name;
      const transcriptPath = path.join(this.brainDir, id, '.system_generated', 'logs', 'transcript.jsonl');
      let stat;
      try {
        stat = fs.statSync(transcriptPath);
      } catch {
        continue;
      }

      seen.add(id);
      const cached = this.cache.get(id);
      const limitKey = JSON.stringify(limits || DEFAULT_LIMITS);

      if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size && cached.limitKey === limitKey) {
        conversations.push(cached.data);
        continue;
      }

      try {
        const raw = fs.readFileSync(transcriptPath, 'utf8');
        const data = parseTranscriptContent(raw, id, stat.mtimeMs, limits);
        this.cache.set(id, { mtimeMs: stat.mtimeMs, size: stat.size, limitKey, data });
        conversations.push(data);
      } catch {
        // Ignore transient read errors while file is being rotated
      }
    }

    for (const key of this.cache.keys()) {
      if (!seen.has(key)) this.cache.delete(key);
    }

    conversations.sort((a, b) => b.updatedAt - a.updatedAt);

    const global = this._emptyGlobal();
    global.conversationCount = conversations.length;
    for (const c of conversations) {
      global.totalFreshInput += c.totalFreshInput;
      global.totalCacheRead += c.totalCacheRead;
      global.totalInput += c.totalInput;
      global.totalOutput += c.totalOutput;
      global.totalTokens += c.totalTokens;
      global.totalPrompts += c.promptCount;
      global.totalCalls += c.callCount;
    }
    global.cacheHitPct = global.totalInput > 0 ? (global.totalCacheRead / global.totalInput) * 100 : 0;

    return { conversations, global };
  }

  _emptyGlobal() {
    return {
      conversationCount: 0,
      totalFreshInput: 0,
      totalCacheRead: 0,
      totalInput: 0,
      cacheHitPct: 0,
      totalOutput: 0,
      totalTokens: 0,
      totalPrompts: 0,
      totalCalls: 0,
    };
  }
}

module.exports = {
  DEFAULT_LIMITS,
  getContextLimit,
  extractUserPromptText,
  formatTokens,
  parseTranscriptContent,
  TranscriptStore,
};
