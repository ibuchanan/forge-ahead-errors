/**
 * Opt-in diagnostic capture for normalised thrown values.
 *
 * Diagnostics stay off by default so a Problem Details document that crosses
 * an HTTP boundary remains compact. When a caller opts in, the captured values
 * are sanitised, bounded, and always JSON-serialisable. Custom properties are
 * read through own descriptors so accessors are not invoked; the Error stack is
 * read defensively because V8 exposes it through an accessor.
 */

/** Options controlling which diagnostic extensions are captured. */
export interface DiagnosticCaptureOptions {
  /** Include a sanitised stack trace. Defaults to true. */
  stack?: boolean;
  /** Include own enumerable custom properties. Defaults to false. */
  properties?: boolean;
  /** Maximum nested causes retained after the root error. Defaults to 5. */
  maxCauseDepth?: number;
  /** Maximum characters retained from each stack trace. Defaults to 4096. */
  maxStackLength?: number;
}

/** A single entry in a normalised cause chain. */
export interface CauseDiagnostics {
  name?: string;
  message?: string;
  stack?: string;
  properties?: Record<string, unknown>;
}

/** Diagnostic extensions attached to a generated problem when opted in. */
export interface ProblemDiagnostics {
  stack?: string;
  properties?: Record<string, unknown>;
  causes?: CauseDiagnostics[];
  /** True when the cause chain exceeded its depth or repeated an ancestor. */
  causesTruncated?: boolean;
}

const DEFAULT_MAX_CAUSE_DEPTH = 5;
const DEFAULT_MAX_STACK_LENGTH = 4096;
const MAX_MESSAGE_LENGTH = 1024;
const MAX_PROPERTY_DEPTH = 4;
const MAX_PROPERTY_KEYS = 32;
const MAX_ARRAY_ITEMS = 32;
const TRUNCATION_SUFFIX = "… [truncated]";
const OMITTED_PROPERTY_NAMES = new Set(["name", "message", "stack", "cause"]);

// C0 and C1 control characters, except newline (0x0A) and tab (0x09).
// Removing them keeps a captured stack from forging terminal output.
function isForbiddenControlCharacter(codePoint: number): boolean {
  if (codePoint === 0x09 || codePoint === 0x0a) {
    return false;
  }
  return (
    (codePoint >= 0x00 && codePoint <= 0x1f) ||
    (codePoint >= 0x7f && codePoint <= 0x9f)
  );
}

function boundedInteger(value: number | undefined, fallback: number): number {
  if (value === undefined) {
    return fallback;
  }
  if (!Number.isSafeInteger(value) || value < 0) {
    return fallback;
  }
  return value;
}

function sanitiseText(value: string, maxLength: number): string {
  let cleaned = "";
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (isForbiddenControlCharacter(codePoint)) {
      continue;
    }
    if (cleaned.length + character.length > maxLength) {
      return `${cleaned}${TRUNCATION_SUFFIX}`;
    }
    cleaned += character;
  }
  return cleaned;
}

function isErrorInstance(value: unknown): value is Error {
  try {
    return value instanceof Error;
  } catch {
    return false;
  }
}

function ownValue(target: object, key: string): unknown {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    if (!descriptor || !("value" in descriptor)) {
      return undefined;
    }
    return descriptor.value;
  } catch {
    return undefined;
  }
}

// Error instances expose `stack` through an accessor on V8, and `name` is
// usually inherited, so an own-data-property read would miss both. The value is
// already known to be an Error; read it defensively so a hostile subclass
// getter cannot escape the capture.
function readStringProperty(target: object, key: string): string | undefined {
  const descriptor = (() => {
    try {
      return Object.getOwnPropertyDescriptor(target, key);
    } catch {
      return undefined;
    }
  })();
  if (descriptor && "value" in descriptor) {
    return typeof descriptor.value === "string" ? descriptor.value : undefined;
  }
  try {
    const value = (target as Record<string, unknown>)[key];
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}

function readStack(
  error: Error,
  enabled: boolean,
  maxLength: number,
): string | undefined {
  if (!enabled) {
    return undefined;
  }
  const stack = readStringProperty(error, "stack");
  if (stack === undefined || stack.length === 0) {
    return undefined;
  }
  return sanitiseText(stack, maxLength);
}

function toJsonSafe(
  value: unknown,
  ancestors: WeakSet<object>,
  depth: number,
): unknown {
  if (value === null) {
    return null;
  }
  switch (typeof value) {
    case "string":
    case "boolean":
      return value;
    case "number":
      return Number.isFinite(value) ? value : String(value);
    case "bigint":
      return value.toString();
    case "undefined":
    case "function":
    case "symbol":
      return undefined;
    case "object":
      break;
    default:
      return undefined;
  }

  if (depth <= 0) {
    return TRUNCATION_SUFFIX;
  }

  const object = value as object;
  if (ancestors.has(object)) {
    return "[Circular]";
  }
  ancestors.add(object);

  try {
    if (object instanceof Date) {
      return Number.isNaN(object.getTime()) ? null : object.toISOString();
    }
    if (object instanceof Error) {
      const name = readStringProperty(object, "name");
      const message = readStringProperty(object, "message");
      return {
        ...(name !== undefined && { name }),
        ...(message !== undefined && { message }),
      };
    }
    if (Array.isArray(object)) {
      return object
        .slice(0, MAX_ARRAY_ITEMS)
        .map((item) => toJsonSafe(item, ancestors, depth - 1) ?? null);
    }

    const descriptors = Object.getOwnPropertyDescriptors(object);
    const result: Record<string, unknown> = {};
    let count = 0;
    for (const [key, descriptor] of Object.entries(descriptors)) {
      if (count >= MAX_PROPERTY_KEYS) {
        break;
      }
      if (!descriptor.enumerable || !("value" in descriptor)) {
        continue;
      }
      const item = toJsonSafe(descriptor.value, ancestors, depth - 1);
      if (item === undefined) {
        continue;
      }
      result[key] = item;
      count += 1;
    }
    return result;
  } catch {
    return "[Unserialisable]";
  } finally {
    ancestors.delete(object);
  }
}

function readProperties(target: object): Record<string, unknown> {
  let descriptors: PropertyDescriptorMap;
  try {
    descriptors = Object.getOwnPropertyDescriptors(target);
  } catch {
    return {};
  }

  const result: Record<string, unknown> = {};
  const ancestors = new WeakSet<object>();
  // A property that points back to the error itself is circular, not a nested
  // error to summarise.
  ancestors.add(target);
  let count = 0;
  for (const [key, descriptor] of Object.entries(descriptors)) {
    if (count >= MAX_PROPERTY_KEYS) {
      break;
    }
    if (
      OMITTED_PROPERTY_NAMES.has(key) ||
      !descriptor.enumerable ||
      !("value" in descriptor)
    ) {
      continue;
    }
    const value = toJsonSafe(descriptor.value, ancestors, MAX_PROPERTY_DEPTH);
    if (value === undefined) {
      continue;
    }
    result[key] = value;
    count += 1;
  }
  return result;
}

function diagnosticMessage(value: unknown): string {
  if (typeof value === "string" && value.length > 0) {
    return value;
  }
  if (isErrorInstance(value)) {
    return (
      readStringProperty(value, "message") || "An unexpected error occurred."
    );
  }
  if (value !== undefined && value !== null) {
    try {
      const serialised = JSON.stringify(
        toJsonSafe(value, new WeakSet<object>(), MAX_PROPERTY_DEPTH),
      );
      if (serialised !== undefined) {
        return serialised;
      }
    } catch {
      // Fall through to the generic label.
    }
  }
  return "Unknown cause";
}

interface CauseCaptureSettings {
  maxDepth: number;
  stackEnabled: boolean;
  maxStackLength: number;
  propertiesEnabled: boolean;
}

function captureCause(
  error: Error,
  settings: CauseCaptureSettings,
): CauseDiagnostics {
  const cause: CauseDiagnostics = {
    name: sanitiseText(
      readStringProperty(error, "name") ?? "Error",
      MAX_MESSAGE_LENGTH,
    ),
    message: sanitiseText(
      readStringProperty(error, "message") || "An unexpected error occurred.",
      MAX_MESSAGE_LENGTH,
    ),
  };

  const stack = readStack(
    error,
    settings.stackEnabled,
    settings.maxStackLength,
  );
  if (stack !== undefined) {
    cause.stack = stack;
  }

  if (settings.propertiesEnabled) {
    const properties = readProperties(error);
    if (Object.keys(properties).length > 0) {
      cause.properties = properties;
    }
  }

  return cause;
}

function readCauses(
  error: Error,
  settings: CauseCaptureSettings,
): { causes: CauseDiagnostics[]; truncated: boolean } {
  const causes: CauseDiagnostics[] = [];
  const seen = new WeakSet<object>();
  seen.add(error);

  let current = ownValue(error, "cause");
  let depth = 0;
  let truncated = false;

  while (current !== undefined) {
    if (depth >= settings.maxDepth) {
      truncated = true;
      break;
    }
    if (isErrorInstance(current)) {
      if (seen.has(current)) {
        truncated = true;
        break;
      }
      seen.add(current);
      causes.push(captureCause(current, settings));
      depth += 1;
      current = ownValue(current, "cause");
      continue;
    }

    causes.push({
      message: sanitiseText(diagnosticMessage(current), MAX_MESSAGE_LENGTH),
    });
    depth += 1;
    break;
  }

  return { causes, truncated };
}

/**
 * Capture sanitised diagnostic extensions from a thrown value.
 *
 * Returns `undefined` when the value is not an `Error` or when the requested
 * fields yielded nothing, so callers can leave the problem document compact.
 *
 * @internal
 */
export function captureDiagnostics(
  error: unknown,
  options: DiagnosticCaptureOptions = {},
): ProblemDiagnostics | undefined {
  if (!isErrorInstance(error)) {
    return undefined;
  }

  const stackEnabled = options.stack ?? true;
  const propertiesEnabled = options.properties ?? false;
  const settings: CauseCaptureSettings = {
    maxDepth: boundedInteger(options.maxCauseDepth, DEFAULT_MAX_CAUSE_DEPTH),
    maxStackLength: boundedInteger(
      options.maxStackLength,
      DEFAULT_MAX_STACK_LENGTH,
    ),
    stackEnabled,
    propertiesEnabled,
  };

  const diagnostics: ProblemDiagnostics = {};

  const stack = readStack(error, stackEnabled, settings.maxStackLength);
  if (stack !== undefined) {
    diagnostics.stack = stack;
  }

  if (propertiesEnabled) {
    const properties = readProperties(error);
    if (Object.keys(properties).length > 0) {
      diagnostics.properties = properties;
    }
  }

  const { causes, truncated } = readCauses(error, settings);
  if (causes.length > 0) {
    diagnostics.causes = causes;
  }
  if (truncated) {
    diagnostics.causesTruncated = true;
  }

  return Object.keys(diagnostics).length > 0 ? diagnostics : undefined;
}
