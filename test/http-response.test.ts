/**
 * HTTP response validation tests
 *
 * These tests specify the behavior of validateHttpResponse for adapting
 * fetch-like responses into Result values using Problem Details errors.
 *
 * @see {@link https://datatracker.ietf.org/doc/html/rfc9457|RFC 9457 Problem Details for HTTP APIs}
 */

import * as fc from "fast-check";
import { Err } from "neverthrow";
import { describe, expect, it, vi } from "vitest";
import { validateHttpResponse } from "../src/errors";
import { expectErr, expectOk } from "../src/testing";

function headerBag(values: Record<string, string>) {
  const byName = new Map(
    Object.entries(values).map(([name, value]) => [name.toLowerCase(), value]),
  );
  return {
    get: (name: string) => byName.get(name.toLowerCase()) ?? null,
  };
}

describe("validateHttpResponse", () => {
  it("builds its failure problem without the neverthrow internal unwrap helper", async () => {
    const response = {
      ok: false,
      status: 404,
      statusText: "Not Found",
      text: vi.fn().mockResolvedValue("workspace missing"),
    };
    const original = Err.prototype._unsafeUnwrapErr;
    Err.prototype._unsafeUnwrapErr = () => {
      throw new Error("_unsafeUnwrapErr is not a supported neverthrow API");
    };

    try {
      const pd = expectErr(
        await validateHttpResponse(response, "fetch schema", 502, {
          allowTextFallback: true,
        }),
      );
      expect(pd.status).toBe(404);
      expect(pd.title).toBe("Not Found");
      expect(pd.detail).toContain("workspace missing");
    } finally {
      Err.prototype._unsafeUnwrapErr = original;
    }
  });

  it("should resolve to ok(response) without calling text() when response.ok is true", async () => {
    const text = vi.fn().mockResolvedValue("should not be read");
    const response = {
      ok: true,
      status: 200,
      statusText: "OK",
      text,
    };

    const result = await validateHttpResponse(response, "fetch schema");

    expect(expectOk(result)).toBe(response);
    expect(text).not.toHaveBeenCalled();
  });

  it("should resolve to err(ProblemDetails) using response.status when response.ok is false", async () => {
    const response = {
      ok: false,
      status: 404,
      statusText: "Not Found",
      text: vi.fn().mockResolvedValue("workspace missing"),
    };

    const result = await validateHttpResponse(response, "fetch schema", 502, {
      allowTextFallback: true,
    });

    const pd = expectErr(result);
    expect(pd.status).toBe(404);
    expect(pd.detail).toContain("fetch schema");
    expect(pd.detail).toContain("404");
    expect(pd.detail).toContain("Not Found");
    expect(pd.detail).toContain("workspace missing");
  });

  it("should preserve an unregistered upstream response status", async () => {
    const response = {
      ok: false,
      status: 418,
      statusText: "I'm a teapot",
      text: vi.fn().mockResolvedValue("short and stout"),
    };

    const result = await validateHttpResponse(response, "brew tea", 502, {
      allowTextFallback: true,
    });

    const pd = expectErr(result);
    expect(pd.status).toBe(418);
    expect(pd.title).toBe("I'm a teapot");
    expect(pd.type).toBe("https://httpstatuses.io/418");
    expect(pd.detail).toContain("short and stout");
  });

  it("should fall back to the registered title when statusText is empty", async () => {
    const response = {
      ok: false,
      status: 404,
      statusText: "",
      text: vi.fn().mockResolvedValue("workspace missing"),
    };

    const result = await validateHttpResponse(response, "fetch schema", 502, {
      allowTextFallback: true,
    });

    const pd = expectErr(result);
    expect(pd.status).toBe(404);
    expect(pd.title).toBe("Not Found");
    expect(pd.detail).toContain("404 Not Found");
  });

  it("should use the generic title for an unregistered status with empty statusText", async () => {
    const response = {
      ok: false,
      status: 599,
      statusText: "",
      text: vi.fn().mockResolvedValue("upstream failure"),
    };

    const result = await validateHttpResponse(response, "fetch schema", 502, {
      allowTextFallback: true,
    });

    const pd = expectErr(result);
    expect(pd.status).toBe(599);
    expect(pd.title).toBe("Unknown Error");
    expect(pd.type).toBe("https://httpstatuses.io/599");
    expect(pd.detail).toContain("599 Unknown Error");
  });

  it("should truncate error detail from text-only responses", async () => {
    const response = {
      ok: false,
      status: 413,
      statusText: "Payload Too Large",
      text: vi.fn().mockResolvedValue("0123456789abcdef"),
    };

    const result = await validateHttpResponse(response, "upload data", 502, {
      allowTextFallback: true,
      maxErrorBodyBytes: 10,
    });

    const pd = expectErr(result);
    expect(pd.detail).toContain("0123456789… [truncated]");
    expect(pd.detail).not.toContain("abcdef");
  });

  it("should truncate text-only UTF-8 text at a complete character boundary", async () => {
    const response = {
      ok: false,
      status: 413,
      statusText: "Payload Too Large",
      text: vi.fn().mockResolvedValue("A🙂Z"),
    };

    const result = await validateHttpResponse(response, "upload data", 502, {
      allowTextFallback: true,
      maxErrorBodyBytes: 2,
    });

    const pd = expectErr(result);
    expect(pd.detail).toContain("A… [truncated]");
    expect(pd.detail).not.toContain("\uFFFD");
  });

  it("should stream a bounded error body without calling text()", async () => {
    const reader = {
      read: vi
        .fn()
        .mockResolvedValueOnce({
          done: false,
          value: new TextEncoder().encode("123456"),
        })
        .mockResolvedValueOnce({
          done: false,
          value: new TextEncoder().encode("789012"),
        }),
      cancel: vi.fn().mockResolvedValue(undefined),
    };
    const text = vi
      .fn()
      .mockRejectedValue(new Error("text() must not be called"));
    const response = {
      ok: false,
      status: 413,
      statusText: "Payload Too Large",
      body: { getReader: () => reader },
      text,
    };

    const result = await validateHttpResponse(response, "upload data", 502, {
      maxErrorBodyBytes: 10,
    });

    const pd = expectErr(result);
    expect(pd.detail).toContain("1234567890… [truncated]");
    expect(text).not.toHaveBeenCalled();
    expect(reader.cancel).toHaveBeenCalledOnce();
  });

  it("should not truncate a streamed body exactly at the limit", async () => {
    const reader = {
      read: vi
        .fn()
        .mockResolvedValueOnce({
          done: false,
          value: new TextEncoder().encode("1234567890"),
        })
        .mockResolvedValueOnce({ done: true }),
      cancel: vi.fn().mockResolvedValue(undefined),
    };
    const text = vi
      .fn()
      .mockRejectedValue(new Error("text() must not be called"));
    const response = {
      ok: false,
      status: 413,
      statusText: "Payload Too Large",
      body: { getReader: () => reader },
      text,
    };

    const result = await validateHttpResponse(response, "upload data", 502, {
      maxErrorBodyBytes: 10,
    });

    const pd = expectErr(result);
    expect(pd.detail).toContain("1234567890");
    expect(pd.detail).not.toContain("[truncated]");
    expect(text).not.toHaveBeenCalled();
    expect(reader.cancel).not.toHaveBeenCalled();
  });

  it("should truncate streamed UTF-8 text at a complete character boundary", async () => {
    const reader = {
      read: vi.fn().mockResolvedValueOnce({
        done: false,
        value: new TextEncoder().encode("A🙂Z"),
      }),
      cancel: vi.fn().mockResolvedValue(undefined),
    };
    const response = {
      ok: false,
      status: 413,
      statusText: "Payload Too Large",
      body: { getReader: () => reader },
      text: vi.fn(),
    };

    const result = await validateHttpResponse(response, "upload data", 502, {
      maxErrorBodyBytes: 2,
    });

    const pd = expectErr(result);
    expect(pd.detail).toContain("A… [truncated]");
    expect(pd.detail).not.toContain("\uFFFD");
    expect(reader.cancel).toHaveBeenCalledOnce();
  });

  it("should use the status parameter's default (502) when reading the body fails", async () => {
    const response = {
      ok: false,
      status: 404,
      statusText: "Not Found",
      text: vi.fn().mockRejectedValue(new Error("stream errored")),
    };

    const result = await validateHttpResponse(response, "fetch schema", 502, {
      allowTextFallback: true,
    });

    const pd = expectErr(result);
    expect(pd.status).toBe(502);
  });

  it("should use an overridden status parameter when reading the body fails", async () => {
    const response = {
      ok: false,
      status: 404,
      statusText: "Not Found",
      text: vi.fn().mockRejectedValue(new Error("stream errored")),
    };

    const result = await validateHttpResponse(response, "fetch schema", 400, {
      allowTextFallback: true,
    });

    const pd = expectErr(result);
    expect(pd.status).toBe(400);
  });

  it("should accept a plain object literal without requiring instanceof Response", async () => {
    const response = {
      ok: true,
      status: 200,
      statusText: "OK",
      text: async () => "",
    };

    const result = await validateHttpResponse(response, "submit mapping");
    expectOk(result);
  });

  it("returns an Err instead of throwing for an invalid byte limit", async () => {
    const response = {
      ok: false,
      status: 404,
      statusText: "Not Found",
      text: vi.fn(),
    };

    let result!: ReturnType<typeof validateHttpResponse>;
    expect(
      () =>
        (result = validateHttpResponse(response, "fetch schema", 502, {
          maxErrorBodyBytes: 0,
        })),
    ).not.toThrow();

    const problem = expectErr(await result);
    expect(problem.status).toBe(502);
    expect(problem.detail).toContain(
      "maxErrorBodyBytes must be a positive safe integer",
    );
    expect(response.text).not.toHaveBeenCalled();
  });

  it("returns an Err for an invalid byte limit even when the response is OK", async () => {
    const response = {
      ok: true,
      status: 200,
      statusText: "OK",
      text: vi.fn(),
    };

    const problem = expectErr(
      await validateHttpResponse(response, "fetch schema", 502, {
        maxErrorBodyBytes: -1,
      }),
    );

    expect(problem.status).toBe(502);
    expect(problem.detail).toContain(
      "maxErrorBodyBytes must be a positive safe integer",
    );
  });

  it("cancels the reader when reading the error body fails", async () => {
    const reader = {
      read: vi
        .fn()
        .mockResolvedValueOnce({
          done: false,
          value: new TextEncoder().encode("partial"),
        })
        .mockRejectedValueOnce(new Error("stream errored")),
      cancel: vi.fn().mockResolvedValue(undefined),
    };
    const response = {
      ok: false,
      status: 404,
      statusText: "Not Found",
      body: { getReader: () => reader },
      text: vi.fn(),
    };

    const problem = expectErr(
      await validateHttpResponse(response, "fetch schema"),
    );

    expect(problem.status).toBe(502);
    expect(problem.detail).toContain("stream errored");
    expect(reader.cancel).toHaveBeenCalledOnce();
    expect(response.text).not.toHaveBeenCalled();
  });

  it("cancels the reader when decoding the error body fails", async () => {
    const reader = {
      read: vi
        .fn()
        .mockResolvedValueOnce({
          done: false,
          value: new Uint8Array([0xff]),
        })
        .mockResolvedValue({ done: true }),
      cancel: vi.fn().mockResolvedValue(undefined),
    };
    const response = {
      ok: false,
      status: 404,
      statusText: "Not Found",
      body: { getReader: () => reader },
      text: vi.fn(),
    };

    const problem = expectErr(
      await validateHttpResponse(response, "fetch schema"),
    );

    expect(problem.status).toBe(502);
    expect(reader.cancel).toHaveBeenCalledOnce();
    expect(response.text).not.toHaveBeenCalled();
  });

  it("does not emit a replacement character when the stream ends at the byte limit mid-character", async () => {
    const emoji = new TextEncoder().encode("🙂");
    const reader = {
      read: vi
        .fn()
        .mockResolvedValueOnce({
          done: false,
          value: new TextEncoder().encode("A"),
        })
        .mockResolvedValueOnce({ done: false, value: emoji.subarray(0, 2) })
        .mockResolvedValue({ done: true }),
      cancel: vi.fn().mockResolvedValue(undefined),
    };
    const response = {
      ok: false,
      status: 413,
      statusText: "Payload Too Large",
      body: { getReader: () => reader },
      text: vi.fn(),
    };

    const problem = expectErr(
      await validateHttpResponse(response, "upload data", 502, {
        maxErrorBodyBytes: 3,
      }),
    );

    expect(problem.detail).toBe(
      "Failed to upload data: 413 Payload Too Large - A",
    );
    expect(problem.detail).not.toContain("\uFFFD");
    expect(reader.cancel).not.toHaveBeenCalled();
  });

  it("treats a chunk without a value as a protocol error and cancels the reader", async () => {
    const reader = {
      read: vi
        .fn()
        .mockResolvedValueOnce({ done: false, value: undefined })
        .mockResolvedValue({ done: true }),
      cancel: vi.fn().mockResolvedValue(undefined),
    };
    const response = {
      ok: false,
      status: 404,
      statusText: "Not Found",
      body: { getReader: () => reader },
      text: vi.fn(),
    };

    const problem = expectErr(
      await validateHttpResponse(response, "fetch schema"),
    );

    expect(problem.status).toBe(502);
    expect(reader.read).toHaveBeenCalledOnce();
    expect(reader.cancel).toHaveBeenCalledOnce();
  });

  it("settles after repeated empty chunks instead of looping forever", async () => {
    const empty = new Uint8Array();
    let reads = 0;
    const reader = {
      read: vi.fn(async () =>
        reads++ < 64 ? { done: false, value: empty } : { done: true },
      ),
      cancel: vi.fn().mockResolvedValue(undefined),
    };
    const response = {
      ok: false,
      status: 404,
      statusText: "Not Found",
      body: { getReader: () => reader },
      text: vi.fn(),
    };

    const problem = expectErr(
      await validateHttpResponse(response, "fetch schema"),
    );

    expect(problem.status).toBe(502);
    expect(reader.read.mock.calls.length).toBeLessThan(1000);
    expect(reader.cancel).toHaveBeenCalledOnce();
  });

  it("does not read a text-only body unless text fallback is enabled", async () => {
    const response = {
      ok: false,
      status: 404,
      statusText: "Not Found",
      text: vi.fn().mockResolvedValue("workspace missing"),
    };

    const problem = expectErr(
      await validateHttpResponse(response, "fetch schema"),
    );

    expect(response.text).not.toHaveBeenCalled();
    expect(problem.detail).not.toContain("workspace missing");
    expect(problem.detail).toContain("404 Not Found");
  });

  it("releases the reader lock after reading a streamed body to completion", async () => {
    const reader = {
      read: vi
        .fn()
        .mockResolvedValueOnce({
          done: false,
          value: new TextEncoder().encode("done"),
        })
        .mockResolvedValue({ done: true }),
      cancel: vi.fn().mockResolvedValue(undefined),
      releaseLock: vi.fn(),
    };
    const response = {
      ok: false,
      status: 404,
      statusText: "Not Found",
      body: { getReader: () => reader },
      text: vi.fn(),
    };

    expectErr(await validateHttpResponse(response, "fetch schema"));

    expect(reader.releaseLock).toHaveBeenCalledOnce();
    expect(reader.cancel).not.toHaveBeenCalled();
  });

  it("releases the reader lock after a failed read", async () => {
    const reader = {
      read: vi.fn().mockRejectedValue(new Error("stream errored")),
      cancel: vi.fn().mockResolvedValue(undefined),
      releaseLock: vi.fn(),
    };
    const response = {
      ok: false,
      status: 404,
      statusText: "Not Found",
      body: { getReader: () => reader },
      text: vi.fn(),
    };

    expectErr(await validateHttpResponse(response, "fetch schema"));

    expect(reader.cancel).toHaveBeenCalledOnce();
    expect(reader.releaseLock).toHaveBeenCalledOnce();
  });

  it("truncates a text-only body when text fallback is explicitly enabled", async () => {
    const response = {
      ok: false,
      status: 413,
      statusText: "Payload Too Large",
      text: vi.fn().mockResolvedValue("0123456789abcdef"),
    };

    const problem = expectErr(
      await validateHttpResponse(response, "upload data", 502, {
        allowTextFallback: true,
        maxErrorBodyBytes: 10,
      }),
    );

    expect(response.text).toHaveBeenCalledOnce();
    expect(problem.detail).toContain("0123456789… [truncated]");
    expect(problem.detail).not.toContain("abcdef");
  });

  it("falls back to the registered title when statusText is only control characters", async () => {
    const response = {
      ok: false,
      status: 404,
      statusText: "\u0007",
      text: vi.fn().mockResolvedValue(""),
    };

    const problem = expectErr(
      await validateHttpResponse(response, "fetch schema", 502, {
        allowTextFallback: true,
      }),
    );

    expect(problem.title).toBe("Not Found");
    expect(problem.detail).toBe("Failed to fetch schema: 404 Not Found");
  });

  it("removes control characters and redacts secrets from upstream detail", async () => {
    const response = {
      ok: false,
      status: 400,
      statusText: "Bad\u001bRequest",
      text: vi
        .fn()
        .mockResolvedValue(
          "denied\u0007 for api_key=sk_live_1234567890abcdef\nnext line",
        ),
    };

    const problem = expectErr(
      await validateHttpResponse(response, "fetch data", 502, {
        allowTextFallback: true,
      }),
    );

    expect(problem.title).toBe("BadRequest");
    expect(problem.detail).not.toContain("\u0007");
    expect(problem.detail).not.toContain("sk_live_1234567890abcdef");
    expect(problem.detail).toContain("\nnext line");
  });

  it("carries retry-after and rate-limit metadata from a Jira-style 429", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2025-10-08T14:59:00Z"));
    try {
      const response = {
        ok: false,
        status: 429,
        statusText: "Too Many Requests",
        headers: headerBag({
          "Retry-After": "1",
          "RateLimit-Reason": "jira-burst-based",
          "X-RateLimit-Remaining": "0",
          "X-RateLimit-Reset": "2025-10-08T15:00:00Z",
        }),
        text: vi.fn().mockResolvedValue("slow down"),
      };

      const problem = expectErr(
        await validateHttpResponse(response, "read issue", 502, {
          allowTextFallback: true,
        }),
      );

      expect(problem.status).toBe(429);
      expect(problem.retryAfter).toBe(1);
      expect(problem.rateLimit).toEqual({
        reason: "jira-burst-based",
        remaining: 0,
        resetAfterSeconds: 60,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("carries retry-after and rate-limit metadata from a Confluence-style 429", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2025-10-08T14:59:00Z"));
    try {
      const response = {
        ok: false,
        status: 429,
        statusText: "Too Many Requests",
        headers: headerBag({
          "Retry-After": "1847",
          "RateLimit-Reason": "confluence-quota-global-based",
          "X-RateLimit-Limit": "100",
          "X-RateLimit-Remaining": "0",
          "X-RateLimit-Reset": "2025-10-08T15:00:00Z",
        }),
        text: vi.fn().mockResolvedValue("quota exhausted"),
      };

      const problem = expectErr(
        await validateHttpResponse(response, "read page", 502, {
          allowTextFallback: true,
        }),
      );

      expect(problem.status).toBe(429);
      expect(problem.retryAfter).toBe(1847);
      expect(problem.rateLimit).toEqual({
        reason: "confluence-quota-global-based",
        limit: 100,
        remaining: 0,
        resetAfterSeconds: 60,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("normalises an HTTP-date Retry-After to an ISO timestamp", async () => {
    const response = {
      ok: false,
      status: 429,
      statusText: "Too Many Requests",
      headers: headerBag({
        "Retry-After": "Wed, 08 Oct 2025 15:00:00 GMT",
      }),
      text: vi.fn().mockResolvedValue("slow down"),
    };

    const problem = expectErr(
      await validateHttpResponse(response, "read issue", 502, {
        allowTextFallback: true,
      }),
    );

    expect(problem.retryAfter).toBe("2025-10-08T15:00:00.000Z");
  });

  it("derives retry-after from a Forge epoch-second reset header", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2025-10-08T14:58:00Z"));
    try {
      const response = {
        ok: false,
        status: 429,
        statusText: "Too Many Requests",
        headers: headerBag({
          "X-Ratelimit-Limit": "20",
          "X-Ratelimit-Remaining": "0",
          "X-Ratelimit-Reset": "1759935600",
        }),
        text: vi.fn().mockResolvedValue("throttled"),
      };

      const problem = expectErr(
        await validateHttpResponse(response, "invoke trigger", 502, {
          allowTextFallback: true,
        }),
      );

      expect(problem.retryAfter).toBe(120);
      expect(problem.rateLimit).toEqual({
        limit: 20,
        remaining: 0,
        resetAfterSeconds: 120,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps retry metadata when reading a 429 body fails", async () => {
    const response = {
      ok: false,
      status: 429,
      statusText: "Too Many Requests",
      headers: headerBag({ "Retry-After": "30" }),
      text: vi.fn().mockRejectedValue(new Error("stream errored")),
    };

    const problem = expectErr(
      await validateHttpResponse(response, "read issue", 502, {
        allowTextFallback: true,
      }),
    );

    expect(problem.status).toBe(502);
    expect(problem.retryAfter).toBe(30);
  });

  it("omits retry metadata when no relevant headers are present", async () => {
    const response = {
      ok: false,
      status: 429,
      statusText: "Too Many Requests",
      headers: headerBag({ "Content-Type": "text/plain" }),
      text: vi.fn().mockResolvedValue("slow down"),
    };

    const problem = expectErr(
      await validateHttpResponse(response, "read issue", 502, {
        allowTextFallback: true,
      }),
    );

    expect(problem).not.toHaveProperty("retryAfter");
    expect(problem).not.toHaveProperty("rateLimit");
  });

  it("ignores invalid Retry-After values instead of treating them as dates", async () => {
    for (const retryAfter of ["soon", "1.5"]) {
      const response = {
        ok: false,
        status: 429,
        statusText: "Too Many Requests",
        headers: headerBag({ "Retry-After": retryAfter }),
        text: vi.fn().mockResolvedValue("slow down"),
      };

      const problem = expectErr(
        await validateHttpResponse(response, "read issue", 502, {
          allowTextFallback: true,
        }),
      );

      expect(problem).not.toHaveProperty("retryAfter");
    }
  });
});

// Valid Unicode scalar values deliberately include 1-, 2-, 3-, and 4-byte UTF-8.
const unicodeBody = fc
  .array(
    fc.oneof(
      fc.constantFrom("A", "é", "中", "🙂", "\u0000", "\uFEFF"),
      fc
        .oneof(
          fc.integer({ min: 0, max: 0xd7ff }),
          fc.integer({ min: 0xe000, max: 0x10ffff }),
        )
        .map((codePoint) => String.fromCodePoint(codePoint)),
    ),
    { maxLength: 32 },
  )
  .map((characters) => characters.join(""));

const boundedBody = unicodeBody.chain((body) => {
  const bytes = new TextEncoder().encode(body);
  return fc.record({
    body: fc.constant(body),
    limit: fc.oneof(
      fc.integer({ min: 1, max: bytes.length + 2 }),
      fc.constant(Math.max(1, bytes.length)),
      fc.constant(Math.max(1, bytes.length - 1)),
    ),
    // Duplicate cuts create empty chunks; byte offsets can split a character.
    cuts: fc.array(fc.integer({ min: 0, max: bytes.length }), {
      maxLength: 12,
    }),
  });
});

function streamResponse(chunks: Uint8Array[]) {
  let index = 0;
  const reader = {
    read: async () =>
      index < chunks.length
        ? { done: false, value: chunks[index++] }
        : { done: true },
    cancel: vi.fn(async () => {}),
  };
  const response = {
    ok: false,
    status: 413,
    statusText: "Payload Too Large",
    body: { getReader: () => reader },
    text: vi.fn(async () => {
      throw new Error("Streaming must not fall back to text()");
    }),
  };
  return { response, reader };
}

// Specification oracle: choose among complete-character prefixes, rather than
// reproducing the reader's incremental decoding and byte-accounting algorithm.
function expectedBody(body: string, limit: number) {
  const characters = Array.from(body);
  const prefixes = Array.from({ length: characters.length + 1 }, (_, length) =>
    characters.slice(0, length).join(""),
  );
  const prefix = prefixes
    .reverse()
    .find((candidate) => new TextEncoder().encode(candidate).length <= limit);
  return prefix === body ? body : `${prefix}… [truncated]`;
}

// The package removes C0/C1 controls except newline and tab from emitted detail.
// Spell that rule out here rather than calling the implementation under test.
function expectedSanitised(body: string): string {
  return Array.from(body)
    .filter((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return (
        codePoint === 0x09 ||
        codePoint === 0x0a ||
        !(
          (codePoint >= 0x00 && codePoint <= 0x1f) ||
          (codePoint >= 0x7f && codePoint <= 0x9f)
        )
      );
    })
    .join("");
}

// Bounded-body properties exercise byte boundaries, not the redaction policy.
// Skip the rare generated body that happens to contain a credential shape.
const redactionTrigger =
  /(authorization|cookie|password|passwd|pwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|session[_-]?token|private[_-]?key|bearer|basic|:\/\/|-----BEGIN|gh[pousr]_|github_pat_|xox[baprs]-|sk-|sk_live_|rk_live_|AIza|eyJ)/i;

const detailBase = "Failed to upload data: 413 Payload Too Large";
function expectedDetail(bodyText: string): string {
  return bodyText ? `${detailBase} - ${bodyText}` : detailBase;
}

describe("bounded error-body properties", () => {
  it("does not truncate at the exact limit when only empty chunks follow", async () => {
    const { response, reader } = streamResponse([
      new TextEncoder().encode("A"),
      new Uint8Array(),
      new Uint8Array(),
    ]);
    const problem = expectErr(
      await validateHttpResponse(response, "upload data", 502, {
        maxErrorBodyBytes: 1,
      }),
    );
    expect(problem.detail).toBe(expectedDetail("A"));
    expect(reader.cancel).not.toHaveBeenCalled();
  });

  it("retains exactly the complete-character prefix within the byte budget for text wrappers", async () => {
    await fc.assert(
      fc.asyncProperty(boundedBody, async ({ body, limit }) => {
        fc.pre(!redactionTrigger.test(body));
        const response = {
          ok: false,
          status: 413,
          statusText: "Payload Too Large",
          text: async () => body,
        };
        const problem = expectErr(
          await validateHttpResponse(response, "upload data", 502, {
            allowTextFallback: true,
            maxErrorBodyBytes: limit,
          }),
        );
        expect(problem.detail).toBe(
          expectedDetail(expectedSanitised(expectedBody(body, limit))),
        );
      }),
      { numRuns: 100 },
    );
  });

  it("preserves bounded detail across byte chunking and empty chunks", async () => {
    await fc.assert(
      fc.asyncProperty(boundedBody, async ({ body, limit, cuts }) => {
        fc.pre(!redactionTrigger.test(body));
        const bytes = new TextEncoder().encode(body);
        const offsets = [0, ...[...cuts].sort((a, b) => a - b), bytes.length];
        const partitioned = offsets
          .slice(1)
          .map((end, index) => bytes.slice(offsets[index], end));
        // Always exercise empty chunks, including after the final body byte.
        const chunkings = [
          [bytes],
          [new Uint8Array(), ...partitioned, new Uint8Array()],
        ];
        for (const chunks of chunkings) {
          const { response, reader } = streamResponse(chunks);
          const problem = expectErr(
            await validateHttpResponse(response, "upload data", 502, {
              maxErrorBodyBytes: limit,
            }),
          );
          // TextDecoder consumes an initial UTF-8 BOM, like fetch Response.text().
          // The byte budget still applies to the original bytes, including BOM.
          const decodedPrefix = expectedBody(body, limit).replace(
            /^\uFEFF/,
            "",
          );
          expect(problem.detail).toBe(
            expectedDetail(expectedSanitised(decodedPrefix)),
          );
          expect(response.text).not.toHaveBeenCalled();
          expect(reader.cancel).toHaveBeenCalledTimes(
            bytes.length > limit ? 1 : 0,
          );
        }
      }),
      { numRuns: 100 },
    );
  });
});
