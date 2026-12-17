Shows how much of your Claude Code and OpenAI Codex subscription limits is used, in one global title-bar chip with a popover per subscription. These are subscription windows, not API limits.

## How it works

- **Claude Code:** every Claude Code answer already carries Claude Code's rate-limit reading (the `claude-code.rate-limit` diagnostic, its `unifiedWindows`). An `afterResponse` hook keeps the newest one; nothing extra is requested.
- **Codex:** after a Codex answer, and once when the host opens, it reads `chatgpt.com/backend-api/wham/usage` with the ChatGPT login, as the Codex CLI does, at most every 10 minutes. The token is used in memory only. A failed read keeps the last windows and notes the error.
- Readings live in the `limits.state` document on conversation 1, so every open page updates at once. Nothing polls on a timer; a crash loses at most one reading, which the next answer takes again.

## The chip

`titlebar.right`, beside the command palette on every surface, and directly in the top bar on a phone. Desktop shows the subscription names; phones keep the compact bar and percentage with an accessible subscription-usage label. It shows the highest share used across every window of every subscription (a window past its reset is left out), warning from 80 %, error from 95 % or a window that is limited. No chip until a reading exists; it dims once every reading is older than 6 hours. The popover lists each subscription with its plan and the age of its reading, and each window (weekly first, then five hours) as a bar with its reset time. It opens below the chip, stays within the viewport and scrolls when needed.

The Claude and OpenAI marks are from Simple Icons (CC0).
