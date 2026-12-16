# Changelog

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
