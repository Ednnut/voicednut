---
name: codegen
description: Generate or modify Voicednut API and Telegram bot code when a feature spans provider wiring, user interaction, or reliability behavior.
---

# Codegen

Use this skill for substantial API/bot implementation work in this repository.

## Workflow

1. Read the root `AGENTS.md`, inspect the working tree, and treat existing uncommitted edits as user-owned.
2. Trace the complete path before editing: bot input and callback/conversation, HTTP payload, API route and validation, provider adapter, persistence, webhook/status update, and user-visible result.
3. Reuse the existing provider adapter, route/service, state, error, and test abstractions. Keep provider-specific behavior inside the provider integration already responsible for it.
4. For provider SDK methods and request/response fields, verify the installed SDK implementation or authoritative provider docs. Never infer support from a UI label alone.
5. Keep call creation idempotent. Distinguish a definite preflight rejection from a request with an uncertain external outcome; never recommend a fresh call while the prior outcome may be unknown.
6. Keep secrets server-side and logs/user messages sanitized. Preserve request IDs where the API and bot already support them.
7. Add focused tests alongside changes. Cover the API contract and bot interpretation together where feasible, including invalid inputs, provider unavailable, duplicate/uncertain outcomes, and exclusive-provider behavior.
8. Run focused tests, then relevant package tests when practical. Inspect the final diff and report checks accurately.

## Boundaries

- Preserve existing Telegram commands, callbacks, conversations, provider integrations, and public API behavior unless the request explicitly changes them.
- Do not add slash commands or modify the Mini App for Speko work unless explicitly requested.
- Use mocked/fake provider clients in tests. Do not place real calls, deploy agents, change production configuration, mutate numbers, or run production migrations without separate explicit approval.
- Do not claim the system is bug-free; describe coverage and remaining unverified behavior.
