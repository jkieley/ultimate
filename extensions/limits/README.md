Shows Claude Code and OpenAI Codex subscription usage and Fireworks monthly account spend in the title bar. Each provider has its own reading; subscription windows are not API limits.

## How it works

- **Claude Code:** each Claude Code answer already carries the `claude-code.rate-limit` diagnostic. The title bar uses its subscription windows without making any extra Claude request.
- **Codex:** reads `chatgpt.com/backend-api/wham/usage` with the ChatGPT login, as the Codex CLI does, on host open and after a Codex answer, at most once every 10 minutes.
- **Fireworks:** reads the `usage` of the [monthly spend quota](https://docs.fireworks.ai/guides/quotas_usage/account-quotas#monthly-spend-limit) from the [official Fireworks API](https://docs.fireworks.ai/api-reference/get-quota). This is metered spend for the whole account, including other clients and usage paid for with credits. The Fireworks login must identify exactly one account. It reads on host open and after a Fireworks answer, at most once every 10 minutes; Fireworks' metering can lag live traffic.

Credentials stay in memory. Readings live in the `limits.state` document on conversation 1, so open pages update together. Nothing polls the providers on a timer. Failed refreshes don't turn missing readings into zero; a usable last reading is marked as such. Once the UTC month changes, Fireworks waits for a reading dated in the new month instead of presenting last month's spend as current or guessing a reset time.

## What the title bar shows

On desktop, each provider has its own indicator and details. On smaller screens, one compact control keeps the Codex value visible when available and opens all provider details. For a subscription, the indicator shows the highest share used across that subscription's windows that have not reset. The popover shows each window and when it resets. Stale or failed refreshes dim the last-known value and explain why in the details.

## Fireworks display budget

Without a budget, the Fireworks indicator shows reported USD spend. To show spend against a budget, add a positive `limits.fireworksBudgetUsd` number in your user `~/.ultimate/settings.json` (not in project settings). For example:

```json
{
  "limits": { "fireworksBudgetUsd": 50 }
}
```

This sets a display budget in Ultimate. It does not use or change the spending limit enforced by Fireworks.

The Claude and OpenAI marks are from Simple Icons (CC0).
