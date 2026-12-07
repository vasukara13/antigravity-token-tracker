# Antigravity Token & Context Tracker

A zero-dependency **Antigravity IDE** extension that shows your live **context window fill** and tracks **input, cache read, and output token usage** — globally and per prompt.

## Features

- **Global Status Bar**: Live `Ctx <used>/<limit> (<pct>%) · In <total> · Out <total>` in every Antigravity IDE window, with warning colors at 70% (amber) and 85% (red) and a hover tooltip showing the last 5 prompts.
- **Live Webview Dashboard**: Click the status bar item (or run `Antigravity: Open Token Usage & Context Window`) to inspect:
  - **Context Window Gauge** with remaining tokens, peak context, model name, and a `/compact` reminder above 75%.
  - **Session & Global Totals**: Fresh Input, Cache Read (+ Cache Hit %), Output, and Grand Total across all local conversations.
  - **Per-Prompt Breakdown**: Every prompt's text (click to expand), model, LLM call count, Fresh In, Cache Read, Total In, Output, Prompt Total, and Context Window After (`+delta`).
  - **Conversation Switcher**: Auto-follows the latest active chat or lets you inspect any past conversation.
- **Real Data, Zero Overhead**: Reads Antigravity's local `transcript.jsonl` files under `~/.gemini/antigravity/brain/` with `mtime` caching and zero external `npm` dependencies.

## Install

Build and install the `.vsix` locally:

```powershell
git clone https://github.com/vasukara13/antigravity-token-tracker.git
cd antigravity-token-tracker
python build-vsix.py
antigravity-ide --install-extension antigravity-token-tracker-0.1.0.vsix --force
```

Then run **`Ctrl+Shift+P` → `Developer: Reload Window`** in Antigravity IDE.

*(If you use the `antigravity` CLI instead of `antigravity-ide`, replace `antigravity-ide` with `antigravity`.)*

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `antigravityTokenTracker.refreshIntervalMs` | `2500` | Live polling interval in milliseconds (minimum `1000`). |
| `antigravityTokenTracker.contextLimits` | `{"gemini": 1048576, "claude": 200000, "gpt": 128000, "default": 1048576}` | Context window limits matched by lowercase model prefix. |

## Test

```powershell
node test.js
```

## License

MIT
