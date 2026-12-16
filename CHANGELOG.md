# Changelog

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