# AI provider migration

ODD feature tracker for migrating the assistant from Ollama. The independent Dashboard spacing task is out of scope.

## Specs

- **S1 — Human request:** «Okey necesitamos cambiar el proveedor de ollama a google ai studio, groq cloud»
- **S2 — Selected option:** «Google AI Studio y Groq Cloud»
  - Displayed effect (context only, not a new requirement): «Podrás elegir un proveedor activo desde Configuración. La app enviará cada solicitud solo al proveedor seleccionado.»

## Tasks

- [ ] **T1 [S1–S2] — In progress:** Implement provider-specific request and response adapters with tests. Route: implementation worker and independent verifier. Commit: pending.
- [ ] **T2 [S1–S2] — Pending:** Connect the protected AI settings, credential, and chat contracts; add provider selection in Configuración and tests while preserving existing assistant confirmation and history. Route: implementation worker and independent verifier (risk item 2: credential routing). Commit: pending.

## T1 transport contract for the future main-process IPC handlers

- `require('./ai-providers.cjs')` exports `listAiProviders()` and `getAiProvider(id)`. They return immutable public metadata (`{ id, label, models: string[] }`), or `undefined` for an unknown ID on lookup. Valid pairs are `gemini` / `gemini-3.1-flash-lite` and `groq` / `openai/gpt-oss-20b` or `openai/gpt-oss-120b`. There is no implicit selection or fallback.
- `requestAiText({ provider, model, apiKey, messages, signal, fetchImpl })` returns a `Promise<string>` containing unchanged visible assistant text. Pass the manually selected provider and model, that provider's key (non-empty printable ASCII without spaces), and ordered `{ role, content: string }` messages: an optional leading `system` followed by one or more `user`/`assistant` messages. Main owns the `AbortSignal`; `fetchImpl` defaults to global `fetch` and is only a main-process/test injection. Do not expose the key, signal, or fetch injection to the renderer. Main still parses the JSON-text proposal and enforces the existing local confirmation flow; the transport does neither.
- Rejections are `Error` objects with a safe Spanish `message` and a `code`: `INVALID_PROVIDER`, `INVALID_MODEL`, `INVALID_API_KEY`, `INVALID_MESSAGES`, `ABORTED`, `NETWORK_ERROR`, `INVALID_RESPONSE`, `UNAUTHORIZED` (401), `FORBIDDEN` (403), `PAYMENT_REQUIRED` (402), `RATE_LIMITED` (429), or `HTTP_ERROR`. If IPC needs the code, main must explicitly forward it; do not forward raw fetch errors or provider bodies.
- API references: [Gemini text generation](https://ai.google.dev/gemini-api/docs/generate-content/text-generation), [Groq chat completions](https://console.groq.com/docs/api-reference#chat-create).

## Log

- **L1 — Human request recorded:** «Okey necesitamos cambiar el proveedor de ollama a google ai studio, groq cloud»
- **L2 — Option selected:** «Google AI Studio y Groq Cloud»
- **L3 — Slice forecast:** T1 first, then T2. Aim for around 400 changed lines per coherent work unit; this is a planning guideline, not a hard cap. Use ask-on-risk for delivery if applicable, with credential routing flagged for T2.
- **L4 — Existing behavior guardrails (context, not additional user specs):** Keep authenticated IPC protection, the existing confirmation flow (including at-most-once execution), and persisted conversation history intact across floating chat and workspace.
- **L5 — Bootstrap:** Tracking document only; no source or test changes. Behavior RED/GREEN does not apply to this documentation-only work.
- **L6 — T1 RED:** `node scripts/verify-ai-providers.cjs` exited 1 on the empty transport scaffold (0 passed, 10 failed): catalogue absent, requests unimplemented, and expected error codes absent.
- **L7 — T1 GREEN:** `node scripts/verify-ai-providers.cjs` exited 0 (10 passed). Synthetic fetches verified both provider contracts, one-provider authentication, cancellation, unchanged JSON proposal text, and sanitized failures; no live network traffic.
- **L8 — T1 PRESERVE:** Both sets of mocked requests matched the same exact input system, user, and assistant-history strings, including whitespace and Unicode. `git diff --exit-code HEAD -- electron/main.cjs electron/preload.cjs electron/credentials.cjs electron/database.cjs src` exited 0: existing Ollama, IPC, persistence, and renderer paths are unchanged. T1 stays In progress pending parent verification and commit.
- **L9 — T1 null-input regression:** RED: `node scripts/verify-ai-providers.cjs` exited 1 (10 passed, 1 failed); `rejects null request options with INVALID_PROVIDER before calling fetch` found `code === undefined`, with zero fetch calls. GREEN: the same command exited 0 (11 passed); `requestAiText(null)` rejected with `INVALID_PROVIDER` and `El proveedor de IA seleccionado no es válido.`, with zero fetch calls. PRESERVE: all 10 prior tests passed both before and after the fix.
