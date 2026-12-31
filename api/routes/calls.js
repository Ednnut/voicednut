const { runPostCallQaEvaluation } = require("../evaluation/postCallQaService");
const { scopeOutboundCallIdempotencyKey } = require("../utils/outboundCallIdempotency");
const { registerCallOptionsRoutes } = require("./callOptionsRoutes");

const MAX_CALL_TIMELINE_OFFSET = 1000000;

function createOutboundCallHandler(ctx = {}) {
  const {
    sendApiError,
    resolveHost,
    config,
    placeOutboundCall,
    buildErrorDetails,
    getCurrentProvider,
  } = ctx;

  return async function handleOutboundCall(req, res) {
    try {
      const body = req.body;
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return sendApiError(
          res,
          400,
          "validation_error",
          "A JSON object is required",
          req.requestId || null,
        );
      }
      let serializedBodyBytes = 0;
      try {
        serializedBodyBytes = Buffer.byteLength(JSON.stringify(body), "utf8");
      } catch (_) {
        serializedBodyBytes = Number.POSITIVE_INFINITY;
      }
      if (serializedBodyBytes > 65536) {
        return sendApiError(
          res,
          413,
          "request_too_large",
          "Outbound call request must be 64 KB or smaller",
          req.requestId || null,
        );
      }
      const optionalTextIsValid = (key, maxLength, allowNumber = false) => {
        if (body[key] === undefined || body[key] === null) return true;
        const value = body[key];
        return (
          (typeof value === "string" || (allowNumber && typeof value === "number")) &&
          String(value).length <= maxLength
        );
      };
      const optionalBooleanIsValid = (key) => {
        if (body[key] === undefined || body[key] === null) return true;
        if (typeof body[key] === "boolean" || body[key] === 0 || body[key] === 1) return true;
        return typeof body[key] === "string" &&
          ["true", "false", "yes", "no", "on", "off", "0", "1"]
            .includes(body[key].trim().toLowerCase());
      };
      const optionalFiniteNumberIsValid = (key, minimum = null, maximum = null) => {
        if (body[key] === undefined || body[key] === null || body[key] === "") return true;
        if (!(["number", "string"].includes(typeof body[key]))) return false;
        const numeric = Number(body[key]);
        if (!Number.isFinite(numeric)) return false;
        return (minimum === null || numeric >= minimum) &&
          (maximum === null || numeric <= maximum);
      };
      const optionalPlainObjectIsValid = (key, maxBytes) => {
        if (body[key] === undefined || body[key] === null) return true;
        if (typeof body[key] !== "object" || Array.isArray(body[key])) return false;
        try {
          return Buffer.byteLength(JSON.stringify(body[key]), "utf8") <= maxBytes;
        } catch (_) {
          return false;
        }
      };
      const optionalTextOrObjectIsValid = (key, maxLength, maxBytes) => {
        if (body[key] === undefined || body[key] === null) return true;
        if (typeof body[key] === "string") return body[key].length <= maxLength;
        return optionalPlainObjectIsValid(key, maxBytes);
      };
      if (
        typeof body.number !== "string" ||
        !optionalTextIsValid("prompt", 12000) ||
        !optionalTextIsValid("first_message", 1000) ||
        !optionalTextIsValid("customer_name", 200) ||
        !optionalTextIsValid("victim_name", 200) ||
        !optionalTextIsValid("user_chat_id", 128, true) ||
        !optionalTextIsValid("business_id", 128, true) ||
        !optionalTextIsValid("script", 128) ||
        !optionalTextIsValid("script_version", 32, true) ||
        !optionalTextIsValid("call_profile", 64) ||
        !optionalTextIsValid("profile", 64) ||
        !optionalTextIsValid("profile_lock_mode", 32) ||
        !optionalTextIsValid("purpose", 128) ||
        !optionalTextIsValid("preferred_provider", 32) ||
        !optionalTextIsValid("call_provider", 32) ||
        !optionalTextIsValid("emotion", 64) ||
        !optionalTextIsValid("urgency", 64) ||
        !optionalTextIsValid("technical_level", 64) ||
        !optionalTextIsValid("voice_model", 128) ||
        !optionalTextIsValid("collection_profile", 64) ||
        !optionalTextIsValid("collection_expected_length", 32, true) ||
        !optionalTextIsValid("profile_confidence_gate", 32) ||
        !optionalTextIsValid("payment_connector", 32) ||
        !optionalTextIsValid("payment_currency", 8) ||
        !optionalTextIsValid("payment_description", 500) ||
        !optionalTextIsValid("payment_start_message", 1000) ||
        !optionalTextIsValid("payment_success_message", 1000) ||
        !optionalTextIsValid("payment_failure_message", 1000) ||
        !optionalTextIsValid("payment_retry_message", 1000) ||
        !optionalTextIsValid("speko_agent_id", 128) ||
        !optionalTextIsValid("speko_agent_version", 32, true) ||
        !optionalTextIsValid("preferred_provider", 32) ||
        !optionalTextIsValid("call_provider", 32) ||
        !optionalTextIsValid("idempotency_key", 160) ||
        !optionalBooleanIsValid("auto_attach_profile") ||
        !optionalBooleanIsValid("conversation_profile_lock") ||
        !optionalBooleanIsValid("profile_lock") ||
        !optionalBooleanIsValid("payment_enabled") ||
        !optionalBooleanIsValid("collection_mask_for_gpt") ||
        !optionalBooleanIsValid("collection_speak_confirmation") ||
        !optionalFiniteNumberIsValid("collection_timeout_s", 1, 3600) ||
        !optionalFiniteNumberIsValid("collection_max_retries", 0, 20) ||
        !optionalFiniteNumberIsValid("payment_amount", 0, 10000000) ||
        !optionalPlainObjectIsValid("attached_profile", 8192) ||
        !optionalTextOrObjectIsValid("conversation_profile", 64, 8192) ||
        !optionalPlainObjectIsValid("variables", 16384) ||
        !optionalPlainObjectIsValid("payment_policy", 8192) ||
        !optionalPlainObjectIsValid("speko_options", 16384) ||
        (body.script_id !== undefined && body.script_id !== null &&
          (!(["string", "number"].includes(typeof body.script_id)) ||
            !/^\d{1,16}$/.test(String(body.script_id).trim()) ||
            Number(body.script_id) < 1))
      ) {
        return sendApiError(
          res,
          400,
          "validation_error",
          "Outbound call fields have invalid types or exceed their allowed lengths",
          req.requestId || null,
        );
      }
      const number = body.number.trim();
      const prompt = String(body.prompt || "").trim();
      const firstMessage = String(body.first_message || "").trim();
      const scriptId =
        body.script_id !== undefined && body.script_id !== null
          ? String(body.script_id).trim()
          : "";
      const hasInlineScript = Boolean(prompt && firstMessage);
      const hasTemplateScript = Boolean(scriptId);
      if (!number || (!hasInlineScript && !hasTemplateScript)) {
        return sendApiError(
          res,
          400,
          "validation_error",
          "number and either (prompt + first_message) or script_id are required",
          req.requestId || null,
        );
      }
      if (!/^\+[1-9]\d{1,14}$/.test(number)) {
        return sendApiError(
          res,
          400,
          "invalid_phone_number",
          "Invalid phone number format. Use E.164 format (e.g., +1234567890)",
          req.requestId || null,
        );
      }

      const bodyIdempotencyKey = body.idempotency_key == null
        ? ""
        : String(body.idempotency_key).trim();
      const headerIdempotencyKey = req.headers?.["idempotency-key"] == null
        ? ""
        : String(req.headers["idempotency-key"]).trim();
      if (
        (bodyIdempotencyKey && !/^[A-Za-z0-9._:-]{8,160}$/.test(bodyIdempotencyKey)) ||
        (headerIdempotencyKey && !/^[A-Za-z0-9._:-]{8,160}$/.test(headerIdempotencyKey))
      ) {
        return sendApiError(
          res,
          400,
          "invalid_idempotency_key",
          "Idempotency key must be 8–160 characters using letters, digits, dot, underscore, colon, or hyphen",
          req.requestId || null,
        );
      }
      if (bodyIdempotencyKey && headerIdempotencyKey && bodyIdempotencyKey !== headerIdempotencyKey) {
        return sendApiError(
          res,
          400,
          "idempotency_key_mismatch",
          "Body and Idempotency-Key header values must match",
          req.requestId || null,
        );
      }

      const resolvedCustomerName =
        body.customer_name ?? body.victim_name ?? null;
      const payload = {
        number,
        prompt,
        first_message: firstMessage,
        idempotency_key: bodyIdempotencyKey || headerIdempotencyKey || null,
        user_chat_id: body.user_chat_id,
        customer_name: resolvedCustomerName,
        business_id: req.body?.business_id,
        script: req.body?.script,
        script_id: req.body?.script_id,
        script_version: req.body?.script_version,
  call_profile:
    req.body?.call_profile ||
    req.body?.conversation_profile ||
    req.body?.profile,
  attached_profile: req.body?.attached_profile,
  auto_attach_profile: req.body?.auto_attach_profile,
  profile_lock_mode: req.body?.profile_lock_mode,
  conversation_profile: req.body?.conversation_profile,
  conversation_profile_lock:
    req.body?.conversation_profile_lock ?? req.body?.profile_lock,
        profile_confidence_gate:
          req.body?.profile_confidence_gate,
        purpose: req.body?.purpose || req.body?.call_profile || req.body?.profile,
        preferred_provider:
          req.body?.preferred_provider || req.body?.call_provider || null,
        emotion: req.body?.emotion,
        urgency: req.body?.urgency,
        technical_level: req.body?.technical_level,
        voice_model: req.body?.voice_model,
        collection_profile: req.body?.collection_profile,
        collection_expected_length: req.body?.collection_expected_length,
        collection_timeout_s: req.body?.collection_timeout_s,
        collection_max_retries: req.body?.collection_max_retries,
        collection_mask_for_gpt: req.body?.collection_mask_for_gpt,
        collection_speak_confirmation: req.body?.collection_speak_confirmation,
        payment_enabled: req.body?.payment_enabled,
        payment_connector: req.body?.payment_connector,
        payment_amount: req.body?.payment_amount,
        payment_currency: req.body?.payment_currency,
        payment_description: req.body?.payment_description,
        payment_start_message: req.body?.payment_start_message,
        payment_success_message: req.body?.payment_success_message,
        payment_failure_message: req.body?.payment_failure_message,
        payment_retry_message: req.body?.payment_retry_message,
        payment_policy: req.body?.payment_policy,
        speko_options: req.body?.speko_options,
        speko_agent_id: req.body?.speko_agent_id,
        speko_agent_version: req.body?.speko_agent_version,
        variables: req.body?.variables,
      };

      const host = resolveHost(req) || config.server?.hostname;
      const result = await placeOutboundCall(payload, host, req.requestId || null);
      const callId = typeof result?.callId === "string" ? result.callId.trim() : "";
      if (!callId || callId.length > 128 || /\s/.test(callId)) {
        return sendApiError(
          res,
          503,
          "outbound_call_outcome_unknown",
          "The provider result did not include a verifiable call identifier; reconcile this attempt before retrying",
          req.requestId || null,
          { uncertain: true },
        );
      }
      const functionSystem = result?.functionSystem && typeof result.functionSystem === "object"
        ? result.functionSystem
        : {};
      const generatedFunctions = Array.isArray(functionSystem.functions)
        ? functionSystem.functions
        : [];

      return res.json({
        success: true,
        call_sid: callId,
        to: payload.number,
        status: result?.callStatus || "unknown",
        deduped: result?.idempotentReplay === true,
        warnings: Array.isArray(result?.warnings) ? result.warnings : [],
        provider:
          result?.provider ||
          (typeof getCurrentProvider === "function"
            ? getCurrentProvider()
            : "twilio"),
        request_id: result?.requestId || req.requestId || null,
        business_context: functionSystem.context && typeof functionSystem.context === "object"
          ? functionSystem.context
          : null,
        generated_functions: generatedFunctions.length,
        function_types: generatedFunctions
          .map((entry) => String(entry?.function?.name || "").trim())
          .filter(Boolean),
        enhanced_webhooks: true,
      });
    } catch (error) {
      const message = String(error?.message || "");
      const paymentRequiresScript = error?.code === "payment_requires_script";
      const paymentPolicyRequiresScript =
        error?.code === "payment_policy_requires_script";
      const paymentPolicyInvalid = error?.code === "payment_policy_invalid";
      const paymentValidationError = error?.code === "payment_validation_error";
      const outboundPersistenceFailed =
        error?.code === "outbound_persistence_failed";
      const idempotencyConflict = error?.code === "idempotency_conflict";
      const idempotencyFailed = error?.code === "idempotency_failed";
      const idempotencyInProgress = [
        "idempotency_in_progress",
        "idempotency_key_in_progress",
      ].includes(error?.code);
      const outboundCallLimitExceeded = error?.code === "outbound_call_limit_exceeded";
      const outboundAdmissionUnavailable = error?.code === "outbound_call_admission_unavailable";
      const retryAfterSeconds = error?.retryAfterSeconds !== null &&
        error?.retryAfterSeconds !== undefined &&
        Number.isFinite(Number(error.retryAfterSeconds))
        ? Math.max(0, Number(error.retryAfterSeconds))
        : null;
      const spekoOutcomeUnknown =
        error?.code === "speko_outcome_unknown" ||
        (error?.uncertain === true && String(error?.code || "").startsWith("speko_"));
      const outboundOutcomeUnknown =
        error?.uncertain === true || error?.code === "outbound_call_outcome_unknown";
      const spekoIdempotencyRequired =
        error?.code === "speko_idempotency_key_required";
      const spekoErrorCode = String(error?.code || "").toLowerCase();
      const spekoPreflightError =
        /^speko_[a-z0-9_.-]{1,80}$/.test(spekoErrorCode) &&
        error?.uncertain !== true &&
        Number(error?.status) >= 400 &&
        Number(error?.status) < 500;
      const isValidation =
        paymentRequiresScript ||
        paymentPolicyRequiresScript ||
        paymentPolicyInvalid ||
        paymentValidationError ||
        message.includes("Missing required fields") ||
        message.includes("Invalid phone number format");
      const knownPreflightFailure =
        idempotencyFailed ||
        outboundCallLimitExceeded ||
        outboundAdmissionUnavailable ||
        spekoPreflightError ||
        spekoIdempotencyRequired ||
        isValidation;
      let status = 500;
      if (
        idempotencyConflict ||
        idempotencyFailed ||
        idempotencyInProgress ||
        spekoErrorCode === "speko_exclusive_mode_enabled"
      ) {
        status = 409;
      } else if (Number(error?.status) === 429) {
        status = 429;
      } else if (outboundAdmissionUnavailable) {
        status = 503;
      } else if (outboundPersistenceFailed || outboundOutcomeUnknown) {
        status = 503;
      } else if (
        spekoPreflightError &&
        Number(error?.status) >= 400 &&
        Number(error?.status) < 500
      ) {
        status = Number(error.status);
      } else if (
        spekoIdempotencyRequired ||
        paymentRequiresScript ||
        paymentPolicyRequiresScript ||
        isValidation
      ) {
        status = 400;
      }
      let code = "outbound_call_failed";
      if (paymentRequiresScript) {
        code = "payment_requires_script";
      } else if (paymentPolicyRequiresScript) {
        code = "payment_policy_requires_script";
      } else if (paymentPolicyInvalid) {
        code = "payment_policy_invalid";
      } else if (paymentValidationError) {
        code = "payment_validation_error";
      } else if (idempotencyConflict) {
        code = "idempotency_conflict";
      } else if (idempotencyFailed) {
        code = "idempotency_failed";
      } else if (idempotencyInProgress) {
        code = "idempotency_in_progress";
      } else if (outboundCallLimitExceeded) {
        code = "outbound_call_limit_exceeded";
      } else if (outboundAdmissionUnavailable) {
        code = "outbound_call_admission_unavailable";
      } else if (spekoOutcomeUnknown) {
        code = "speko_outcome_unknown";
      } else if (outboundOutcomeUnknown) {
        code = "outbound_call_outcome_unknown";
      } else if (spekoIdempotencyRequired) {
        code = "speko_idempotency_key_required";
      } else if (spekoPreflightError) {
        code = spekoErrorCode;
      } else if (outboundPersistenceFailed) {
        code = "outbound_persistence_failed";
      } else if (Number(error?.status) === 429 && /^[a-z0-9_.-]{1,80}$/i.test(String(error?.code || ""))) {
        code = String(error.code).toLowerCase();
      } else if (isValidation) {
        code = "validation_error";
      }
      console.error(
        "Error creating enhanced adaptive outbound call:",
        buildErrorDetails(error),
      );
      return sendApiError(
        res,
        status,
        code,
        paymentRequiresScript
          ? "Payment settings require a valid script_id."
          : paymentPolicyRequiresScript
            ? "Payment policy requires a valid script_id."
            : paymentPolicyInvalid || paymentValidationError
              ? message || "Invalid payment configuration."
          : outboundPersistenceFailed
            ? "Call provider accepted the request but persistence failed; retry with the same idempotency key."
            : idempotencyFailed
              ? "This request key has a recorded definite failure. No new call was submitted; review call history, then use a new key only for an explicit new attempt."
              : outboundOutcomeUnknown
              ? spekoOutcomeUnknown
                ? "Speko may have created the call. Retry the identical request with the same idempotency key; do not submit a new call."
                : "The provider may have created the call. Do not retry or submit through another provider until the outcome is reconciled."
              : spekoIdempotencyRequired
                ? "Speko calls require an idempotency_key or Idempotency-Key header."
                : spekoPreflightError
                  ? `Speko rejected the call setup (${spekoErrorCode}). No call was submitted.`
          : "Failed to create outbound call",
        req.requestId || null,
        {
          details: buildErrorDetails(error),
          ...(typeof error?.retryable === "boolean"
            ? { retryable: error.retryable }
            : {}),
          ...(outboundOutcomeUnknown || outboundPersistenceFailed
            ? { uncertain: true }
            : knownPreflightFailure
              ? { uncertain: false }
              : {}),
          ...(retryAfterSeconds !== null
            ? { retry_after_seconds: retryAfterSeconds }
            : {}),
        },
      );
    }
  };
}

function getRequesterChatId(req) {
  const raw =
    req.headers?.["x-telegram-chat-id"] ||
    req.query?.telegram_chat_id ||
    req.query?.chat_id ||
    "";
  return String(raw || "").trim();
}

function isOwnedByDifferentChat(call, requesterChatId) {
  if (!call?.user_chat_id || !requesterChatId) return false;
  return String(call.user_chat_id) !== String(requesterChatId);
}

function pickTranscriptAudioUrl(call, states = []) {
  const pickHttp = (value) => {
    const candidate = String(value || "").trim();
    if (!candidate) return null;
    if (!/^https?:\/\//i.test(candidate)) return null;
    return candidate;
  };

  const topLevelCandidates = [
    call?.transcript_audio_url,
    call?.transcriptAudioUrl,
    call?.recording_url,
    call?.recordingUrl,
    call?.audio_url,
    call?.audioUrl,
  ];
  for (const candidate of topLevelCandidates) {
    const url = pickHttp(candidate);
    if (url) return url;
  }

  for (const state of states) {
    const data =
      state?.data && typeof state.data === "object" && !Array.isArray(state.data)
        ? state.data
        : null;
    if (!data) continue;
    const stateCandidates = [
      data.transcript_audio_url,
      data.transcriptAudioUrl,
      data.recording_url,
      data.recordingUrl,
      data.audio_url,
      data.audioUrl,
      data.media_url,
      data.mediaUrl,
      data.url,
    ];
    for (const candidate of stateCandidates) {
      const url = pickHttp(candidate);
      if (url) return url;
    }
  }

  return null;
}

function normalizeTranscriptMessage(value) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim();
}

function buildTranscriptAudioNarration(transcripts = [], call = {}, options = {}) {
  const maxChars = Math.max(
    800,
    Math.min(Number(options.maxChars) || 2600, 10000),
  );
  const contactLabel = normalizeTranscriptMessage(
    call?.customer_name ||
      call?.victim_name ||
      call?.phone_number ||
      "the contact",
  );
  const lines = [`Call transcript for ${contactLabel}.`];
  let totalChars = lines[0].length;

  for (const entry of Array.isArray(transcripts) ? transcripts : []) {
    const message = normalizeTranscriptMessage(entry?.message);
    if (!message) continue;
    const speakerValue = String(entry?.speaker || "").toLowerCase();
    const speaker =
      speakerValue === "ai"
        ? "Agent"
        : speakerValue === "user"
          ? "Customer"
          : "Speaker";
    const line = `${speaker}: ${message}.`;
    if (totalChars + line.length + 1 > maxChars) {
      break;
    }
    lines.push(line);
    totalChars += line.length + 1;
  }

  if (lines.length === 1) {
    return "";
  }
  return lines.join(" ");
}

function maskNumericToken(value, keepTail = 2) {
  const digits = String(value || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.length <= keepTail) {
    return "*".repeat(digits.length);
  }
  return `${"*".repeat(Math.max(2, digits.length - keepTail))}${digits.slice(-keepTail)}`;
}

function maskSensitiveExternalText(text, digitService = null) {
  const raw = String(text || "");
  if (!raw) return raw;
  if (digitService && typeof digitService.maskOtpForExternal === "function") {
    return digitService.maskOtpForExternal(raw);
  }
  return raw
    .replace(/\b\d{4,}\b/g, (match) => maskNumericToken(match, 2) || "******")
    .replace(
      /\b(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)(?:[\s-]+(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)){3,}\b/gi,
      "******",
    );
}

function sanitizeCallQualityReport(report) {
  if (!report || typeof report !== "object" || Array.isArray(report)) return null;

  const normalizeCodeList = (value) =>
    Array.isArray(value)
     ? value
         .slice(0, 10)
         .map((entry) => String(entry || "").trim().toLowerCase())
         .filter((entry) => /^[a-z0-9_]{1,64}$/.test(entry))
     : [];
  const normalizeScore = (value) => {
    if (value === null || value === undefined || value === "") return null;
    const score = Number(value);
    return Number.isFinite(score) && score >= 0 && score <= 100
     ? Number(score.toFixed(2))
     : null;
  };
  const sourceMetrics =
    report.metrics && typeof report.metrics === "object" && !Array.isArray(report.metrics)
     ? report.metrics
     : {};
  const metrics = {};
  const numericMetrics = [
    "total_turns",
    "user_turns",
    "ai_turns",
    "avg_ai_words_per_turn",
    "unanswered_user_questions",
    "courtesy_signals",
    "duration_seconds",
    "threshold_score",
  ];
  for (const key of numericMetrics) {
    if (sourceMetrics[key] === null || sourceMetrics[key] === undefined || sourceMetrics[key] === "") {
      continue;
    }
    const value = Number(sourceMetrics[key]);
    if (Number.isFinite(value) && value >= 0 && value <= 14400) {
     metrics[key] = Number(value.toFixed(2));
    }
  }
  if (typeof sourceMetrics.closing_present === "boolean") {
    metrics.closing_present = sourceMetrics.closing_present;
  }
  const sourceAttribution = sourceMetrics.agent_attribution;
  if (sourceAttribution && typeof sourceAttribution === "object" && !Array.isArray(sourceAttribution)) {
    const attribution = {};
    for (const [outputKey, sourceKey] of [
      ["organization_id", "organization_id"],
      ["agent_id", "agent_id"],
      ["agent_revision_id", "agent_revision_id"],
    ]) {
      const value = String(sourceAttribution[sourceKey] || "").trim().slice(0, 128);
      attribution[outputKey] = value || null;
    }
    metrics.agent_attribution = attribution;
  }
  const sourceComponentScores = sourceMetrics.component_scores;
  if (
    sourceComponentScores &&
    typeof sourceComponentScores === "object" &&
    !Array.isArray(sourceComponentScores)
  ) {
    const componentScores = {};
    for (const key of ["compliance", "resolution", "empathy", "clarity"]) {
     const score = normalizeScore(sourceComponentScores[key]);
     if (score !== null) componentScores[key] = score;
    }
    if (Object.keys(componentScores).length > 0) {
     metrics.component_scores = componentScores;
    }
  }

  const status = String(report.status || "").trim().toLowerCase();
  const profile = String(report.profile || "").trim().toLowerCase();
  const modelVersion = String(report.model_version || "").trim();
  const evaluatedAt = String(report.evaluated_at || "").trim();
  return {
    status: ["scored", "insufficient_transcript"].includes(status)
     ? status
     : "unknown",
    score: normalizeScore(report.score),
    passed: report.passed === true,
    shadow_mode: report.shadow_mode === true,
    profile: /^[a-z0-9_-]{1,64}$/.test(profile) ? profile : null,
    model_version: /^[a-zA-Z0-9_.-]{1,80}$/.test(modelVersion)
     ? modelVersion
     : null,
    evaluated_at:
     evaluatedAt.length <= 40 && !/[\r\n]/.test(evaluatedAt)
       ? evaluatedAt || null
       : null,
    findings: normalizeCodeList(report.findings),
    recommendations: normalizeCodeList(report.recommendations),
    metrics,
  };
}

function buildTranscriptMatchSnippet(text, query, digitService = null) {
  const safeText = maskSensitiveExternalText(text, digitService)
    .replace(/\s+/g, " ")
    .trim();
  if (!safeText) return null;

  const needle = String(query || "").trim().toLowerCase();
  const matchAt = needle ? safeText.toLowerCase().indexOf(needle) : -1;
  const start = matchAt >= 0 ? Math.max(0, matchAt - 60) : 0;
  const end = Math.min(safeText.length, start + 200);
  return `${start > 0 ? "…" : ""}${safeText.slice(start, end)}${end < safeText.length ? "…" : ""}`;
}

const DIGIT_TOKEN_REF_REGEX = /(vault:\/\/digits\/[^\s/]+\/tok_[A-Za-z0-9_]+|tok_[A-Za-z0-9_]+)/g;

function resolveDigitReference(value, callSid, digitService = null) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const isToken = raw.startsWith("vault://digits/") || raw.startsWith("tok_");
  if (!isToken) return raw;
  if (digitService && typeof digitService.resolveSensitiveTokenRef === "function") {
    const result = digitService.resolveSensitiveTokenRef(callSid || null, raw);
    if (result?.ok && result.value) {
      return String(result.value);
    }
  }
  return raw;
}

function resolveTokenizedExternalText(text, callSid, digitService = null) {
  const raw = String(text || "");
  if (!raw) return raw;
  return raw.replace(DIGIT_TOKEN_REF_REGEX, (match) =>
    resolveDigitReference(match, callSid, digitService),
  );
}

function createGetCallDetailsHandler(ctx = {}) {
  const { isSafeId, normalizeCallRecordForApi, buildDigitSummary } = ctx;

  return async function handleGetCallDetails(req, res) {
    try {
      const db = typeof ctx.getDb === "function" ? ctx.getDb() : ctx.db;
      if (!db) {
        return res.status(500).json({ error: "Database unavailable" });
      }

      const { callSid } = req.params;
      if (!isSafeId(callSid, { max: 128 })) {
        return res.status(400).json({ error: "Invalid call identifier" });
      }

      const call = await db.getCall(callSid);
      if (!call) {
        return res.status(404).json({ error: "Call not found" });
      }
      const requesterChatId = getRequesterChatId(req);
      if (
        call?.user_chat_id &&
        (!requesterChatId || isOwnedByDifferentChat(call, requesterChatId))
      ) {
        return res.status(403).json({ error: "Not authorized for this call" });
      }
      let callState = null;
      try {
        callState = await db.getLatestCallState(callSid, "call_created");
      } catch (_) {
        callState = null;
      }
      let spekoReport = null;
      let spekoFeatures = null;
      const isSpekoCall = String(call?.provider || callState?.provider || "").toLowerCase() === "speko";
      if (isSpekoCall) {
        try {
          const [recordingState, analysisState] = await Promise.all([
            db.getLatestCallState(callSid, "speko_call_recording"),
            db.getLatestCallState(callSid, "speko_call_analysis"),
          ]);
          const allowedStatus = (value, allowed) => {
            const status = String(value || "").trim().toLowerCase();
            return allowed.includes(status) ? status : "unknown";
          };
          if (recordingState && String(recordingState.provider || "").toLowerCase() === "speko") {
            const duration = recordingState.duration_ms;
            const durationMs = duration !== null && duration !== undefined && duration !== "" &&
              Number.isFinite(Number(duration)) && Number(duration) >= 0 && Number(duration) <= 14400000
              ? Number(duration)
              : null;
            spekoFeatures = spekoFeatures || {};
            spekoFeatures.recording = {
              status: allowedStatus(recordingState.status, [
                "pending", "processing", "ready", "failed", "timed_out", "unsupported",
              ]),
              available: recordingState.recording_url_available === true,
              duration_ms: durationMs,
            };
          }
          if (analysisState && String(analysisState.provider || "").toLowerCase() === "speko") {
            const digitService = typeof ctx.getDigitService === "function"
              ? ctx.getDigitService()
              : ctx.digitService;
            spekoFeatures = spekoFeatures || {};
            spekoFeatures.analysis = {
              status: allowedStatus(analysisState.analysis_status, [
                "pending", "processing", "completed", "failed", "timed_out", "unsupported",
              ]),
              summary: maskSensitiveExternalText(String(analysisState.summary || "").slice(0, 4000), digitService)
                .slice(0, 300) || null,
              outcome: maskSensitiveExternalText(String(analysisState.outcome || "").slice(0, 500), digitService)
                .slice(0, 120) || null,
            };
          }
        } catch (error) {
          console.error("Speko feature state lookup failed:", {
            call_sid: callSid,
            code: error?.code || "speko_feature_state_lookup_failed",
          });
          spekoFeatures = null;
        }
      }
      try {
        const report = await db.getLatestCallState(callSid, "speko_call_report");
        if (report && String(report.provider || "").toLowerCase() === "speko") {
          const reportDuration = Number(report.duration_seconds);
          const digitService =
            typeof ctx.getDigitService === "function"
              ? ctx.getDigitService()
              : ctx.digitService;
          spekoReport = {
            outcome: maskSensitiveExternalText(String(report.outcome || "").slice(0, 500), digitService) || null,
            contact: maskSensitiveExternalText(String(report.contact || "").slice(0, 80), digitService) || null,
            summary: maskSensitiveExternalText(String(report.summary || "").slice(0, 4000), digitService),
            duration_seconds: Number.isFinite(reportDuration) && reportDuration >= 0 && reportDuration <= 14400
              ? reportDuration
              : null,
            recording_status: String(report.recording_status || "").slice(0, 40) || null,
            recording_available: report.recording_url_available === true,
          };
        }
      } catch (_) {
        spekoReport = null;
      }
      let qaReport = null;
      if (typeof db.getCallQualityReport === "function") {
        try {
          qaReport = sanitizeCallQualityReport(
            await db.getCallQualityReport(callSid),
          );
        } catch (error) {
          console.error("Call quality report lookup failed:", {
            call_sid: callSid,
            code: error?.code || "call_quality_report_lookup_failed",
          });
        }
      }
      const enrichedCall =
        callState?.customer_name || callState?.victim_name
          ? {
              ...call,
              customer_name:
                callState?.customer_name || callState?.victim_name,
            }
          : call;
      const normalizedCall = normalizeCallRecordForApi(enrichedCall);
      let keypadEventCount = Number.isSafeInteger(Number(call.digit_count)) &&
        call.digit_count !== null && call.digit_count !== undefined && call.digit_count !== ""
        ? Math.max(0, Number(call.digit_count))
        : null;
      if (!normalizedCall.digit_summary) {
        if (typeof db.getCallDigits === "function") {
          try {
            const digitEvents = await db.getCallDigits(callSid);
            const digitSummary = buildDigitSummary(digitEvents);
            normalizedCall.digit_summary = digitSummary.summary;
            normalizedCall.digit_count = digitSummary.count;
            keypadEventCount = digitSummary.count;
          } catch (error) {
            keypadEventCount = null;
            console.error("Speko keypad input lookup failed:", {
              call_sid: callSid,
              code: error?.code || "speko_keypad_input_lookup_failed",
            });
          }
        } else {
          keypadEventCount = null;
        }
      }

      const transcriptLimitRaw = Number(req.query?.transcript_limit);
      const transcriptLimit = Number.isFinite(transcriptLimitRaw)
        ? Math.max(1, Math.min(500, Math.floor(transcriptLimitRaw)))
        : 200;
      const transcriptOffsetRaw = Number(req.query?.transcript_offset);
      const transcriptOffset = Number.isFinite(transcriptOffsetRaw)
        ? Math.max(0, Math.min(1000000, Math.floor(transcriptOffsetRaw)))
        : 0;
      const transcriptsWithLookahead = await db.getCallTranscripts(callSid, {
        limit: transcriptLimit + 1,
        offset: transcriptOffset,
      });
      const transcriptPage = Array.isArray(transcriptsWithLookahead)
        ? transcriptsWithLookahead.slice(0, transcriptLimit)
        : [];
      const transcriptHasMore = Array.isArray(transcriptsWithLookahead) &&
        transcriptsWithLookahead.length > transcriptLimit;
      let totalTranscriptCount = null;
      if (typeof db.getCallTranscriptCount === "function") {
        try {
          totalTranscriptCount = await db.getCallTranscriptCount(callSid);
        } catch (_) {
          totalTranscriptCount = null;
        }
      }
      const digitService =
        typeof ctx.getDigitService === "function"
          ? ctx.getDigitService()
          : ctx.digitService;
      const exposeRawDigits = Boolean(requesterChatId);
      const responseTranscripts = transcriptPage.map(
        (entry) => ({
          ...entry,
          message: exposeRawDigits
            ? resolveTokenizedExternalText(entry?.message || "", callSid, digitService)
            : maskSensitiveExternalText(entry?.message || "", digitService),
        }),
      );
      if (isSpekoCall) {
        const transcriptEntries = responseTranscripts.filter(
          (entry) => String(entry?.message || "").trim().length > 0,
        ).length;
        const transcriptCountKnown = Number.isSafeInteger(totalTranscriptCount) || Array.isArray(transcriptsWithLookahead);
        spekoFeatures = spekoFeatures || {};
        spekoFeatures.transcription = {
          status: (Number(totalTranscriptCount) || transcriptEntries) > 0 ? "observed" : transcriptCountKnown ? "not_observed" : "unknown",
          transcript_entries: transcriptCountKnown
            ? Number.isSafeInteger(totalTranscriptCount)
              ? totalTranscriptCount
              : transcriptEntries
            : null,
        };
        spekoFeatures.amd = {
          status: "unknown",
          evidence: "provider_classification_not_verified",
        };
        spekoFeatures.ivr_dtmf = {
          status: "unknown",
          evidence: "provider_feature_acceptance_not_verified",
        };
        spekoFeatures.keypad_input = {
          status: keypadEventCount === null
            ? "unknown"
            : keypadEventCount > 0
              ? "observed"
              : "not_observed",
          observed_events: keypadEventCount,
        };
      }
      normalizedCall.call_summary = exposeRawDigits
        ? resolveTokenizedExternalText(
            normalizedCall.call_summary || "",
            callSid,
            digitService,
          )
        : maskSensitiveExternalText(normalizedCall.call_summary || "", digitService);
      if (normalizedCall.last_otp && exposeRawDigits) {
        normalizedCall.last_otp = resolveDigitReference(
          normalizedCall.last_otp,
          callSid,
          digitService,
        );
      } else if (normalizedCall.last_otp) {
        const otpMasked = String(normalizedCall.last_otp_masked || "").trim();
        normalizedCall.last_otp =
          otpMasked || maskNumericToken(normalizedCall.last_otp, 2) || "******";
      }

      let adaptationData = {};
      try {
        if (call.ai_analysis) {
          const analysis = JSON.parse(call.ai_analysis);
          adaptationData = analysis.adaptation || {};
        }
      } catch (e) {
        console.error("Error parsing adaptation data:", e);
      }

      const statusTimeline = typeof db.getCallStates === "function"
        ? await db.getCallStates(callSid, { limit: 100 }).catch(() => [])
        : [];
      const dedupedStatusTimeline = [];
      const timelineKeys = new Set();
      for (const entry of Array.isArray(statusTimeline) ? statusTimeline : []) {
        const state = String(entry?.state || entry?.status || "").trim().slice(0, 80);
        const timestamp = String(entry?.timestamp || entry?.created_at || "").trim().slice(0, 40);
        if (!state) continue;
        const key = `${state}\u0000${timestamp}`;
        if (timelineKeys.has(key)) continue;
        timelineKeys.add(key);
        dedupedStatusTimeline.push({
          state,
          status: String(entry?.data?.status || entry?.data?.call_status || entry?.status || "").trim().slice(0, 40) || null,
          timestamp: timestamp || null,
          provider: String(entry?.data?.provider || entry?.provider || "").trim().slice(0, 32) || null,
        });
      }
      const webhookNotifications = await new Promise((resolve, reject) => {
        db.db.all(
          `SELECT id, notification_type, status, attempts, created_at, updated_at
           FROM webhook_notifications WHERE call_sid = ? ORDER BY created_at DESC LIMIT 100`,
          [callSid],
          (err, rows) => {
            if (err) reject(err);
            else resolve(rows || []);
          },
        );
      });

      return res.json({
        call: normalizedCall,
        transcripts: responseTranscripts,
        transcript_count: Number.isSafeInteger(totalTranscriptCount)
          ? totalTranscriptCount
          : responseTranscripts.length,
        transcript_pagination: {
          limit: transcriptLimit,
          offset: transcriptOffset,
          has_more: transcriptHasMore || (
            Number.isSafeInteger(totalTranscriptCount) &&
            transcriptOffset + responseTranscripts.length < totalTranscriptCount
          ),
          next_offset: transcriptHasMore || (
            Number.isSafeInteger(totalTranscriptCount) &&
            transcriptOffset + responseTranscripts.length < totalTranscriptCount
          ) ? transcriptOffset + responseTranscripts.length : null,
        },
        status_timeline: dedupedStatusTimeline,
        speko_report: spekoReport,
        speko_features: spekoFeatures,
        qa: qaReport,
        adaptation_analytics: adaptationData,
        business_context: normalizedCall.business_context,
        webhook_notifications: webhookNotifications,
        enhanced_features: true,
      });
    } catch (error) {
      console.error("Error fetching enhanced adaptive call details:", error);
      return res.status(500).json({ error: "Failed to fetch call details" });
    }
  };
}

function createGetCallTimelineHandler(ctx = {}) {
  const { isSafeId, allowAdminRead = false } = ctx;
  return async function handleGetCallTimeline(req, res) {
    const callSid = String(req.params?.callSid || "").trim();
    if (!isSafeId(callSid, { max: 128 })) {
      return res.status(400).json({ success: false, error: "invalid_call_id" });
    }
    const db = typeof ctx.getDb === "function" ? ctx.getDb() : ctx.db;
    if (!db?.getCall || typeof db.getCallStates !== "function") {
      return res.status(503).json({ success: false, error: "call_timeline_unavailable" });
    }
    try {
      const call = await db.getCall(callSid);
      if (!call) return res.status(404).json({ success: false, error: "call_not_found" });
      const requesterChatId = getRequesterChatId(req);
      if (!allowAdminRead && call.user_chat_id && (!requesterChatId || isOwnedByDifferentChat(call, requesterChatId))) {
        return res.status(403).json({ success: false, error: "call_not_authorized" });
      }

      const limitValue = Number(req.query?.limit);
      const limit = Number.isFinite(limitValue) ? Math.max(1, Math.min(99, Math.floor(limitValue))) : 25;
      const offsetValue = Number(req.query?.offset);
      const offset = Number.isFinite(offsetValue)
        ? Math.max(0, Math.min(MAX_CALL_TIMELINE_OFFSET, Math.floor(offsetValue)))
        : 0;
      const rows = await db.getCallStates(callSid, { limit: limit + 1, offset });
      const page = Array.isArray(rows) ? rows.slice(0, limit) : [];
      const events = page.map((entry) => {
        const data = entry?.data && typeof entry.data === "object" && !Array.isArray(entry.data)
          ? entry.data
          : {};
        const state = String(entry?.state || "").trim().replace(/[^A-Za-z0-9_.:-]/g, "_").slice(0, 80);
        if (!state) return null;
        const transcriptSpeaker = state === "user_spoke"
          ? "user"
          : state === "ai_responded"
            ? "ai"
            : null;
        const rawSequence = Number(entry?.sequence_number);
        const sequenceNumber = Number.isSafeInteger(rawSequence) && rawSequence >= 0 ? rawSequence : null;
        const rawId = Number(entry?.id);
        const stableId = Number.isSafeInteger(rawId) && rawId > 0 ? rawId : sequenceNumber;
        const parsedTimestamp = Date.parse(String(entry?.timestamp || ""));
        const timestamp = Number.isFinite(parsedTimestamp) ? new Date(parsedTimestamp).toISOString() : null;
        return {
          event_id: stableId === null ? null : `${callSid}:${stableId}`,
          sequence_number: sequenceNumber,
          event_type: transcriptSpeaker ? "transcript" : state,
          ...(transcriptSpeaker ? { speaker: transcriptSpeaker } : {}),
          status: String(data.status || data.call_status || "").trim().replace(/[^A-Za-z0-9_.:-]/g, "").slice(0, 40) || null,
          provider: String(data.provider || "").trim().replace(/[^A-Za-z0-9_.:-]/g, "").slice(0, 32) || null,
          ...(state === "usage_updated" && Number.isSafeInteger(data.duration_seconds) && data.duration_seconds >= 0 && data.duration_seconds <= 86400
            ? { duration_seconds: data.duration_seconds }
            : {}),
          ...(state === "dtmf_received" && Number.isSafeInteger(data.digits_length) && data.digits_length >= 0 && data.digits_length <= 32
            ? { digit_count: data.digits_length }
            : {}),
          timestamp,
          correlation_id: String(data.correlation_id || data.request_id || "").replace(/[^A-Za-z0-9._:-]/g, "").slice(0, 80) || null,
        };
      }).filter(Boolean);
      const hasAdditionalRows = Array.isArray(rows) && rows.length > limit;
      const nextOffset = offset + page.length;
      const hasMore = hasAdditionalRows && nextOffset <= MAX_CALL_TIMELINE_OFFSET;
      return res.json({
        success: true,
        call_id: callSid,
        events,
        pagination: {
          limit,
          offset,
          has_more: hasMore,
          next_offset: hasMore ? nextOffset : null,
          truncated: hasAdditionalRows && !hasMore,
          order: "sequence_desc",
        },
      });
    } catch (error) {
      console.error("Call timeline lookup failed:", { code: error?.code || "call_timeline_lookup_failed" });
      return res.status(500).json({ success: false, error: "call_timeline_lookup_failed" });
    }
  };
}

function createGetSpekoRecordingHandler(ctx = {}) {
  const { isSafeId } = ctx;
  return async function handleGetSpekoRecording(req, res) {
    const callSid = String(req.params?.callSid || "").trim();
    if (!isSafeId(callSid, { max: 128 })) {
      return res.status(400).json({ error: "invalid_call_id" });
    }
    try {
      const db = typeof ctx.getDb === "function" ? ctx.getDb() : ctx.db;
      if (!db?.getCall || !db?.getLatestCallState) {
        return res.status(503).json({ error: "call_store_unavailable" });
      }
      const call = await db.getCall(callSid);
      if (!call) return res.status(404).json({ error: "call_not_found" });
      const requesterChatId = getRequesterChatId(req);
      if (
        call?.user_chat_id &&
        (!requesterChatId || isOwnedByDifferentChat(call, requesterChatId))
      ) {
        return res.status(403).json({ error: "not_authorized" });
      }
      const createdState = await db
        .getLatestCallState(callSid, "call_created")
        .catch(() => null);
      const provider =
        String(createdState?.provider || call?.provider || "").toLowerCase();
      const sessionId = String(
        createdState?.provider_metadata?.speko_session_id || "",
      ).trim();
      if (provider !== "speko" || !sessionId) {
        return res.status(404).json({ error: "recording_not_available" });
      }
      if (typeof ctx.getSpekoRecording !== "function") {
        return res.status(503).json({ error: "speko_recording_unavailable" });
      }
      const recording = await ctx.getSpekoRecording(sessionId);
      const url = String(recording?.url || "").trim();
      if (!url || !/^https:\/\//i.test(url)) {
        return res.status(404).json({ error: "recording_not_ready" });
      }
      res.set("Cache-Control", "no-store");
      return res.json({ recording_url: url, expires_in: "short-lived" });
    } catch (error) {
      console.error("Speko recording retrieval failed:", {
        code: error?.code || "speko_recording_failed",
      });
      return res.status(502).json({ error: "speko_recording_failed" });
    }
  };
}

function createGetOutboundIdempotencyHandler(ctx = {}) {
  return async function handleGetOutboundIdempotency(req, res) {
    const key = String(req.params?.idempotencyKey || "").trim();
    if (!/^[A-Za-z0-9._:-]{8,160}$/.test(key)) {
      return res.status(400).json({ error: "invalid_idempotency_key" });
    }
    const db = typeof ctx.getDb === "function" ? ctx.getDb() : ctx.db;
    if (!db?.getOutboundCallIdempotency) {
      return res.status(503).json({ error: "call_store_unavailable" });
    }
    try {
      const requesterChatId = getRequesterChatId(req);
      const storageKey = requesterChatId
        ? scopeOutboundCallIdempotencyKey(key, `operator:${requesterChatId}`)
        : key;
      let record = await db.getOutboundCallIdempotency(storageKey);
      // Read legacy unscoped attempts only when a persisted call proves that
      // the requested chat owns it. Pending legacy records remain undisclosed.
      if (!record && requesterChatId) {
        const legacy = await db.getOutboundCallIdempotency(key);
        const legacyCallSid = String(legacy?.call_sid || "").trim();
        const legacyCall = legacyCallSid && typeof db.getCall === "function"
          ? await db.getCall(legacyCallSid)
          : null;
        if (legacyCall && String(legacyCall.user_chat_id || "") === requesterChatId) {
          record = legacy;
        }
      }
      if (!record) return res.status(404).json({ error: "call_attempt_not_found" });
      const callSid = String(record.call_sid || "").trim();
      let callStatus = null;
      if (callSid && typeof db.getCall === "function") {
        const call = await db.getCall(callSid);
        callStatus = call?.status || call?.twilio_status || null;
      }
      return res.json({
        idempotency_key: key,
        provider: record.provider || null,
        attempt_status: record.status || "pending",
        call_sid: callSid || null,
        call_status: callStatus,
        updated_at: record.updated_at || null,
      });
    } catch (error) {
      console.error("Outbound call attempt lookup failed:", {
        code: error?.code || "call_attempt_lookup_failed",
      });
      return res.status(503).json({ error: "call_attempt_lookup_unavailable" });
    }
  };
}

function createReconcileSpekoCallHandler(ctx = {}) {
  return async function handleReconcileSpekoCall(req, res) {
    const db = typeof ctx.getDb === "function" ? ctx.getDb() : ctx.db;
    const callSid = String(req.params?.callSid || "").trim();
    if (!ctx.isSafeId?.(callSid, { max: 128 })) {
      return res.status(400).json({ error: "invalid_call_id" });
    }
    if (!db || typeof ctx.reconcileSpekoCall !== "function") {
      return res.status(503).json({ error: "speko_reconciliation_unavailable" });
    }
    try {
      const call = await db.getCall(callSid);
      if (!call) return res.status(404).json({ error: "call_not_found" });
      const requesterChatId = getRequesterChatId(req);
      if (call.user_chat_id && !requesterChatId) {
        return res.status(403).json({ error: "call_owner_required" });
      }
      if (isOwnedByDifferentChat(call, requesterChatId)) {
        return res.status(403).json({ error: "call_owner_mismatch" });
      }
      const result = await ctx.reconcileSpekoCall(callSid);
      return res.json({ success: true, ...result });
    } catch (error) {
      const status = [400, 404, 409, 429, 503].includes(Number(error?.status))
        ? Number(error.status)
        : 502;
      console.error("Speko call reconciliation failed:", {
        call_sid: callSid,
        code: error?.code || "speko_reconciliation_failed",
      });
      return res.status(status).json({
        error: error?.code || "speko_reconciliation_failed",
      });
    }
  };
}

function createGetTranscriptAudioHandler(ctx = {}) {
  const { isSafeId } = ctx;

  return async function handleGetTranscriptAudio(req, res) {
    try {
      const db = typeof ctx.getDb === "function" ? ctx.getDb() : ctx.db;
      if (!db) {
        return res.status(500).json({ error: "Database unavailable" });
      }

      const { callSid } = req.params;
      if (!isSafeId(callSid, { max: 128 })) {
        return res.status(400).json({ error: "Invalid call identifier" });
      }

      const call = await db.getCall(callSid);
      if (!call) {
        return res.status(404).json({
          success: false,
          error: "Call not found",
        });
      }

      const requesterChatId = getRequesterChatId(req);
      if (!requesterChatId && call?.user_chat_id) {
        return res.status(403).json({
          success: false,
          error: "Not authorized for this call",
        });
      }
      if (isOwnedByDifferentChat(call, requesterChatId)) {
        return res.status(403).json({
          success: false,
          error: "Not authorized for this call",
        });
      }

      const transcriptsRaw = await db.getCallTranscripts(callSid).catch(() => []);
      if (!Array.isArray(transcriptsRaw) || transcriptsRaw.length === 0) {
        return res.status(404).json({
          success: false,
          error: "Transcript not found",
        });
      }
      const digitService =
        typeof ctx.getDigitService === "function"
          ? ctx.getDigitService()
          : ctx.digitService;
      const exposeRawDigits = Boolean(requesterChatId);
      const transcripts = transcriptsRaw.map((entry) => ({
        ...entry,
        message: exposeRawDigits
          ? resolveTokenizedExternalText(entry?.message || "", callSid, digitService)
          : maskSensitiveExternalText(entry?.message || "", digitService),
      }));

      const callStates = await db.getCallStates(callSid, { limit: 40 }).catch(() => []);
      let audioUrl = pickTranscriptAudioUrl(call, callStates);
      if (!audioUrl && typeof ctx.getTranscriptAudioUrl === "function") {
        try {
          const narration = buildTranscriptAudioNarration(transcripts, call, {
            maxChars: ctx.transcriptAudioMaxChars,
          });
          if (narration) {
            audioUrl = await ctx.getTranscriptAudioUrl(narration, call, {
              timeoutMs: ctx.transcriptAudioTimeoutMs,
            });
            if (audioUrl) {
              await db
                .updateCallState(callSid, "transcript_audio_ready", {
                  audio_url: audioUrl,
                  source: "transcript_tts",
                  generated_at: new Date().toISOString(),
                })
                .catch(() => {});
            }
          }
        } catch (audioError) {
          console.error(
            `Transcript audio generation failed for ${callSid}:`,
            audioError?.message || audioError,
          );
        }
      }
      if (!audioUrl) {
        return res.status(202).json({
          success: false,
          status: "pending",
          message: "Transcript audio is not available yet.",
          retry_after_seconds: 30,
        });
      }

      return res.status(200).json({
        success: true,
        status: "ready",
        call_sid: callSid,
        audio_url: audioUrl,
        caption: "🎧 Transcript audio",
      });
    } catch (error) {
      console.error("Error fetching transcript audio:", error);
      return res.status(500).json({
        success: false,
        error: "Failed to fetch transcript audio",
      });
    }
  };
}

function createGetCallQaHandler(ctx = {}) {
  const { isSafeId } = ctx;

  return async function handleGetCallQa(req, res) {
    try {
      const db = typeof ctx.getDb === "function" ? ctx.getDb() : ctx.db;
      if (!db) {
        return res.status(500).json({ error: "Database unavailable" });
      }

      const { callSid } = req.params;
      if (!isSafeId(callSid, { max: 128 })) {
        return res.status(400).json({ error: "Invalid call identifier" });
      }

      const call = await db.getCall(callSid);
      if (!call) {
        return res.status(404).json({ error: "Call not found" });
      }

      const requesterChatId = getRequesterChatId(req);
      if (isOwnedByDifferentChat(call, requesterChatId)) {
        return res.status(403).json({ error: "Not authorized for this call" });
      }

      const report =
        typeof db.getCallQualityReport === "function"
          ? await db.getCallQualityReport(callSid).catch(() => null)
          : null;
      return res.json({
        success: true,
        call_sid: callSid,
        qa: report,
      });
    } catch (error) {
      console.error("Error fetching call QA report:", error);
      return res.status(500).json({ error: "Failed to fetch call QA report" });
    }
  };
}

function createEvaluateCallQaHandler(ctx = {}) {
  const { isSafeId } = ctx;

  return async function handleEvaluateCallQa(req, res) {
    try {
      const db = typeof ctx.getDb === "function" ? ctx.getDb() : ctx.db;
      if (!db) {
        return res.status(500).json({ error: "Database unavailable" });
      }

      const { callSid } = req.params;
      if (!isSafeId(callSid, { max: 128 })) {
        return res.status(400).json({ error: "Invalid call identifier" });
      }

      const call = await db.getCall(callSid);
      if (!call) {
        return res.status(404).json({ error: "Call not found" });
      }

      const requesterChatId = getRequesterChatId(req);
      if (isOwnedByDifferentChat(call, requesterChatId)) {
        return res.status(403).json({ error: "Not authorized for this call" });
      }

      const transcripts = await db.getCallTranscripts(callSid).catch(() => []);
      const force = String(req.query?.force || "1").toLowerCase() !== "0";
      const evaluation = await runPostCallQaEvaluation({
        callSid,
        call,
        transcripts,
        durationSeconds: Number(call.duration) || 0,
        config: ctx.config || {},
        db,
        logger: console,
        force,
      });
      if (typeof db.updateCallState === "function") {
        const stateName =
          evaluation.status === "scored" || evaluation.status === "insufficient_transcript"
            ? "post_call_qa_scored"
            : "post_call_qa_skipped";
        await db
          .updateCallState(callSid, stateName, {
            status: evaluation.status,
            reason: evaluation.evaluation_reason || evaluation.reason || null,
            score: Number.isFinite(Number(evaluation.score))
              ? Number(evaluation.score)
              : null,
            passed: evaluation.passed === true,
            shadow_mode: evaluation.shadow_mode === true,
            persisted: evaluation.persisted === true,
            version: evaluation.version || null,
            evaluated_at: new Date().toISOString(),
          })
          .catch(() => {});
      }

      return res.json({
        success: true,
        call_sid: callSid,
        qa: evaluation,
      });
    } catch (error) {
      console.error("Error evaluating call QA report:", error);
      return res.status(500).json({ error: "Failed to evaluate call QA report" });
    }
  };
}

function createGetQaSummaryHandler(ctx = {}) {
  return async function handleGetQaSummary(req, res) {
    try {
      const db = typeof ctx.getDb === "function" ? ctx.getDb() : ctx.db;
      if (!db) {
        return res.status(500).json({ error: "Database unavailable" });
      }
      if (typeof db.getCallQualitySummary !== "function") {
        return res.status(501).json({ error: "QA summary is not available" });
      }

      const hoursRaw = Number(req.query?.hours);
      const hours = Number.isFinite(hoursRaw)
        ? Math.max(1, Math.min(24 * 30, Math.floor(hoursRaw)))
        : 24 * 7;
      const topFindingsRaw = Number(req.query?.top_findings);
      const topFindingsLimit = Number.isFinite(topFindingsRaw)
        ? Math.max(3, Math.min(20, Math.floor(topFindingsRaw)))
        : 8;
      const lowScoreRaw = Number(req.query?.low_score_limit);
      const lowScoreLimit = Number.isFinite(lowScoreRaw)
        ? Math.max(3, Math.min(50, Math.floor(lowScoreRaw)))
        : 10;

      const summary = await db.getCallQualitySummary({
        hours,
        topFindingsLimit,
        lowScoreLimit,
      });
      const callQualityMetrics = typeof db.getCallQualityMetricsSummary === "function"
        ? await db.getCallQualityMetricsSummary(hours).catch(() => null)
        : null;
      const webhookAckMetrics = typeof db.getWebhookAckMetricsSummary === "function"
        ? await db.getWebhookAckMetricsSummary(hours).catch(() => null)
        : null;
      const qaConfig = ctx.config?.postCallQa || {};
      const normalizeThreshold = (value) => {
        const numeric = Number(value);
        if (!Number.isFinite(numeric)) return null;
        return Math.max(0, Math.min(100, Number(numeric.toFixed(2))));
      };
      const profileThresholdsRaw =
        qaConfig.profileThresholds && typeof qaConfig.profileThresholds === "object"
          ? qaConfig.profileThresholds
          : {};
      const profileThresholds = {};
      for (const [rawProfile, rawThreshold] of Object.entries(profileThresholdsRaw)) {
        const profile = String(rawProfile || "")
          .trim()
          .toLowerCase()
          .replace(/[^\w-]+/g, "_");
        const threshold = normalizeThreshold(rawThreshold);
        if (!profile || threshold === null) continue;
        profileThresholds[profile] = threshold;
      }
      const defaultThreshold = normalizeThreshold(qaConfig.minScore);
      if (defaultThreshold !== null && !Object.prototype.hasOwnProperty.call(profileThresholds, "default")) {
        profileThresholds.default = defaultThreshold;
      }
      const enrichedSummary = {
        ...(summary && typeof summary === "object" ? summary : {}),
        ...((callQualityMetrics || webhookAckMetrics) ? {
          call_quality_slos: {
            ...(callQualityMetrics || {}),
            ...(webhookAckMetrics ? { webhook_acknowledgement: webhookAckMetrics } : {}),
          },
        } : {}),
        profile_thresholds: profileThresholds,
        updated_at: new Date().toISOString(),
      };
      return res.json({
        success: true,
        summary: enrichedSummary,
      });
    } catch (error) {
      console.error("Error fetching QA summary:", error);
      return res.status(500).json({ error: "Failed to fetch QA summary" });
    }
  };
}

function createListCallsHandler(ctx = {}) {
  const { parsePagination, normalizeCallRecordForApi } = ctx;

  return async function handleListCalls(req, res) {
    try {
      const db = typeof ctx.getDb === "function" ? ctx.getDb() : ctx.db;
      if (!db) {
        return res.status(500).json({
          success: false,
          error: "Database unavailable",
        });
      }

      const { limit, offset } = parsePagination(req.query, {
        defaultLimit: 10,
        maxLimit: 50,
      });

      console.log(`Fetching calls list: limit=${limit}, offset=${offset}`);

      const calls = await db.getRecentCalls(limit, offset);
      const totalCount = await db.getCallsCount();

      const formattedCalls = calls.map((call) => {
        const normalized = normalizeCallRecordForApi(call);
        return {
          ...normalized,
          transcript_count: call.transcript_count || 0,
          created_date: new Date(call.created_at).toLocaleDateString(),
          duration_formatted: call.duration
            ? `${Math.floor(call.duration / 60)}:${String(call.duration % 60).padStart(2, "0")}`
            : "N/A",
        };
      });

      return res.json({
        success: true,
        calls: formattedCalls,
        pagination: {
          total: totalCount,
          limit: limit,
          offset: offset,
          has_more: offset + limit < totalCount,
        },
        enhanced_features: true,
      });
    } catch (error) {
      console.error("Error fetching calls list:", error);
      return res.status(500).json({
        success: false,
        error: "Failed to fetch calls list",
        details: error.message,
      });
    }
  };
}

function getStatusIcon(status) {
  const icons = {
    completed: "✅",
    "no-answer": "📶",
    busy: "📞",
    failed: "❌",
    canceled: "🎫",
    "in-progress": "🔄",
    ringing: "📲",
  };
  return icons[status] || "❓";
}

function createListCallsFilteredHandler(ctx = {}) {
  const {
    parsePagination,
    normalizeCallStatus,
    normalizeDateFilter,
    normalizeCallRecordForApi,
  } = ctx;

  return async function handleListCallsFiltered(req, res) {
    try {
      const db = typeof ctx.getDb === "function" ? ctx.getDb() : ctx.db;
      if (!db) {
        return res.status(500).json({
          success: false,
          error: "Database unavailable",
        });
      }

      const { limit, offset } = parsePagination(req.query, {
        defaultLimit: 10,
        maxLimit: 50,
      });
      const status = req.query.status
        ? normalizeCallStatus(req.query.status)
        : null;
      const phone = req.query.phone;
      const dateFrom = normalizeDateFilter(req.query.date_from);
      const dateTo = normalizeDateFilter(req.query.date_to, true);

      let whereClause = "";
      let queryParams = [];
      const conditions = [];

      if (status) {
        conditions.push("c.status = ?");
        queryParams.push(status);
      }

      if (phone) {
        conditions.push("c.phone_number LIKE ?");
        queryParams.push(`%${phone}%`);
      }

      if (dateFrom) {
        conditions.push("c.created_at >= ?");
        queryParams.push(dateFrom);
      }

      if (dateTo) {
        conditions.push("c.created_at <= ?");
        queryParams.push(dateTo);
      }

      if (conditions.length > 0) {
        whereClause = "WHERE " + conditions.join(" AND ");
      }

      const query = `
        SELECT 
          c.*,
          COUNT(t.id) as transcript_count,
          GROUP_CONCAT(DISTINCT t.speaker) as speakers,
          MIN(t.timestamp) as conversation_start,
          MAX(t.timestamp) as conversation_end
        FROM calls c
        LEFT JOIN transcripts t ON c.call_sid = t.call_sid
        ${whereClause}
        GROUP BY c.call_sid
        ORDER BY c.created_at DESC
        LIMIT ? OFFSET ?
      `;

      queryParams.push(limit, offset);

      const calls = await new Promise((resolve, reject) => {
        db.db.all(query, queryParams, (err, rows) => {
          if (err) {
            console.error("Database error in enhanced calls query:", err);
            reject(err);
          } else {
            resolve(rows || []);
          }
        });
      });
      const callsWithDispositions =
        typeof db.attachLatestCallDispositions === "function"
          ? await db.attachLatestCallDispositions(calls)
          : calls;

      const countQuery = `SELECT COUNT(*) as count FROM calls c ${whereClause}`;
      const totalCount = await new Promise((resolve) => {
        db.db.get(countQuery, queryParams.slice(0, -2), (err, row) => {
          if (err) {
            console.error("Database error counting filtered calls:", err);
            resolve(0);
          } else {
            resolve(row?.count || 0);
          }
        });
      });

      const enhancedCalls = callsWithDispositions.map((call) => {
        const normalized = normalizeCallRecordForApi(call);
        const hasConversation =
          call.speakers &&
          call.speakers.includes("user") &&
          call.speakers.includes("ai");
        const conversationDuration =
          call.conversation_start && call.conversation_end
            ? Math.round(
                (new Date(call.conversation_end) -
                  new Date(call.conversation_start)) /
                  1000,
              )
            : 0;

        return {
          ...normalized,
          transcript_count: call.transcript_count || 0,
          has_conversation: hasConversation,
          conversation_duration: conversationDuration,
          generated_functions_count: Array.isArray(normalized.generated_functions)
            ? normalized.generated_functions.length
            : 0,
          created_date: new Date(call.created_at).toLocaleDateString(),
          created_time: new Date(call.created_at).toLocaleTimeString(),
          duration_formatted: call.duration
            ? `${Math.floor(call.duration / 60)}:${String(call.duration % 60).padStart(2, "0")}`
            : "N/A",
          status_icon: getStatusIcon(call.status),
          enhanced: true,
        };
      });

      return res.json({
        success: true,
        calls: enhancedCalls,
        filters: {
          status,
          phone,
          date_from: dateFrom,
          date_to: dateTo,
        },
        pagination: {
          total: totalCount,
          limit: limit,
          offset: offset,
          has_more: offset + limit < totalCount,
          current_page: Math.floor(offset / limit) + 1,
          total_pages: Math.ceil(totalCount / limit),
        },
        enhanced_features: true,
      });
    } catch (error) {
      console.error("Error in enhanced calls list:", error);
      return res.status(500).json({
        success: false,
        error: "Failed to fetch enhanced calls list",
        details: error.message,
      });
    }
  };
}

function createSearchCallsHandler(ctx = {}) {
  const { parseBoundedInteger, normalizeCallRecordForApi } = ctx;

  return async function handleSearchCalls(req, res) {
    try {
      const db = typeof ctx.getDb === "function" ? ctx.getDb() : ctx.db;
      if (!db) {
        return res.status(500).json({
          success: false,
          error: "Database unavailable",
        });
      }

      const query = String(req.query.q || "").trim();
      const limit = parseBoundedInteger(req.query.limit, {
        defaultValue: 20,
        min: 1,
        max: 50,
      });

      if (!query || query.length < 2) {
        return res.status(400).json({
          success: false,
          error: "Search query must be at least 2 characters",
        });
      }
      if (query.length > 120) {
        return res.status(400).json({
          success: false,
          error: "Search query must be 120 characters or less",
        });
      }

      const searchValue = query.replace(/[!%_]/g, (character) => `!${character}`);
      const searchTerm = `%${searchValue}%`;
      const searchResults = await new Promise((resolve, reject) => {
        const searchQuery = `
          SELECT DISTINCT
            c.*,
            (SELECT COUNT(*) FROM transcripts transcript_count
             WHERE transcript_count.call_sid = c.call_sid) as transcript_count,
            (SELECT matched.message FROM transcripts matched
             WHERE matched.call_sid = c.call_sid
               AND matched.message LIKE ? ESCAPE '!'
             ORDER BY matched.timestamp DESC, matched.id DESC
             LIMIT 1) as matching_transcript
          FROM calls c
          WHERE 
            c.phone_number LIKE ? ESCAPE '!' OR
            c.call_summary LIKE ? ESCAPE '!' OR
            c.prompt LIKE ? ESCAPE '!' OR
            c.first_message LIKE ? ESCAPE '!' OR
            EXISTS (
              SELECT 1 FROM transcripts transcript_match
              WHERE transcript_match.call_sid = c.call_sid
                AND transcript_match.message LIKE ? ESCAPE '!'
            )
          ORDER BY c.created_at DESC
          LIMIT ?
        `;

        const params = [
          searchTerm,
          searchTerm,
          searchTerm,
          searchTerm,
          searchTerm,
          searchTerm,
          limit,
        ];

        db.db.all(searchQuery, params, (err, rows) => {
          if (err) {
            console.error("Search query error:", err);
            reject(err);
          } else {
            resolve(rows || []);
          }
        });
      });
      const searchResultsWithDispositions =
        typeof db.attachLatestCallDispositions === "function"
          ? await db.attachLatestCallDispositions(searchResults)
          : searchResults;

      const digitService =
        typeof ctx.getDigitService === "function"
          ? ctx.getDigitService()
          : ctx.digitService;
      const formattedResults = searchResultsWithDispositions.map((call) => {
        const normalized = normalizeCallRecordForApi(call);
        delete normalized.matching_transcript;
        return {
          ...normalized,
          transcript_count: call.transcript_count || 0,
          matching_text: buildTranscriptMatchSnippet(
            call.matching_transcript,
            query,
            digitService,
          ),
          created_date: new Date(call.created_at).toLocaleDateString(),
          duration_formatted: call.duration
            ? `${Math.floor(call.duration / 60)}:${String(call.duration % 60).padStart(2, "0")}`
            : "N/A",
        };
      });

      return res.json({
        success: true,
        query: query,
        results: formattedResults,
        result_count: formattedResults.length,
        enhanced_search: true,
      });
    } catch (error) {
      console.error("Error in call search:", error);
      return res.status(500).json({
        success: false,
        error: "Search failed",
        details: error.message,
      });
    }
  };
}

const CALLBACK_TASK_STATUSES = new Set([
  "pending",
  "running",
  "completed",
  "failed",
]);
const CALLBACK_TASK_MUTATION_STATUSES = new Set([
  "pending",
  "completed",
  "failed",
]);
const REVIEW_CASE_STATUSES = new Set([
  "open",
  "in_progress",
  "resolved",
  "closed",
]);

function sendRouteError(ctx, req, res, status, code, message, extra = null) {
  if (typeof ctx.sendApiError === "function") {
    return ctx.sendApiError(
      res,
      status,
      code,
      message,
      req.requestId || null,
      extra || undefined,
    );
  }
  return res.status(status).json({
    success: false,
    code,
    error: message,
    ...(extra && typeof extra === "object" ? extra : {}),
  });
}

function parseJsonObject(value) {
  if (!value) return null;
  if (typeof value === "object" && !Array.isArray(value)) return value;
  if (typeof value !== "string") return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed
      : null;
  } catch {
    return null;
  }
}

function normalizeCallbackTask(job = {}) {
  const payload = parseJsonObject(job.payload) || {};
  return {
    id: job.id,
    type: job.job_type,
    status: job.status,
    run_at: job.run_at,
    attempts: Number(job.attempts) || 0,
    last_error: job.last_error || null,
    source_call_sid:
      payload.source_call_sid || payload.call_sid || payload.callSid || null,
    phone_number: payload.number || payload.phone_number || null,
    user_chat_id: payload.user_chat_id || null,
    created_at: job.created_at || null,
    updated_at: job.updated_at || null,
    completed_at: job.completed_at || null,
    payload,
  };
}

function normalizeReviewCase(reviewCase = {}) {
  return {
    id: reviewCase.id,
    call_sid: reviewCase.call_sid || null,
    phone_number: reviewCase.phone_number || null,
    requested_action: reviewCase.requested_action || null,
    reason: reviewCase.reason || null,
    notes: reviewCase.notes || null,
    source: reviewCase.source || null,
    status: reviewCase.status,
    created_by: reviewCase.created_by || null,
    metadata: parseJsonObject(reviewCase.metadata),
    created_at: reviewCase.created_at || null,
    updated_at: reviewCase.updated_at || null,
    resolved_at: reviewCase.resolved_at || null,
  };
}

function normalizePhoneNumber(value) {
  const normalized = String(value || "").trim();
  return normalized || "";
}

function resolveScheduledRunAt(rawRunAt, rawDelayMinutes, defaultDelayMinutes = 15) {
  const delayMinutesValue = Number(rawDelayMinutes);
  if (Number.isFinite(delayMinutesValue) && delayMinutesValue >= 0) {
    return new Date(Date.now() + delayMinutesValue * 60 * 1000).toISOString();
  }
  const runAt = String(rawRunAt || "").trim();
  if (runAt) {
    const parsed = new Date(runAt);
    if (Number.isNaN(parsed.getTime())) {
      return null;
    }
    return parsed.toISOString();
  }
  return new Date(
    Date.now() + Math.max(0, Number(defaultDelayMinutes) || 15) * 60 * 1000,
  ).toISOString();
}

function createListCallbackTasksHandler(ctx = {}) {
  const { parseBoundedInteger } = ctx;

  return async function handleListCallbackTasks(req, res) {
    try {
      const db = typeof ctx.getDb === "function" ? ctx.getDb() : ctx.db;
      if (!db?.listCallJobs) {
        return sendRouteError(
          ctx,
          req,
          res,
          500,
          "database_unavailable",
          "Database unavailable",
        );
      }
      const status = String(req.query?.status || "")
        .trim()
        .toLowerCase();
      if (status && !CALLBACK_TASK_STATUSES.has(status)) {
        return sendRouteError(
          ctx,
          req,
          res,
          400,
          "validation_error",
          "Invalid callback task status",
        );
      }
      const limit = parseBoundedInteger(req.query?.limit, {
        defaultValue: 20,
        min: 1,
        max: 100,
      });
      const jobs = await db.listCallJobs({
        job_type: "callback_call",
        status: status || null,
        limit,
      });
      return res.json({
        success: true,
        callback_tasks: jobs.map(normalizeCallbackTask),
      });
    } catch (error) {
      console.error("Error listing callback tasks:", error);
      return sendRouteError(
        ctx,
        req,
        res,
        500,
        "callback_tasks_list_failed",
        "Failed to list callback tasks",
      );
    }
  };
}

function createCreateCallbackTaskHandler(ctx = {}) {
  const { isSafeId, buildCallbackPayload, scheduleCallJob, config } = ctx;

  return async function handleCreateCallbackTask(req, res) {
    try {
      const db = typeof ctx.getDb === "function" ? ctx.getDb() : ctx.db;
      if (!db?.getCall || !scheduleCallJob) {
        return sendRouteError(
          ctx,
          req,
          res,
          500,
          "callback_tasks_unavailable",
          "Callback task scheduling unavailable",
        );
      }

      const callSid = String(req.body?.call_sid || "").trim();
      if (!callSid) {
        return sendRouteError(
          ctx,
          req,
          res,
          400,
          "validation_error",
          "call_sid is required",
        );
      }
      if (typeof isSafeId === "function" && !isSafeId(callSid)) {
        return sendRouteError(
          ctx,
          req,
          res,
          400,
          "validation_error",
          "Invalid call_sid",
        );
      }

      const call = await db.getCall(callSid);
      if (!call) {
        return sendRouteError(
          ctx,
          req,
          res,
          404,
          "call_not_found",
          "Call not found",
        );
      }
      const callState = await db
        .getLatestCallState?.(callSid, "call_created")
        .catch(() => null);
      const payloadBuilder =
        typeof buildCallbackPayload === "function"
          ? buildCallbackPayload(call, callState)
          : {
              number: call.phone_number,
              prompt: call.prompt || null,
              first_message: call.first_message || null,
              user_chat_id: call.user_chat_id || null,
            };
      const payload = {
        ...payloadBuilder,
        source_call_sid: callSid,
      };
      if (!payload.number || !/^\+[1-9]\d{1,14}$/.test(String(payload.number))) {
        return sendRouteError(
          ctx,
          req,
          res,
          400,
          "invalid_phone_number",
          "Call does not have a valid E.164 phone number",
        );
      }

      const defaultDelayMinutes = Number(config?.inbound?.callbackDelayMinutes) || 15;
      const runAt = resolveScheduledRunAt(
        req.body?.run_at,
        req.body?.delay_minutes,
        defaultDelayMinutes,
      );
      if (!runAt) {
        return sendRouteError(
          ctx,
          req,
          res,
          400,
          "validation_error",
          "run_at must be a valid timestamp",
        );
      }

      const taskId = await scheduleCallJob("callback_call", payload, runAt);
      await db
        .updateCallState?.(callSid, "callback_scheduled", {
          run_at: runAt,
          source: "api",
          callback_task_id: taskId,
        })
        .catch(() => null);
      const job = await db.getCallJob?.(taskId);
      return res.status(201).json({
        success: true,
        callback_task: normalizeCallbackTask(
          job || {
            id: taskId,
            job_type: "callback_call",
            status: "pending",
            run_at: runAt,
            payload: JSON.stringify(payload),
          },
        ),
      });
    } catch (error) {
      console.error("Error creating callback task:", error);
      return sendRouteError(
        ctx,
        req,
        res,
        500,
        "callback_task_create_failed",
        "Failed to create callback task",
      );
    }
  };
}

function createUpdateCallbackTaskStatusHandler(ctx = {}) {
  const { parseBoundedInteger } = ctx;

  return async function handleUpdateCallbackTaskStatus(req, res) {
    try {
      const db = typeof ctx.getDb === "function" ? ctx.getDb() : ctx.db;
      if (!db?.getCallJob) {
        return sendRouteError(
          ctx,
          req,
          res,
          500,
          "callback_tasks_unavailable",
          "Callback task status updates unavailable",
        );
      }
      const taskId = parseBoundedInteger(req.params?.taskId, {
        defaultValue: NaN,
        min: 1,
        max: Number.MAX_SAFE_INTEGER,
      });
      if (!Number.isFinite(taskId)) {
        return sendRouteError(
          ctx,
          req,
          res,
          400,
          "validation_error",
          "Invalid callback task id",
        );
      }
      const job = await db.getCallJob(taskId);
      if (!job || job.job_type !== "callback_call") {
        return sendRouteError(
          ctx,
          req,
          res,
          404,
          "callback_task_not_found",
          "Callback task not found",
        );
      }
      const dlqEntry = await db.getCallJobDlqEntryByJobId?.(taskId);
      if (dlqEntry) {
        return sendRouteError(
          ctx,
          req,
          res,
          409,
          "callback_task_requires_review",
          "Callback task is in the dead-letter queue and must be reviewed before further action",
        );
      }
      const status = String(req.body?.status || "")
        .trim()
        .toLowerCase();
      if (!CALLBACK_TASK_MUTATION_STATUSES.has(status)) {
        return sendRouteError(
          ctx,
          req,
          res,
          400,
          "validation_error",
          "status must be pending, completed, or failed",
        );
      }
      let runAt = null;
      if (status === "pending") {
        const runAtInputProvided =
          req.body?.run_at !== undefined || req.body?.delay_minutes !== undefined;
        if (!runAtInputProvided) {
          return sendRouteError(
            ctx,
            req,
            res,
            400,
            "validation_error",
            "run_at or delay_minutes is required when setting status to pending",
          );
        }
        runAt = resolveScheduledRunAt(
          req.body?.run_at,
          req.body?.delay_minutes,
          0,
        );
        if (!runAt) {
          return sendRouteError(
            ctx,
            req,
            res,
            400,
            "validation_error",
            "run_at must be a valid timestamp",
          );
        }
      }
      const updatedCount = await db.updatePendingCallbackJob?.(
        taskId,
        status,
        status === "pending" ? runAt : null,
        req.body?.error || null,
      );
      if (!updatedCount) {
        return sendRouteError(
          ctx,
          req,
          res,
          409,
          "callback_task_state_changed",
          "Callback task is no longer pending and cannot be changed",
        );
      }
      const updated = await db.getCallJob(taskId);
      return res.json({
        success: true,
        callback_task: normalizeCallbackTask(updated),
      });
    } catch (error) {
      console.error("Error updating callback task status:", error);
      return sendRouteError(
        ctx,
        req,
        res,
        500,
        "callback_task_update_failed",
        "Failed to update callback task status",
      );
    }
  };
}

function createListReviewCasesHandler(ctx = {}) {
  const { parseBoundedInteger } = ctx;

  return async function handleListReviewCases(req, res) {
    try {
      const db = typeof ctx.getDb === "function" ? ctx.getDb() : ctx.db;
      if (!db?.listReviewCases) {
        return sendRouteError(
          ctx,
          req,
          res,
          500,
          "review_cases_unavailable",
          "Review case listing unavailable",
        );
      }
      const status = String(req.query?.status || "")
        .trim()
        .toLowerCase();
      if (status && !REVIEW_CASE_STATUSES.has(status)) {
        return sendRouteError(
          ctx,
          req,
          res,
          400,
          "validation_error",
          "Invalid review case status",
        );
      }
      const limit = parseBoundedInteger(req.query?.limit, {
        defaultValue: 20,
        min: 1,
        max: 100,
      });
      const reviewCases = await db.listReviewCases({
        status: status || null,
        limit,
      });
      return res.json({
        success: true,
        review_cases: reviewCases.map(normalizeReviewCase),
      });
    } catch (error) {
      console.error("Error listing review cases:", error);
      return sendRouteError(
        ctx,
        req,
        res,
        500,
        "review_cases_list_failed",
        "Failed to list review cases",
      );
    }
  };
}

function createCreateReviewCaseHandler(ctx = {}) {
  const { isSafeId } = ctx;

  return async function handleCreateReviewCase(req, res) {
    try {
      const db = typeof ctx.getDb === "function" ? ctx.getDb() : ctx.db;
      if (!db?.createReviewCase) {
        return sendRouteError(
          ctx,
          req,
          res,
          500,
          "review_cases_unavailable",
          "Review case creation unavailable",
        );
      }
      const callSid = String(req.body?.call_sid || "").trim();
      const requestedAction =
        String(req.body?.requested_action || "review_case").trim() ||
        "review_case";
      let phoneNumber = normalizePhoneNumber(req.body?.phone_number);
      if (!callSid && !phoneNumber) {
        return sendRouteError(
          ctx,
          req,
          res,
          400,
          "validation_error",
          "call_sid or phone_number is required",
        );
      }
      if (callSid && typeof isSafeId === "function" && !isSafeId(callSid)) {
        return sendRouteError(
          ctx,
          req,
          res,
          400,
          "validation_error",
          "Invalid call_sid",
        );
      }
      let call = null;
      if (callSid) {
        call = await db.getCall?.(callSid);
        if (!call) {
          return sendRouteError(
            ctx,
            req,
            res,
            404,
            "call_not_found",
            "Call not found",
          );
        }
        if (!phoneNumber) {
          phoneNumber = normalizePhoneNumber(call.phone_number);
        }
      }
      if (phoneNumber && !/^\+[1-9]\d{1,14}$/.test(phoneNumber)) {
        return sendRouteError(
          ctx,
          req,
          res,
          400,
          "invalid_phone_number",
          "phone_number must use E.164 format",
        );
      }
      const createdBy = String(req.headers?.["x-telegram-chat-id"] || "")
        .trim()
        || null;
      const reviewCaseId = await db.createReviewCase({
        call_sid: callSid || null,
        phone_number: phoneNumber || null,
        requested_action: requestedAction,
        reason: req.body?.reason || null,
        notes: req.body?.notes || null,
        source: req.body?.source || "api",
        created_by: createdBy,
        metadata:
          req.body?.metadata && typeof req.body.metadata === "object"
            ? req.body.metadata
            : null,
      });
      if (callSid) {
        await db
          .updateCallState?.(callSid, "review_case_requested", {
            at: new Date().toISOString(),
            source: "api",
            requested_action: requestedAction,
            review_case_id: reviewCaseId,
          })
          .catch(() => null);
      }
      const reviewCase = await db.getReviewCase?.(reviewCaseId);
      return res.status(201).json({
        success: true,
        review_case: normalizeReviewCase(
          reviewCase || {
            id: reviewCaseId,
            call_sid: callSid || null,
            phone_number: phoneNumber || null,
            requested_action: requestedAction,
            reason: req.body?.reason || null,
            notes: req.body?.notes || null,
            source: req.body?.source || "api",
            status: "open",
            created_by: createdBy,
            metadata:
              req.body?.metadata && typeof req.body.metadata === "object"
                ? JSON.stringify(req.body.metadata)
                : null,
          },
        ),
      });
    } catch (error) {
      console.error("Error creating review case:", error);
      return sendRouteError(
        ctx,
        req,
        res,
        500,
        "review_case_create_failed",
        "Failed to create review case",
      );
    }
  };
}

function createUpdateReviewCaseStatusHandler(ctx = {}) {
  const { parseBoundedInteger } = ctx;

  return async function handleUpdateReviewCaseStatus(req, res) {
    try {
      const db = typeof ctx.getDb === "function" ? ctx.getDb() : ctx.db;
      if (!db?.getReviewCase || !db?.updateReviewCaseStatus) {
        return sendRouteError(
          ctx,
          req,
          res,
          500,
          "review_cases_unavailable",
          "Review case status updates unavailable",
        );
      }
      const reviewCaseId = parseBoundedInteger(req.params?.caseId, {
        defaultValue: NaN,
        min: 1,
        max: Number.MAX_SAFE_INTEGER,
      });
      if (!Number.isFinite(reviewCaseId)) {
        return sendRouteError(
          ctx,
          req,
          res,
          400,
          "validation_error",
          "Invalid review case id",
        );
      }
      const reviewCase = await db.getReviewCase(reviewCaseId);
      if (!reviewCase) {
        return sendRouteError(
          ctx,
          req,
          res,
          404,
          "review_case_not_found",
          "Review case not found",
        );
      }
      const status = String(req.body?.status || "")
        .trim()
        .toLowerCase();
      if (!REVIEW_CASE_STATUSES.has(status)) {
        return sendRouteError(
          ctx,
          req,
          res,
          400,
          "validation_error",
          "status must be open, in_progress, resolved, or closed",
        );
      }
      await db.updateReviewCaseStatus(reviewCaseId, status, {
        notes: req.body?.notes || null,
        metadata:
          req.body?.metadata && typeof req.body.metadata === "object"
            ? req.body.metadata
            : undefined,
      });
      const updated = await db.getReviewCase(reviewCaseId);
      return res.json({
        success: true,
        review_case: normalizeReviewCase(updated),
      });
    } catch (error) {
      console.error("Error updating review case status:", error);
      return sendRouteError(
        ctx,
        req,
        res,
        500,
        "review_case_update_failed",
        "Failed to update review case status",
      );
    }
  };
}

function registerCallRoutes(app, ctx = {}) {
  if (typeof ctx.requireOutboundAuthorization !== "function") {
    throw new TypeError("registerCallRoutes requires requireOutboundAuthorization middleware");
  }
  const requireOutboundAuthorization = ctx.requireOutboundAuthorization;
  const handleOutboundCall = createOutboundCallHandler(ctx);
  const handleGetCallDetails = createGetCallDetailsHandler(ctx);
  const handleGetCallTimeline = createGetCallTimelineHandler(ctx);
  const requireAdminTimelineScope = typeof ctx.requireAdminScope === "function"
    ? ctx.requireAdminScope("admin:calls:timeline:read")
    : null;
  const handleGetAdminCallTimeline = requireAdminTimelineScope
    ? createGetCallTimelineHandler({ ...ctx, allowAdminRead: true })
    : null;
  const handleGetSpekoRecording = createGetSpekoRecordingHandler(ctx);
  const handleGetOutboundIdempotency = createGetOutboundIdempotencyHandler(ctx);
  const handleReconcileSpekoCall = createReconcileSpekoCallHandler(ctx);
  const handleGetTranscriptAudio = createGetTranscriptAudioHandler(ctx);
  const handleListCalls = createListCallsHandler(ctx);
  const handleListCallsFiltered = createListCallsFilteredHandler(ctx);
  const handleSearchCalls = createSearchCallsHandler(ctx);
  const handleListCallbackTasks = createListCallbackTasksHandler(ctx);
  const handleCreateCallbackTask = createCreateCallbackTaskHandler(ctx);
  const handleUpdateCallbackTaskStatus =
    createUpdateCallbackTaskStatusHandler(ctx);
  const handleListReviewCases = createListReviewCasesHandler(ctx);
  const handleCreateReviewCase = createCreateReviewCaseHandler(ctx);
  const handleUpdateReviewCaseStatus =
    createUpdateReviewCaseStatusHandler(ctx);
  const handleGetCallQa = createGetCallQaHandler(ctx);
  const handleEvaluateCallQa = createEvaluateCallQaHandler(ctx);
  const handleGetQaSummary = createGetQaSummaryHandler(ctx);

  app.post(
    "/outbound-call",
    requireOutboundAuthorization,
    handleOutboundCall,
  );
  app.get("/api/calls/:callSid", requireOutboundAuthorization, handleGetCallDetails);
  app.get("/api/calls/:callSid/timeline", requireOutboundAuthorization, handleGetCallTimeline);
  if (requireAdminTimelineScope && handleGetAdminCallTimeline) {
    app.get(
      "/admin/calls/:callSid/timeline",
      requireAdminTimelineScope,
      handleGetAdminCallTimeline,
    );
  }
  app.get(
    "/api/call-attempts/:idempotencyKey",
    requireOutboundAuthorization,
    handleGetOutboundIdempotency,
  );
  app.get(
    "/api/calls/:callSid/recording",
    requireOutboundAuthorization,
    handleGetSpekoRecording,
  );
  app.post(
    "/api/calls/:callSid/reconcile",
    requireOutboundAuthorization,
    handleReconcileSpekoCall,
  );
  app.get(
    "/api/calls/:callSid/transcript/audio",
    requireOutboundAuthorization,
    handleGetTranscriptAudio,
  );
  app.get("/api/calls", requireOutboundAuthorization, handleListCalls);
  app.get("/api/calls/list", requireOutboundAuthorization, handleListCallsFiltered);
  app.get("/api/calls/search", requireOutboundAuthorization, handleSearchCalls);
  app.get(
    "/api/callback-tasks",
    requireOutboundAuthorization,
    handleListCallbackTasks,
  );
  app.post(
    "/api/callback-tasks",
    requireOutboundAuthorization,
    handleCreateCallbackTask,
  );
  app.patch(
    "/api/callback-tasks/:taskId/status",
    requireOutboundAuthorization,
    handleUpdateCallbackTaskStatus,
  );
  app.get(
    "/api/review-cases",
    requireOutboundAuthorization,
    handleListReviewCases,
  );
  app.post(
    "/api/review-cases",
    requireOutboundAuthorization,
    handleCreateReviewCase,
  );
  app.patch(
    "/api/review-cases/:caseId/status",
    requireOutboundAuthorization,
    handleUpdateReviewCaseStatus,
  );
  app.get("/api/qa/summary", requireOutboundAuthorization, handleGetQaSummary);
  app.get("/api/calls/:callSid/qa", requireOutboundAuthorization, handleGetCallQa);
  app.post(
    "/api/calls/:callSid/qa/evaluate",
    requireOutboundAuthorization,
    handleEvaluateCallQa,
  );

  if (
    typeof ctx.getActiveProvider === "function" &&
    typeof ctx.listCallAgents === "function" &&
    typeof ctx.listCallScripts === "function" &&
    typeof ctx.getCallAgent === "function" &&
    typeof ctx.getCallOptions === "function" &&
    typeof ctx.getCallerId === "function" &&
    typeof ctx.preflightCall === "function"
  ) {
    registerCallOptionsRoutes(app, {
      requireOutboundAuthorization,
      getActiveProvider: ctx.getActiveProvider,
      listAgents: ctx.listCallAgents,
      listScripts: ctx.listCallScripts,
      getAgent: ctx.getCallAgent,
      getCallOptions: ctx.getCallOptions,
      getCallerId: ctx.getCallerId,
      getOperatorPreferences: ctx.getOperatorPreferences,
      setOperatorPreferences: ctx.setOperatorPreferences,
      preflightCall: ctx.preflightCall,
      dispatchOutboundCall: handleOutboundCall,
    });
  }
}

module.exports = {
  registerCallRoutes,
  __testables: {
    createOutboundCallHandler,
    createUpdateCallbackTaskStatusHandler,
    createListCallbackTasksHandler,
    createListReviewCasesHandler,
    createGetCallDetailsHandler,
    createGetCallTimelineHandler,
    createGetSpekoRecordingHandler,
    createGetOutboundIdempotencyHandler,
    createReconcileSpekoCallHandler,
    createSearchCallsHandler,
  },
};
