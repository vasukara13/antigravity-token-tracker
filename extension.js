'use strict';

const vscode = require('vscode');
const crypto = require('crypto');
const { TranscriptStore, formatTokens } = require('./parser');

let store;
let statusBar;
let panel = null;
let timer = null;
let pinnedConversationId = null; // null = auto-follow latest active conversation
let latestSnapshot = null;

function getConfig() {
  const cfg = vscode.workspace.getConfiguration('antigravityTokenTracker');
  return {
    refreshIntervalMs: Math.max(1000, Number(cfg.get('refreshIntervalMs', 2500)) || 2500),
    contextLimits: cfg.get('contextLimits') || undefined,
  };
}

function getActiveConversation(snapshot) {
  if (!snapshot || snapshot.conversations.length === 0) return null;
  if (pinnedConversationId) {
    const found = snapshot.conversations.find((c) => c.id === pinnedConversationId);
    if (found) return found;
  }
  return snapshot.conversations[0];
}

function makeBar(pct, width = 16) {
  const filled = Math.max(0, Math.min(width, Math.round((pct / 100) * width)));
  return '█'.repeat(filled) + '░'.repeat(width - filled);
}

function buildTooltip(conv, globalStats) {
  const md = new vscode.MarkdownString(undefined, true);
  md.isTrusted = false;

  if (!conv) {
    md.appendMarkdown('**Antigravity Token Tracker**\n\nNo transcripts found yet in `~/.gemini/antigravity/brain`.');
    return md;
  }

  const pct = conv.contextPct.toFixed(1);
  md.appendMarkdown(`**Antigravity Token & Context Tracker**\n\n`);
  md.appendMarkdown(`**Conversation:** ${conv.title.replace(/[|`*_]/g, ' ')}\n\n`);
  md.appendMarkdown(`**Model:** \`${conv.model}\`\n\n`);
  md.appendMarkdown(
    `**Context Window:** \`${makeBar(conv.contextPct)}\` **${pct}%** (${conv.contextTokens.toLocaleString()} / ${conv.contextLimit.toLocaleString()})\n\n`
  );
  md.appendMarkdown(
    `**Session:** In **${formatTokens(conv.totalInput)}** (fresh ${formatTokens(conv.totalFreshInput)} + cache ${formatTokens(conv.totalCacheRead)}, ${conv.cacheHitPct.toFixed(0)}% hit) · Out **${formatTokens(conv.totalOutput)}**\n\n`
  );

  const recent = conv.prompts.slice(-5);
  if (recent.length > 0) {
    md.appendMarkdown(`**Recent Prompts:**\n\n`);
    md.appendMarkdown(`| # | Prompt | In (Fresh+Cache) | Out | Ctx |\n|---|---|---:|---:|---:|\n`);
    for (const p of recent) {
      const snippet = p.text.replace(/[\r\n|]+/g, ' ').slice(0, 28);
      md.appendMarkdown(
        `| #${p.index} | ${snippet} | ${formatTokens(p.totalInput)} | ${formatTokens(p.output)} | ${formatTokens(p.contextEnd)} |\n`
      );
    }
    md.appendMarkdown('\n');
  }

  md.appendMarkdown(
    `*Global (${globalStats.conversationCount} chats): In ${formatTokens(globalStats.totalInput)} · Out ${formatTokens(globalStats.totalOutput)} — Click to open dashboard*`
  );
  return md;
}

function updateStatusBar(snapshot) {
  const conv = getActiveConversation(snapshot);
  if (!conv) {
    statusBar.text = '$(pulse) Ctx -- · No chats';
    statusBar.backgroundColor = undefined;
    statusBar.tooltip = buildTooltip(null, snapshot.global);
    return;
  }

  const pct = conv.contextPct.toFixed(1);
  statusBar.text = `$(pulse) Ctx ${formatTokens(conv.contextTokens)}/${formatTokens(conv.contextLimit)} (${pct}%) · In ${formatTokens(conv.totalInput)} · Out ${formatTokens(conv.totalOutput)}`;

  if (conv.contextPct >= 85) {
    statusBar.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
  } else if (conv.contextPct >= 70) {
    statusBar.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
  } else {
    statusBar.backgroundColor = undefined;
  }

  statusBar.tooltip = buildTooltip(conv, snapshot.global);
}

function pushPanelState() {
  if (!panel || !latestSnapshot) return;
  const active = getActiveConversation(latestSnapshot);
  panel.webview.postMessage({
    type: 'state',
    pinnedId: pinnedConversationId,
    active,
    global: latestSnapshot.global,
    conversations: latestSnapshot.conversations.map((c) => ({
      id: c.id,
      title: c.title,
      updatedAt: c.updatedAt,
      model: c.model,
      contextTokens: c.contextTokens,
      contextLimit: c.contextLimit,
      contextPct: c.contextPct,
      totalFreshInput: c.totalFreshInput,
      totalCacheRead: c.totalCacheRead,
      totalInput: c.totalInput,
      totalOutput: c.totalOutput,
      totalTokens: c.totalTokens,
      promptCount: c.promptCount,
      callCount: c.callCount,
    })),
  });
}

function refresh() {
  const { contextLimits } = getConfig();
  latestSnapshot = store.scan(contextLimits);
  updateStatusBar(latestSnapshot);
  pushPanelState();
}

function getWebviewHtml(webview) {
  const nonce = crypto.randomBytes(16).toString('hex');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Antigravity Token & Context Tracker</title>
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 16px 20px 28px;
    font-family: var(--vscode-font-family, system-ui, sans-serif);
    font-size: 13px;
    color: var(--vscode-foreground);
    background: var(--vscode-editor-background);
  }
  .header {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 16px;
  }
  .header h1 {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
  }
  .controls {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
  }
  select, button {
    background: var(--vscode-dropdown-background, var(--vscode-input-background));
    color: var(--vscode-dropdown-foreground, var(--vscode-foreground));
    border: 1px solid var(--vscode-dropdown-border, var(--vscode-widget-border, #5554));
    border-radius: 4px;
    padding: 5px 9px;
    font-size: 12px;
    font-family: inherit;
  }
  select { max-width: 340px; }
  button {
    cursor: pointer;
    background: var(--vscode-button-secondaryBackground, #3a3d41);
    color: var(--vscode-button-secondaryForeground, #fff);
  }
  button:hover {
    background: var(--vscode-button-secondaryHoverBackground, #45494e);
  }
  .card {
    background: var(--vscode-sideBar-background, var(--vscode-editorWidget-background));
    border: 1px solid var(--vscode-panel-border, #5553);
    border-radius: 8px;
    padding: 14px 16px;
    margin-bottom: 14px;
  }
  .ctx-top {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 12px;
    flex-wrap: wrap;
    margin-bottom: 8px;
  }
  .ctx-title { font-weight: 600; font-size: 13px; }
  .ctx-meta { color: var(--vscode-descriptionForeground); font-size: 12px; }
  .bar-track {
    width: 100%;
    height: 12px;
    background: var(--vscode-editor-background);
    border: 1px solid var(--vscode-panel-border, #5554);
    border-radius: 999px;
    overflow: hidden;
  }
  .bar-fill {
    height: 100%;
    border-radius: 999px;
    transition: width 0.25s ease;
    background: var(--vscode-testing-iconPassed, #3fb950);
  }
  .bar-fill.warn { background: var(--vscode-editorWarning-foreground, #d29922); }
  .bar-fill.danger { background: var(--vscode-editorError-foreground, #f85149); }
  .ctx-foot {
    display: flex;
    justify-content: space-between;
    margin-top: 6px;
    font-size: 12px;
    color: var(--vscode-descriptionForeground);
  }
  .warn-banner {
    margin-top: 8px;
    padding: 6px 10px;
    border-radius: 5px;
    font-size: 12px;
    background: var(--vscode-inputValidation-warningBackground, #5a440033);
    border: 1px solid var(--vscode-editorWarning-foreground, #d29922);
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
    gap: 10px;
    margin-bottom: 14px;
  }
  .stat {
    background: var(--vscode-sideBar-background, var(--vscode-editorWidget-background));
    border: 1px solid var(--vscode-panel-border, #5553);
    border-radius: 8px;
    padding: 12px 14px;
  }
  .stat-label {
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--vscode-descriptionForeground);
  }
  .stat-value {
    font-size: 20px;
    font-weight: 700;
    margin: 4px 0 2px;
    font-variant-numeric: tabular-nums;
  }
  .stat-sub {
    font-size: 11px;
    color: var(--vscode-descriptionForeground);
  }
  h2 {
    margin: 0 0 10px;
    font-size: 13px;
    font-weight: 600;
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .table-wrap { overflow-x: auto; }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }
  th, td {
    padding: 7px 8px;
    border-bottom: 1px solid var(--vscode-panel-border, #5553);
    text-align: left;
    vertical-align: top;
  }
  th {
    color: var(--vscode-descriptionForeground);
    font-weight: 600;
    white-space: nowrap;
  }
  td.num, th.num { text-align: right; white-space: nowrap; }
  tr.clickable { cursor: pointer; }
  tr.clickable:hover { background: var(--vscode-list-hoverBackground); }
  tr.active-row { background: var(--vscode-list-inactiveSelectionBackground); }
  .prompt-text {
    max-width: 340px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    cursor: pointer;
  }
  .prompt-text.expanded {
    white-space: pre-wrap;
    word-break: break-word;
    max-width: 480px;
  }
  .pill {
    display: inline-block;
    padding: 1px 6px;
    border-radius: 999px;
    font-size: 11px;
    background: var(--vscode-badge-background);
    color: var(--vscode-badge-foreground);
  }
  .delta { color: var(--vscode-descriptionForeground); font-size: 11px; }
  .mini-bar {
    width: 64px;
    height: 5px;
    background: var(--vscode-editor-background);
    border-radius: 999px;
    overflow: hidden;
    margin-top: 3px;
    margin-left: auto;
  }
  .mini-bar > div { height: 100%; background: var(--vscode-progressBar-background, #0e70c0); }
  .empty {
    padding: 24px;
    text-align: center;
    color: var(--vscode-descriptionForeground);
  }
</style>
</head>
<body>
  <div class="header">
    <h1>Antigravity Token &amp; Context Tracker</h1>
    <div class="controls">
      <select id="convSelect" aria-label="Select conversation"></select>
      <button id="refreshBtn" type="button">Refresh</button>
    </div>
  </div>
  <div id="root"><div class="empty">Loading transcripts...</div></div>

<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const convSelect = document.getElementById('convSelect');
  const refreshBtn = document.getElementById('refreshBtn');
  const root = document.getElementById('root');
  const expandedPrompts = new Set();

  function esc(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function fmt(n) {
    return (Number(n) || 0).toLocaleString();
  }
  function fmtShort(n) {
    const v = Number(n) || 0;
    if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M';
    if (v >= 1e3) return (v / 1e3).toFixed(1) + 'k';
    return String(v);
  }
  function fmtTime(isoOrMs) {
    if (!isoOrMs) return '';
    const d = new Date(isoOrMs);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  convSelect.addEventListener('change', () => {
    vscode.postMessage({ type: 'selectConversation', id: convSelect.value || null });
  });
  refreshBtn.addEventListener('click', () => {
    vscode.postMessage({ type: 'refresh' });
  });

  root.addEventListener('click', (e) => {
    const promptEl = e.target.closest('[data-prompt-key]');
    if (promptEl) {
      const key = promptEl.getAttribute('data-prompt-key');
      if (expandedPrompts.has(key)) expandedPrompts.delete(key);
      else expandedPrompts.add(key);
      promptEl.classList.toggle('expanded');
      return;
    }
    const row = e.target.closest('tr[data-conv-id]');
    if (row) {
      vscode.postMessage({ type: 'selectConversation', id: row.getAttribute('data-conv-id') });
    }
  });

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (msg.type !== 'state') return;

    const { pinnedId, active, global, conversations } = msg;

    // Populate conversation selector
    const opts = ['<option value="">Auto (latest active)</option>'];
    for (const c of conversations) {
      const sel = pinnedId === c.id ? ' selected' : '';
      const label = (c.title || c.id.slice(0, 8)) + ' [' + fmtShort(c.totalTokens) + ']';
      opts.push('<option value="' + esc(c.id) + '"' + sel + '>' + esc(label) + '</option>');
    }
    convSelect.innerHTML = opts.join('');

    if (!active) {
      root.innerHTML = '<div class="card empty">No Antigravity transcripts found yet in <code>~/.gemini/antigravity/brain</code>.</div>';
      return;
    }

    const barClass = active.contextPct >= 85 ? 'danger' : (active.contextPct >= 70 ? 'warn' : '');
    const warnHtml = active.contextPct >= 75
      ? '<div class="warn-banner">Context window is at <strong>' + active.contextPct.toFixed(1) + '%</strong>. Consider running <code>/compact</code> to free context space.</div>'
      : '';

    const promptRows = active.prompts.map((p) => {
      const key = active.id + ':' + p.index + ':' + p.stepIndex;
      const exp = expandedPrompts.has(key) ? ' expanded' : '';
      const ctxPct = active.contextLimit > 0 ? Math.min(100, (p.contextEnd / active.contextLimit) * 100) : 0;
      const deltaStr = p.contextDelta >= 0 ? ('+' + fmtShort(p.contextDelta)) : fmtShort(p.contextDelta);
      return '<tr>'
        + '<td><strong>#' + p.index + '</strong><div class="delta">' + esc(fmtTime(p.createdAt)) + '</div></td>'
        + '<td><div class="prompt-text' + exp + '" data-prompt-key="' + esc(key) + '" title="Click to expand">' + esc(p.text) + '</div></td>'
        + '<td><span class="pill">' + esc(p.model || '-') + '</span><div class="delta">' + p.calls + ' call' + (p.calls === 1 ? '' : 's') + '</div></td>'
        + '<td class="num">' + fmt(p.freshInput) + '</td>'
        + '<td class="num">' + fmt(p.cacheRead) + '</td>'
        + '<td class="num"><strong>' + fmt(p.totalInput) + '</strong></td>'
        + '<td class="num"><strong>' + fmt(p.output) + '</strong></td>'
        + '<td class="num">' + fmt(p.total) + '</td>'
        + '<td class="num">' + fmtShort(p.contextEnd) + ' <span class="delta">(' + deltaStr + ')</span>'
        + '<div class="mini-bar"><div style="width:' + ctxPct.toFixed(1) + '%"></div></div></td>'
        + '</tr>';
    }).join('');

    const convRows = conversations.slice(0, 20).map((c) => {
      const isCur = c.id === active.id ? ' active-row' : '';
      return '<tr class="clickable' + isCur + '" data-conv-id="' + esc(c.id) + '">'
        + '<td><div class="prompt-text">' + esc(c.title) + '</div><div class="delta">' + esc(c.id.slice(0, 8)) + ' · ' + esc(fmtTime(c.updatedAt)) + '</div></td>'
        + '<td><span class="pill">' + esc(c.model) + '</span></td>'
        + '<td class="num">' + c.promptCount + '</td>'
        + '<td class="num">' + fmtShort(c.contextTokens) + ' (' + c.contextPct.toFixed(1) + '%)</td>'
        + '<td class="num">' + fmt(c.totalInput) + '</td>'
        + '<td class="num">' + fmt(c.totalOutput) + '</td>'
        + '<td class="num"><strong>' + fmt(c.totalTokens) + '</strong></td>'
        + '</tr>';
    }).join('');

    root.innerHTML =
      '<div class="card">'
        + '<div class="ctx-top">'
          + '<div class="ctx-title">Context Window — <span class="pill">' + esc(active.model) + '</span></div>'
          + '<div class="ctx-meta"><strong>' + fmt(active.contextTokens) + '</strong> / ' + fmt(active.contextLimit) + ' tokens (' + active.contextPct.toFixed(2) + '%)</div>'
        + '</div>'
        + '<div class="bar-track"><div class="bar-fill ' + barClass + '" style="width:' + active.contextPct.toFixed(2) + '%"></div></div>'
        + '<div class="ctx-foot">'
          + '<span>Remaining: ' + fmt(Math.max(0, active.contextLimit - active.contextTokens)) + ' tokens</span>'
          + '<span>Peak this chat: ' + fmt(active.peakContextTokens) + ' · ID: ' + esc(active.id.slice(0, 8)) + '</span>'
        + '</div>'
        + warnHtml
      + '</div>'

      + '<div class="grid">'
        + '<div class="stat">'
          + '<div class="stat-label">Session Input</div>'
          + '<div class="stat-value">' + fmt(active.totalInput) + '</div>'
          + '<div class="stat-sub">Fresh ' + fmt(active.totalFreshInput) + ' · Cache ' + fmt(active.totalCacheRead) + ' (' + active.cacheHitPct.toFixed(0) + '% hit)</div>'
        + '</div>'
        + '<div class="stat">'
          + '<div class="stat-label">Session Output</div>'
          + '<div class="stat-value">' + fmt(active.totalOutput) + '</div>'
          + '<div class="stat-sub">' + active.promptCount + ' prompts · ' + active.callCount + ' model calls</div>'
        + '</div>'
        + '<div class="stat">'
          + '<div class="stat-label">Session Total</div>'
          + '<div class="stat-value">' + fmt(active.totalTokens) + '</div>'
          + '<div class="stat-sub">Input + Output across all turns</div>'
        + '</div>'
        + '<div class="stat">'
          + '<div class="stat-label">Global (' + global.conversationCount + ' chats)</div>'
          + '<div class="stat-value">' + fmtShort(global.totalTokens) + '</div>'
          + '<div class="stat-sub">In ' + fmtShort(global.totalInput) + ' (' + global.cacheHitPct.toFixed(0) + '% cache) · Out ' + fmtShort(global.totalOutput) + '</div>'
        + '</div>'
      + '</div>'

      + '<div class="card">'
        + '<h2><span>Per-Prompt Token Usage</span><span class="ctx-meta">Click any prompt text to expand</span></h2>'
        + '<div class="table-wrap"><table>'
          + '<thead><tr>'
            + '<th>#</th><th>Prompt</th><th>Model</th>'
            + '<th class="num">Fresh In</th><th class="num">Cache Read</th><th class="num">Total In</th>'
            + '<th class="num">Output</th><th class="num">Total</th><th class="num">Context After</th>'
          + '</tr></thead>'
          + '<tbody>' + (promptRows || '<tr><td colspan="9" class="empty">No model calls recorded yet.</td></tr>') + '</tbody>'
        + '</table></div>'
      + '</div>'

      + '<div class="card">'
        + '<h2><span>All Conversations (Global)</span><span class="ctx-meta">Click a row to inspect</span></h2>'
        + '<div class="table-wrap"><table>'
          + '<thead><tr>'
            + '<th>Conversation</th><th>Model</th><th class="num">Prompts</th>'
            + '<th class="num">Context</th><th class="num">Input</th><th class="num">Output</th><th class="num">Total</th>'
          + '</tr></thead>'
          + '<tbody>' + convRows + '</tbody>'
        + '</table></div>'
      + '</div>';
  });
</script>
</body>
</html>`;
}

function openDashboard() {
  if (panel) {
    panel.reveal(vscode.ViewColumn.Beside);
    refresh();
    return;
  }

  panel = vscode.window.createWebviewPanel(
    'antigravityTokenTracker',
    'Antigravity Token & Context Tracker',
    vscode.ViewColumn.Beside,
    { enableScripts: true, retainContextWhenHidden: true }
  );

  panel.webview.html = getWebviewHtml(panel.webview);

  panel.webview.onDidReceiveMessage((msg) => {
    if (msg.type === 'selectConversation') {
      pinnedConversationId = msg.id || null;
      refresh();
    } else if (msg.type === 'refresh') {
      refresh();
    }
  });

  panel.onDidDispose(() => {
    panel = null;
  });

  refresh();
}

function startPolling() {
  if (timer) clearInterval(timer);
  const { refreshIntervalMs } = getConfig();
  timer = setInterval(refresh, refreshIntervalMs);
}

function activate(context) {
  store = new TranscriptStore();

  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 1000);
  statusBar.command = 'antigravityTokenTracker.openDashboard';
  statusBar.show();

  context.subscriptions.push(
    statusBar,
    vscode.commands.registerCommand('antigravityTokenTracker.openDashboard', openDashboard),
    vscode.commands.registerCommand('antigravityTokenTracker.refresh', refresh),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('antigravityTokenTracker')) {
        startPolling();
        refresh();
      }
    }),
    { dispose: () => { if (timer) clearInterval(timer); } }
  );

  refresh();
  startPolling();
}

function deactivate() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = { activate, deactivate };
