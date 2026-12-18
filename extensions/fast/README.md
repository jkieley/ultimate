Fast mode runs supported OpenAI models on the priority tier and can request the Ultra-fast tier for Codex.

**Ultra-fast mode:** Press the rocket in the top right or use **Settings → Fast mode → Ultra-fast mode for all Codex models**.
It defaults off and saves `ultraFastMode: true` (or `false`) only in `~/.ultimate/settings.json`; a project's setting is ignored.
When on, every `openai-codex/` request, including agents, branches, the lander, summaries and new model IDs, asks for
`service_tier: "ultrafast"` instead of priority or the default tier. It applies to the next request without a restart.
Turning it off restores all prior Fast behavior without changing the global Fast setting or any scoped choices.
OpenAI API (`openai/`) and other providers are unaffected by Ultra-fast mode.

OpenAI restricts Ultra-fast access by account and model. The Responses SDK documents it for `gpt-5.6-sol`;
requesting it does not grant access or guarantee it will be served. If OpenAI rejects a request, turn Ultra-fast off
and retry; Ultimate does not silently downgrade it. Usage and pricing can differ from Standard and priority;
Ultimate's displayed cost does not account for Ultra-fast pricing. The `setUltraFast` action takes `{ on: boolean }`
and returns the status (`ultraFast` is the saved opt-in).

**Settings → Fast mode → Fast mode for all supported models** enables it across every project on this machine,
including agents and summaries. It defaults off and saves `fastMode: true` (or `false`) only in
`~/.ultimate/settings.json`; a project's `fastMode` is ignored. It applies to every `openai-codex/` and `openai/`
model request, including new model IDs, without maintaining a list. Other providers are unchanged. Changes apply
to the next request without a restart.

While on, it takes priority over scoped choices. The model and family switches show Fast mode on and cannot turn it
off; their saved opt-ins are preserved. Turning the global switch off restores existing model, family, definition,
and preview behavior without changing any of those settings. The `setGlobal` action takes `{ on: boolean }` and
returns the status; `status` includes `global`, `ultraFast`, `models`, and `project`.

For individual opt-ins, set `fastModels` to `"provider/id"` names in `~/.ultimate/settings.json`, or in a project's `.ultimate/settings.json`,
which replaces the user's list:

```json
{ "fastModels": ["openai-codex/gpt-6.1-sol"] }
```

The composer's model popover shows a **Fast mode** switch for `openai-codex/` (ChatGPT/Codex login) and `openai/`
models. It adds that model to the user's `fastModels` or removes it (the `set` action), so it applies to every
request to the model, not just the shown conversation. While a project's settings set the list, the switch is disabled
and the project file decides.

**Settings → Agents & model families** offers the same switch in a family's editor for agents in that family only.
Saving it sets `fast: true` on the family. The next request uses the conversation's recorded family, not a match by
model id: another family or a pinned model on the same provider stays independent. Standalone summaries and pinned
previews keep their own speed settings. Turning off one opt-in does not cancel the others.

A definition can also ask for it: `fast: true` in its frontmatter (the shipped `worker` sets it) puts the requests
of conversations running that definition on the priority tier, whatever `fastModels` says, so the lander on the same
model stays standard. It applies only on `openai-codex/` and `openai/` models; on any other provider it is ignored. Before
each request on an OpenAI model, a `beforeRequest` hook reads the recorded family and finds the definition the conversation runs (subagents'
`Profile` doc for children and standing agents; else its label, as for branches and the lander),
then marks the request's provider session for the overlay if either asks for Fast mode. A compaction uses the
same session, so it follows the conversation's last request. An overlay file may set `fast` too.

Every request to a listed model goes fast: conversations, subagents whose definition names it (workers, the lander,
reviewers), and summaries. The list is read at each request, so a change applies to the next one. Only `openai-codex/`
and `openai/` models are accepted; any other entry makes the extension ignore the configured list and show a notice.

The composer reads the requested tier, not the tier OpenAI will serve. It combines `status` (including any preview opt-in)
with `scopedFast`, which takes no arguments and reads the current conversation's model, recorded family and Fast opt-in
from its family or definition.

The extension registers an overlay on both providers whose stream adds the requested `service_tier` to the Responses
payload and leaves every other request unchanged. pi-ai's simple stream options drop `serviceTier`, so it is set through
`onPayload`. The caller's hook runs as usual, but cannot replace the machine-wide Ultra-fast tier on Codex. The ChatGPT
login rejects the documented `"fast"` value and accepts `"priority"`, the same tier.

Fast mode costs more. With the ChatGPT/Codex login it can consume included usage up to 2.5× as fast as Standard;
with an API key, supported models are typically billed at 2× Standard. Availability and rates depend on the model
and plan. The ChatGPT login reports `service_tier: "default"` even for priority requests, so displayed costs stay
at Standard list prices.

Verification: `pnpm test extensions/fast/` (scripted payloads; no billed model requests).
