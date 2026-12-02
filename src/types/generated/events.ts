/**
 * Branded metadata types providing static compile-time PII guardrails for
 * analytics and telemetry pipelines. Plain `string` paths/prompts cannot be
 * passed as general analytics metadata without explicit verification branding.
 */

declare const NON_SENSITIVE_BRAND: unique symbol
declare const PII_TAGGED_BRAND: unique symbol

export type BrandedNonSensitiveString = string & {
  readonly [NON_SENSITIVE_BRAND]: true
}

export type BrandedPiiTaggedString = string & {
  readonly [PII_TAGGED_BRAND]: true
}

export function asVerifiedNonSensitive(
  safeEnumOrIdentifier: string,
): BrandedNonSensitiveString {
  return safeEnumOrIdentifier as BrandedNonSensitiveString
}

export function asVerifiedPiiTagged(
  value: string,
): BrandedPiiTaggedString {
  return value as BrandedPiiTaggedString
}

/**
 * Runtime defense-in-depth scrubber rejecting values that look like filesystem
 * paths or multiline code snippets in non-sensitive telemetry tags.
 */
export function sanitizeTelemetryTagValue(value: string): string {
  if (value.includes('\n') || value.length > 128) {
    return '[REDACTED_LONG_OR_MULTILINE]'
  }
  if (/^(?:\/|[A-Za-z]:[/\\]|~[/\\])/.test(value)) {
    return '[REDACTED_PATH]'
  }
  return value
}
