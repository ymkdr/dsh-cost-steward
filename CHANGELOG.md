# Changelog

## 0.5.4 — 2026-12-27

- Update for DSH `0.4.0-rc.1`: read the current model from the model-directory store in the client (the 0.4 model-options slot no longer provides `useModel`), and use the `remote:commands` service key.
- Declare `engines.dsh: ^0.4.0-rc.1`. DSH 0.3 users should stay on `0.5.3`.

## 0.5.3 — 2026-12-24

- Declare `engines.dsh: ^0.3.0-rc.5` so a future DSH major release cannot load this checkout unreviewed.

## 0.5.2 — 2026-12-22

- Add a per-user-turn web search/fetch cap (default 8 distinct root calls): inject a stop reminder, then guard blocks further search until the next user message.
- Do not count ask_user_question timeouts or web_search/web_fetch failures as task-complexity failures for auto escalation.
- Default pasted exam/question sets to answer + brief explanation, without web searching for the original answers.
- Select effort synchronously when the route capability is cached, and warm the configured route at startup; fixes the first step still using the previous effort.

## 0.5.1 — 2026-12-21

- Cap automatic selection at `high` by default; `xhigh` is opt-in via `maxAutoEffort` to keep cost growth in check.
- Restore configurable `defaultEffort` handling through capability fallback (low..xhigh).
- Cache per-route model capability lookups for 5 minutes instead of resolving every user message.
- Update README: Host-only wording, cache note, real DeepSeek Flash tier behavior, max stays manual.

## 0.5.0 — 2026-12-21

- Select low, medium, high or xhigh from the actual model metadata, including relay routes.
- Respect manual overrides and route changes. Escalate repeated failures without downgrading an existing higher tier.

## 0.4.0 — 2026-12-16

- Add runtime escalation signals: two distinct failed tool results in a user turn escalate an unlocked session to high.
- Escalate an unlocked auto turn to high after step 16; the next user message resets signal state.
- Thresholds are configurable via `failureThreshold` and `stepThreshold` (0 disables).
- Add tests for failure de-duplication, step threshold, and next-message reset.

## 0.3.3 — 2026-12-16

- Fix the toggle command error by declaring the `remote.commands` client service dependency.

## 0.3.2 — 2026-12-16

- Toggle the Auto action off by clicking it again: the check mark disappears and the manual default effort is restored.
- Add the local Host command `/cost-steward on|off`; it sets both the model selection and the manual lock, so toggle-off works even when the default equals the last auto effort.
- Make toggling fully deterministic without requiring a different effort to be selected first.

## 0.3.1 — 2026-12-16

- Show explicit Auto state in the model menu: `✓ 自动选档 · 已启用` versus `未启用`.
- Keep the menu open after enabling Auto so the changed state is visible immediately.
- Track per-session UI state from menu selections and persist it in localStorage.

## 0.3.0 — 2026-12-16

- Add an **自动选档** action to the model menu via the official `conversation.input.model.options` slot.
- Selecting it clears manual lock (Auto/omitted effort); the next user message resumes task-based selection.
- Document that DSH's effort submenu has no insertion point, so Auto is a row in the same menu rather than a fourth effort button.

## 0.2.0 — 2026-12-16

- Respect manual reasoning selection as a per-session lock; unlock with `恢复自动选档`.
- Stop auto-selecting `off` for DeepSeek Account (DSH hides that effort in its UI).
- Narrow the ask-first rule: only attachments/ambiguous large deliverables; no extra round for ordinary short questions.
- Add persistent per-session state and decision audit log (`~/.dsh/cost-steward`).
- Update tests and docs.

## 0.1.0 — 2026-12-15

- Initial release: delivery-depth clarification policy, low-risk work rules.
- Auto-selects off/low/high reasoning effort for deepseek-account/deepseek-flash from the user's message.
- Includes mock classification tests.
