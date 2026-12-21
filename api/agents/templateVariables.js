"use strict";

const MAX_VARIABLES = 50;
const MAX_VARIABLE_NAME = 64;
const VARIABLE_TYPES = new Set(["string", "number", "boolean", "date", "enum"]);
const VALUE_SOURCES = new Set(["runtime", "secret_reference"]);

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validateValue(type, value, options = []) {
  if (type === "string") return typeof value === "string" && value.length <= 10000;
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  if (type === "boolean") return typeof value === "boolean";
  if (type === "date") {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }
  return type === "enum" && typeof value === "string" && options.includes(value);
}

function validateTemplateVariables(input) {
  if (!Array.isArray(input) || input.length > MAX_VARIABLES) {
    return { ok: false, code: "template_variables_invalid", message: `template_variables must be an array of at most ${MAX_VARIABLES} declarations` };
  }
  const names = new Set();
  const declarations = [];
  for (const raw of input) {
    if (!isRecord(raw)) return { ok: false, code: "template_variables_invalid", message: "Each template variable must be an object" };
    const allowed = new Set([
      "name", "type", "description", "required", "default_value", "validation", "example_value",
      "options", "source", "secret_reference",
    ]);
    if (Object.keys(raw).some((key) => !allowed.has(key))) {
      return { ok: false, code: "template_variables_invalid", message: "A template variable contains an unsupported field" };
    }
    if (typeof raw.name !== "string" || raw.name.length > MAX_VARIABLE_NAME ||
        !/^[a-z][a-z0-9_]*$/.test(raw.name) || names.has(raw.name) ||
        !VARIABLE_TYPES.has(raw.type) || typeof raw.required !== "boolean") {
      return { ok: false, code: "template_variables_invalid", message: "Variable names must be unique lowercase identifiers with a supported type and required flag" };
    }
    names.add(raw.name);
    const description = raw.description === undefined ? "" : raw.description;
    if (typeof description !== "string" || description.length > 500) {
      return { ok: false, code: "template_variables_invalid", message: `Description for ${raw.name} is invalid` };
    }
    const options = raw.options === undefined ? [] : raw.options;
    if (raw.type === "enum" && (!Array.isArray(options) || !options.length || options.length > 100 ||
        options.some((entry) => typeof entry !== "string" || !entry.length || entry.length > 120) ||
        new Set(options).size !== options.length)) {
      return { ok: false, code: "template_variables_invalid", message: `Enum variable ${raw.name} needs unique text options` };
    }
    if (raw.type !== "enum" && raw.options !== undefined) {
      return { ok: false, code: "template_variables_invalid", message: `Only enum variable ${raw.name} may have options` };
    }
    const source = raw.source === undefined ? "runtime" : raw.source;
    if (!VALUE_SOURCES.has(source)) {
      return { ok: false, code: "template_variables_invalid", message: `Value source for ${raw.name} is unsupported` };
    }
    if (source === "secret_reference" && (typeof raw.secret_reference !== "string" ||
        !/^[a-z][a-z0-9_.-]{0,119}$/.test(raw.secret_reference) ||
        Object.hasOwn(raw, "default_value") || Object.hasOwn(raw, "example_value"))) {
      return { ok: false, code: "template_variables_invalid", message: `Secret reference for ${raw.name} must be a symbolic reference and cannot contain a default or example value` };
    }
    if (source === "runtime" && Object.hasOwn(raw, "secret_reference")) {
      return { ok: false, code: "template_variables_invalid", message: `Runtime variable ${raw.name} cannot contain a secret reference` };
    }
    const validation = raw.validation === undefined ? {} : raw.validation;
    if (!isRecord(validation) || Object.keys(validation).some((key) => ![
      "min_length", "max_length", "min", "max",
    ].includes(key))) {
      return { ok: false, code: "template_variables_invalid", message: `Validation rules for ${raw.name} are invalid` };
    }
    if (Object.hasOwn(validation, "min_length") && (!Number.isSafeInteger(validation.min_length) || validation.min_length < 0 || validation.min_length > 10000) ||
        Object.hasOwn(validation, "max_length") && (!Number.isSafeInteger(validation.max_length) || validation.max_length < 1 || validation.max_length > 10000) ||
        Object.hasOwn(validation, "min") && (typeof validation.min !== "number" || !Number.isFinite(validation.min)) ||
        Object.hasOwn(validation, "max") && (typeof validation.max !== "number" || !Number.isFinite(validation.max))) {
      return { ok: false, code: "template_variables_invalid", message: `Validation rules for ${raw.name} are invalid` };
    }
    if (Object.hasOwn(validation, "min") && Object.hasOwn(validation, "max") && validation.min > validation.max ||
        Object.hasOwn(validation, "min_length") && Object.hasOwn(validation, "max_length") && validation.min_length > validation.max_length) {
      return { ok: false, code: "template_variables_invalid", message: `Validation bounds for ${raw.name} are reversed` };
    }
    if ((Object.hasOwn(validation, "min_length") || Object.hasOwn(validation, "max_length")) && raw.type !== "string" ||
        (Object.hasOwn(validation, "min") || Object.hasOwn(validation, "max")) && raw.type !== "number") {
      return { ok: false, code: "template_variables_invalid", message: `Validation rules for ${raw.name} do not match its type` };
    }
    if (Object.hasOwn(raw, "default_value") &&
        (!validateValue(raw.type, raw.default_value, options) || !checkConstraints({ validation }, raw.default_value))) {
      return { ok: false, code: "template_variables_invalid", message: `Default value for ${raw.name} does not match its declaration` };
    }
    if (Object.hasOwn(raw, "example_value") &&
        (!validateValue(raw.type, raw.example_value, options) || !checkConstraints({ validation }, raw.example_value))) {
      return { ok: false, code: "template_variables_invalid", message: `Example value for ${raw.name} does not match its declaration` };
    }
    if (source === "secret_reference" && raw.type === "enum") {
      return { ok: false, code: "template_variables_invalid", message: "Secret references cannot use enum types" };
    }
    declarations.push({
      name: raw.name,
      type: raw.type,
      description,
      required: raw.required,
      ...(Object.hasOwn(raw, "default_value") ? { default_value: raw.default_value } : {}),
      ...(Object.keys(validation).length ? { validation } : {}),
      ...(Object.hasOwn(raw, "example_value") ? { example_value: raw.example_value } : {}),
      ...(raw.type === "enum" ? { options } : {}),
      source,
      ...(source === "secret_reference" ? { secret_reference: raw.secret_reference } : {}),
    });
  }
  return { ok: true, values: declarations };
}

function checkConstraints(declaration, value) {
  const rules = declaration.validation || {};
  if (typeof value === "string") {
    if (rules.min_length !== undefined && value.length < rules.min_length) return false;
    if (rules.max_length !== undefined && value.length > rules.max_length) return false;
  }
  if (typeof value === "number") {
    if (rules.min !== undefined && value < rules.min) return false;
    if (rules.max !== undefined && value > rules.max) return false;
  }
  return true;
}

function inspectTemplateReferences(text, declarations) {
  const names = new Set(declarations.map((declaration) => declaration.name));
  const matches = [...String(text || "").matchAll(/\{\{([^{}]*)\}\}/g)].map((match) => match[1]);
  const invalid = [...new Set(matches.filter((name) => !/^[a-z][a-z0-9_]*$/.test(name)))];
  const references = matches.filter((name) => /^[a-z][a-z0-9_]*$/.test(name));
  const unknown = [...new Set(references.filter((name) => !names.has(name)))];
  const declared = new Set(references);
  return {
    references: [...new Set(references)],
    unknown,
    invalid,
    unused: declarations.filter((declaration) => !declared.has(declaration.name)).map((declaration) => declaration.name),
  };
}

function resolveTemplatePreview({ text, declarations, values = {}, useExamples = true }) {
  if (!isRecord(values) || Object.keys(values).length > MAX_VARIABLES) {
    return { ok: false, code: "template_values_invalid", issues: ["values must be an object with at most 50 entries"] };
  }
  const declarationsResult = validateTemplateVariables(declarations);
  if (!declarationsResult.ok) return { ok: false, code: declarationsResult.code, issues: [declarationsResult.message] };
  const normalized = declarationsResult.values;
  const byName = new Map(normalized.map((declaration) => [declaration.name, declaration]));
  const issues = [];
  for (const suppliedName of Object.keys(values)) {
    if (!byName.has(suppliedName)) issues.push({ code: "unknown_variable", name: suppliedName });
  }
  const resolved = {};
  for (const declaration of normalized) {
    if (declaration.source === "secret_reference") {
      resolved[declaration.name] = "[secret reference not resolved in preview]";
      if (declaration.required) issues.push({ code: "secret_reference_unresolved", name: declaration.name });
      continue;
    }
    const hasSupplied = Object.hasOwn(values, declaration.name);
    const hasDefault = Object.hasOwn(declaration, "default_value");
    const hasExample = useExamples && Object.hasOwn(declaration, "example_value");
    const value = hasSupplied
      ? values[declaration.name]
      : hasDefault
        ? declaration.default_value
        : hasExample
          ? declaration.example_value
          : undefined;
    if (value === undefined) {
      if (declaration.required) issues.push({ code: "required_variable_missing", name: declaration.name });
      else resolved[declaration.name] = "";
      continue;
    }
    if (!validateValue(declaration.type, value, declaration.options || []) || !checkConstraints(declaration, value)) {
      issues.push({ code: "variable_value_invalid", name: declaration.name });
      continue;
    }
    resolved[declaration.name] = value;
  }
  const referenceCheck = inspectTemplateReferences(text, normalized);
  for (const name of referenceCheck.unknown) issues.push({ code: "unknown_variable_reference", name });
  for (const name of referenceCheck.invalid) issues.push({ code: "template_variable_reference_invalid", reference: name });
  const rendered = String(text || "").replace(/\{\{([a-z][a-z0-9_]*)\}\}/g, (token, name) =>
    Object.hasOwn(resolved, name) ? String(resolved[name]) : token);
  return {
    ok: issues.length === 0,
    code: issues.length ? "template_preview_invalid" : null,
    rendered,
    issues,
    resolved_variable_names: Object.keys(resolved).filter((name) => byName.get(name)?.source !== "secret_reference"),
    unresolved_secret_references: normalized.filter((item) => item.source === "secret_reference").map((item) => item.name),
  };
}

module.exports = {
  inspectTemplateReferences,
  resolveTemplatePreview,
  validateTemplateVariables,
};
