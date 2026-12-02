/**
 * HTTP response validation and adaptation to Problem Details.
 *
 * Converts fetch-like HTTP responses into neverthrow ResultAsync values,
 * bounded by configurable error-body limits.
 */

import { errAsync, fromPromise, okAsync, type ResultAsync } from "neverthrow";
import type { ProblemDetails } from "./problem-details";
import {
  buildStandardProblem,
  resolveStandardTitle,
  toProblemDetails,
} from "./problem-details";
import { sanitiseText } from "./sanitise";

interface HttpLikeBodyReader {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  cancel(reason?: unknown): Promise<void>;
  releaseLock?(): void;
}

/**
 * Minimal shape shared by the Web Fetch API `Response` and other
 * fetch-like response types (e.g. platform-specific `fetch` wrappers),
 * covering the methods needed to validate and read an HTTP response.
 */
export interface HttpLikeResponse {
  ok: boolean;
  status: number;
  statusText: string;
  body?: { getReader(): HttpLikeBodyReader } | null;
  text(): Promise<string>;
}

/**
 * Controls how much upstream error-body content can be included in a
 * generated Problem Details response.
 */
export interface ValidateHttpResponseOptions {
  /** Maximum UTF-8 bytes retained from an upstream error body. Defaults to 8 KiB. */
  maxErrorBodyBytes?: number;
  /**
   * Allow reading a text-only response wrapper (one without a readable body).
   * Such wrappers have already materialised the whole body, so their memory,
   * transfer and time costs cannot be bounded here. Defaults to false.
   */
  allowTextFallback?: boolean;
}

const DEFAULT_MAX_ERROR_BODY_BYTES = 8 * 1024;
const TRUNCATED_ERROR_BODY_SUFFIX = "… [truncated]";
const MAX_CONSECUTIVE_EMPTY_CHUNKS = 32;

function truncateErrorBody(text: string, maxBytes: number): string {
  const encoder = new TextEncoder();
  let truncated = "";
  let bytes = 0;

  for (const character of text) {
    const characterBytes = encoder.encode(character).byteLength;
    if (bytes + characterBytes > maxBytes) {
      return `${truncated}${TRUNCATED_ERROR_BODY_SUFFIX}`;
    }
    truncated += character;
    bytes += characterBytes;
  }

  return truncated;
}

async function cancelReader(reader: HttpLikeBodyReader): Promise<void> {
  try {
    await reader.cancel();
  } catch {
    // A failed cancellation must not replace the original upstream response.
  }
}

async function readBoundedErrorBody(
  response: HttpLikeResponse,
  maxBytes: number,
  allowTextFallback: boolean,
): Promise<string> {
  if (!response.body) {
    if (!allowTextFallback) {
      return "";
    }
    return truncateErrorBody(await response.text(), maxBytes);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let body = "";
  let bytesRead = 0;
  let consecutiveEmptyChunks = 0;

  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) {
        // Do not flush the decoder: a buffered, incomplete sequence is a
        // truncated character, not a replacement character or decode failure.
        return body;
      }

      const value = chunk.value;
      if (!value) {
        throw new TypeError("Response body yielded a chunk without bytes");
      }
      if (value.byteLength === 0) {
        consecutiveEmptyChunks += 1;
        if (consecutiveEmptyChunks > MAX_CONSECUTIVE_EMPTY_CHUNKS) {
          throw new Error("Response body yielded too many empty chunks");
        }
        continue;
      }
      consecutiveEmptyChunks = 0;

      const remainingBytes = maxBytes - bytesRead;
      if (value.byteLength > remainingBytes) {
        body += decoder.decode(value.subarray(0, remainingBytes), {
          stream: true,
        });
        await cancelReader(reader);
        return `${body}${TRUNCATED_ERROR_BODY_SUFFIX}`;
      }

      body += decoder.decode(value, { stream: true });
      bytesRead += value.byteLength;
      // Continue through empty chunks even at the limit. Only additional bytes
      // prove truncation; the next non-empty chunk takes the overflow branch.
    }
  } catch (error) {
    await cancelReader(reader);
    throw error;
  } finally {
    try {
      reader.releaseLock?.();
    } catch {
      // A failed lock release must not replace the original outcome.
    }
  }
}

function getMaxErrorBodyBytes(
  options: ValidateHttpResponseOptions,
): number | undefined {
  const maxBytes = options.maxErrorBodyBytes ?? DEFAULT_MAX_ERROR_BODY_BYTES;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    return undefined;
  }
  return maxBytes;
}

/**
 * Validate an HTTP response and convert a non-ok response into a
 * `ResultAsync` error, using `Result` instead of throwing.
 *
 * Validation never throws synchronously: an invalid `maxErrorBodyBytes` returns
 * an `err(ProblemDetails)` even when `response.ok` is true.
 *
 * A readable body is consumed up to `maxErrorBodyBytes`, cancelled on overflow
 * or failure, and its lock is released on every exit path. Malformed streams
 * (missing or endlessly empty chunks, invalid UTF-8) settle as errors. Retained
 * body text is sanitised before it enters `detail`: control characters are
 * removed and common credential shapes are redacted.
 * Text-only response wrappers are not read unless `allowTextFallback` is set;
 * even then the whole body is materialised before truncation, so that path
 * cannot bound memory, transfer or time.
 *
 * @param response - Any fetch-like response object
 * @param context - Short description of the operation for the error message
 * @param status - Status code for a failed body read, decoding, or invalid options (default: 502)
 * @param options - Error-body retention and text-fallback options
 * @returns `ResultAsync` resolving to `ok(response)` if `response.ok`, or `err(ProblemDetails)` otherwise
 */
export function validateHttpResponse<T extends HttpLikeResponse>(
  response: T,
  context: string,
  status = 502,
  options: ValidateHttpResponseOptions = {},
): ResultAsync<T, ProblemDetails> {
  const maxErrorBodyBytes = getMaxErrorBodyBytes(options);
  if (maxErrorBodyBytes === undefined) {
    return errAsync(
      toProblemDetails(
        new RangeError("maxErrorBodyBytes must be a positive safe integer"),
        status,
      ),
    );
  }

  if (response.ok) {
    return okAsync(response);
  }

  return fromPromise(
    readBoundedErrorBody(
      response,
      maxErrorBodyBytes,
      options.allowTextFallback ?? false,
    ),
    (e) => toProblemDetails(e, status),
  ).andThen((errorText) => {
    const title =
      sanitiseText(response.statusText) ||
      resolveStandardTitle(response.status);
    const outcome = `Failed to ${context}: ${response.status} ${title}`;
    const detail = sanitiseText(errorText);
    return errAsync(
      buildStandardProblem(
        response.status,
        title,
        detail ? `${outcome} - ${detail}` : outcome,
      ),
    );
  });
}
