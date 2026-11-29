import { RE2JS } from 're2js';
import type { RuleOptionSchema } from './types.js';

export function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Validate rule option object keys, primitive types, numeric bounds, and enums. */
export function validateAgainstOptionSchema(
  ruleId: string,
  schema: RuleOptionSchema,
  raw: unknown,
): Record<string, unknown> {
  if (raw === undefined) return {};
  if (!isPlainObject(raw)) {
    throw new Error(`Invalid options for rule "${ruleId}": expected an object`);
  }
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    const prop = schema.properties[key];
    if (!prop) {
      if (schema.additionalProperties === false) {
        throw new Error(`Unknown option "${key}" for rule "${ruleId}"`);
      }
      result[key] = value;
      continue;
    }
    if (value === undefined) continue;
    switch (prop.type) {
      case 'boolean':
        if (typeof value !== 'boolean') {
          throw new Error(
            `Invalid option "${key}" for rule "${ruleId}": expected boolean`,
          );
        }
        break;
      case 'string':
        if (typeof value !== 'string') {
          throw new Error(
            `Invalid option "${key}" for rule "${ruleId}": expected string`,
          );
        }
        break;
      case 'number':
      case 'integer':
        if (
          typeof value !== 'number' ||
          !Number.isFinite(value) ||
          (prop.type === 'integer' && !Number.isSafeInteger(value))
        ) {
          throw new Error(
            `Invalid option "${key}" for rule "${ruleId}": expected ${prop.type}`,
          );
        }
        if (prop.minimum !== undefined && value < prop.minimum) {
          throw new Error(
            `Invalid option "${key}" for rule "${ruleId}": must be >= ${prop.minimum}`,
          );
        }
        if (prop.maximum !== undefined && value > prop.maximum) {
          throw new Error(
            `Invalid option "${key}" for rule "${ruleId}": must be <= ${prop.maximum}`,
          );
        }
        break;
      case 'array':
        if (!Array.isArray(value)) {
          throw new Error(
            `Invalid option "${key}" for rule "${ruleId}": expected array`,
          );
        }
        break;
      case 'object':
        if (!isPlainObject(value)) {
          throw new Error(
            `Invalid option "${key}" for rule "${ruleId}": expected object`,
          );
        }
        break;
    }
    if (prop.enum && !prop.enum.includes(value as string | number | boolean)) {
      throw new Error(
        `Invalid option "${key}" for rule "${ruleId}": expected one of ${prop.enum.join(', ')}`,
      );
    }
    result[key] = value;
  }
  return result;
}

export function assertStringArray(
  ruleId: string,
  field: string,
  value: unknown,
): string[] {
  if (
    !Array.isArray(value) ||
    !value.every((entry) => typeof entry === 'string')
  ) {
    throw new Error(
      `Invalid option "${field}" for rule "${ruleId}": expected string[]`,
    );
  }
  return [...value];
}

export function assertNonEmptyRegExp(
  contextLabel: string,
  pattern: string,
): RE2JS {
  if (pattern.length > 512) {
    throw new Error(
      `Invalid regex in ${contextLabel}: pattern exceeds 512 characters`,
    );
  }
  try {
    // Keep the default flags: opt-in lookbehind is deliberately disabled.
    // `.test()` performs a substring search, matching the previous API shape.
    return RE2JS.compile(pattern);
  } catch (error) {
    throw new Error(
      `Invalid or unsupported RE2 regex in ${contextLabel}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
