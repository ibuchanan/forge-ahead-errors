/**
 * Sanitisation for text that crosses an output boundary.
 *
 * `ProblemDetails.detail` can carry upstream-controlled text. Before the package
 * emits it, control characters are removed so the text cannot forge terminal
 * output or a log record, and common secret shapes are replaced with a marker.
 * Newline and tab are preserved because they are useful in multi-line
 * diagnostics.
 *
 * The redaction policy is deliberately bounded and conventional. It recognises
 * credential-shaped key/value pairs, bearer and basic credentials, URL
 * userinfo, private-key blocks, and a small set of well-known token prefixes. It
 * is not a data-loss-prevention system: a secret that fits none of these shapes
 * passes through, so do not include secrets in text you emit in the first place.
 */

const REDACTED = "[REDACTED]";
const TRUNCATION_SUFFIX = "… [truncated]";

// Credential keys in headers, query strings, JSON, and dotenv-style pairs.
const SECRET_KEY =
  "authorization|proxy-authorization|proxy_authorization|cookie|set-cookie|set_cookie|password|passwd|pwd|secret[-_]access[-_]key|secret|client[-_]secret|api[-_]?key|token|access[-_]token|refresh[-_]token|id[-_]token|auth[-_]token|bearer[-_]?token|session[-_]token|private[-_]key";
const CREDENTIAL_PAIR = new RegExp(
  `(^|[^A-Za-z0-9])((?:[A-Za-z0-9]{1,32}[-_])?(?:${SECRET_KEY}))(["']?)(\\s*[:=]\\s*)(?:"[^"\\r\\n]*"|'[^'\\r\\n]*'|[^\\s,;&]+)`,
  "gi",
);

// `Bearer <token>` and `Basic <base64>` appear in headers and prose alike.
const BEARER_CREDENTIAL = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;

// `scheme://user:password@host` in a connection string or URL.
const URL_USERINFO = /\b([a-z][a-z0-9+.-]*):\/\/[^/\s:@]+:[^/\s@]+@/gi;

// PEM blocks are found by scanning for the armour markers. A regex with a
// lazy body can backtrack quadratically on hostile input, so this stays linear.
const PRIVATE_KEY_BEGIN =
  /-----BEGIN [A-Z ]{0,32}PRIVATE KEY[A-Z ]{0,32}-----/g;
const PRIVATE_KEY_END = /-----END [A-Z ]{0,32}PRIVATE KEY[A-Z ]{0,32}-----/g;

const TOKEN_SHAPES: readonly RegExp[] = [
  // AWS access key IDs.
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  // GitHub personal, OAuth, user, server, and refresh tokens.
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  // GitHub fine-grained personal access tokens.
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  // Slack tokens.
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  // Stripe live and test keys.
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
  // OpenAI and Anthropic API keys.
  /\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}\b/g,
  // Google API keys.
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  // JSON Web Tokens.
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
];

function isForbiddenControlCharacter(codePoint: number): boolean {
  if (codePoint === 0x09 || codePoint === 0x0a) {
    return false;
  }
  return (
    (codePoint >= 0x00 && codePoint <= 0x1f) ||
    (codePoint >= 0x7f && codePoint <= 0x9f)
  );
}

/**
 * Remove C0 and C1 control characters, except newline and tab.
 *
 * @internal
 */
export function stripControlCharacters(value: string): string {
  let cleaned = "";
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (!isForbiddenControlCharacter(codePoint)) {
      cleaned += character;
    }
  }
  return cleaned;
}

function redactPrivateKeyBlocks(value: string): string {
  let result = "";
  let index = 0;

  while (true) {
    PRIVATE_KEY_BEGIN.lastIndex = index;
    const begin = PRIVATE_KEY_BEGIN.exec(value);
    if (begin === null) {
      return result + value.slice(index);
    }

    result += value.slice(index, begin.index) + REDACTED;
    PRIVATE_KEY_END.lastIndex = begin.index + begin[0].length;
    const end = PRIVATE_KEY_END.exec(value);
    if (end === null) {
      return result;
    }
    index = end.index + end[0].length;
  }
}

function redactSecrets(value: string): string {
  let redacted = value.replace(BEARER_CREDENTIAL, `$1 ${REDACTED}`);
  redacted = redacted.replace(URL_USERINFO, `$1://${REDACTED}@`);
  redacted = redactPrivateKeyBlocks(redacted);
  for (const pattern of TOKEN_SHAPES) {
    redacted = redacted.replace(pattern, REDACTED);
  }
  return redacted.replace(CREDENTIAL_PAIR, `$1$2$3$4${REDACTED}`);
}

/**
 * Strip control characters, redact common credential shapes, and optionally
 * bound the result by character count.
 *
 * @internal
 */
export function sanitiseText(value: string, maxLength?: number): string {
  const cleaned = redactSecrets(stripControlCharacters(value));
  if (maxLength === undefined || cleaned.length <= maxLength) {
    return cleaned;
  }

  let truncated = "";
  for (const character of cleaned) {
    if (truncated.length + character.length > maxLength) {
      break;
    }
    truncated += character;
  }
  return `${truncated}${TRUNCATION_SUFFIX}`;
}
