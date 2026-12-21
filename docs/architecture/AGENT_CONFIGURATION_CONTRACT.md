# Agent configuration contract (first compatibility projection)

**Status:** schema version 1 read-only projection shared by existing customer-agent revisions and new operator call-template version snapshots. It is not yet a complete customer-editable Agent API contract or a provider deployment contract.

This contract establishes a loss-aware boundary before operator templates and customer agents are consolidated. For operator templates, it is stored inside new `call_template_versions.snapshot` rows under `agent_configuration`. Customer agent and revision responses derive the same object from the basic customer columns; no database columns are added for this projection. Existing flat snapshot fields remain present for rollback and operator clients. No records are moved, ownership is not inferred, and old snapshots remain readable.

## Version 1 shape

```json
{
  "schema_version": 1,
  "identity": { "name": "...", "description": "..." },
  "context": { "business_id": "..." },
  "instructions": { "system_prompt": "...", "greeting": "..." },
  "objectives": { "tags": [], "profile": "..." },
  "voice": { "model_preference": "..." },
  "workflows": {
    "digit_capture": {
      "supported": true,
      "requires_otp": false,
      "expected_length": null,
      "allow_terminator": false,
      "terminator_char": null
    },
    "payment": {
      "supported": null,
      "enabled": false,
      "connector": null,
      "amount": null,
      "currency": null,
      "description": null,
      "policy": null,
      "messages": {
        "start": null,
        "success": null,
        "failure": null,
        "retry": null
      }
    }
  }
}
```

`null` means the legacy record did not specify a value; it must not be silently converted to an affirmative capability. Payment `amount` is represented as a decimal string to preserve currency precision; the other existing Boolean and numeric fields are normalized for this projection only. This does not claim that these fields implement a generic workflow graph, arbitrary validation, scheduling, or payment execution.

## Legacy field mapping and boundaries

| Existing `call_templates` field | Version 1 field | Notes |
| --- | --- | --- |
| `name`, `description` | `identity.name`, `identity.description` | Identity only; no workspace ownership is implied. |
| `business_id` | `context.business_id` | Preserved as an opaque reference, not interpreted as a business-purpose string. |
| `prompt`, `first_message` | `instructions.system_prompt`, `instructions.greeting` | Retains the existing prompt/greeting distinction. |
| `objective_tags`, `default_profile` | `objectives.tags`, `objectives.profile` | Profile remains the current profile identifier; it is not generalized into a workflow. |
| `voice_model` | `voice.model_preference` | Opaque preference; this projection does not assert provider parity or availability. |
| `supports_digit_capture`, `requires_otp`, `expected_length`, `allow_terminator`, `terminator_char` | `workflows.digit_capture.*` | Captures the existing DTMF/OTP controls only. |
| `supports_payment`, `payment_enabled`, `payment_connector`, `payment_amount`, `payment_currency`, `payment_description`, `payment_policy`, `payment_*_message` | `workflows.payment.*` | Keeps support, enablement, connector, policy, and user-facing messages distinct. |
| `speko_agent_id`, `speko_agent_version` | Not in `agent_configuration` | Remain provider binding metadata in the legacy snapshot. A Speko version is not a Voicednut Agent version. |
| `version`, `lifecycle_state`, review/promotion timestamps and actors | Not in `agent_configuration` | Voicednut template version and operator governance state remain separate from configuration. |

The `agent_configuration` value is a derived projection, not a new write surface. Legacy flat fields remain the authoritative stored source and remain available for rollback; runtime paths consume normalized projected values for current call behavior. New `call_created` state records the projection for operator-template outbound calls, configured inbound routes with a resolved template/prompt, and gated customer staging calls, alongside their existing Voicednut script or customer-agent version identifiers where available. Historical operator calls load the requested immutable template snapshot when available; if it is absent, the legacy payload fallback remains and no current-template projection is falsely attributed to that old version. The call state uses the existing JSON state table, so no schema migration is needed; legacy calls are not backfilled. Customer output exposes only the existing customer-supported fields in that shape; provider, tool, payment, and workflow writes remain rejected. Operator diff responses continue reporting legacy fields and omit this derived duplicate. Provider bindings, lifecycle, idempotency, review states, and historical IDs are unchanged.

Customer revisions may additionally carry a separate `template_variables` array backed by `template_variables_json` columns. This is intentionally not folded into projection schema v1 so existing operator/customer projection consumers retain their exact-key contract. The customer API validates declarations and `{{name}}` references and offers a bounded non-executing preview; customer call dispatch does not resolve these declarations yet.

## Next migration requirements

Before this becomes a general AgentService contract, define ownership and authorization for operator versus customer agents, an additive bidirectional migration/rollback policy, validation for each section, immutable Voicednut version references on calls, and provider-specific deployment overlays. Do not expose payment, tool, provider, voice, or workflow writes to customer agents from this projection alone.
