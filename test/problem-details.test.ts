/**
 * Problem Details and standard error helper tests
 *
 * These tests specify the library's RFC 9457 Problem Details response shape and
 * shell exit-code mapping used by Forge and remote-agent helpers.
 *
 * @see {@link https://datatracker.ietf.org/doc/html/rfc9457|RFC 9457 Problem Details for HTTP APIs}
 * @see {@link https://nodejs.org/api/process.html#exit-codes|Node.js process exit codes}
 */

import * as fc from "fast-check";
import { Err } from "neverthrow";
import { describe, expect, it, vi } from "vitest";
import {
  createStandardErrorRegistry,
  isProblemDetails,
  isProblemDetailsWithCode,
  type ProblemDetails,
  type ProblemDiagnostics,
  problemDetails,
  problemResult,
  ShellExitCodes,
  StandardError,
  toErrorMessage,
  toProblemDetails,
} from "../src/errors";
import { expectErr } from "../src/testing";

describe("StandardError", () => {
  describe("constructor", () => {
    it("should create a StandardError with status and title", () => {
      const error = new StandardError(400, "Bad Request");
      expect(error.status).toBe(400);
      expect(error.title).toBe("Bad Request");
    });

    it("should handle different status codes", () => {
      const error404 = new StandardError(404, "Not Found");
      const error500 = new StandardError(500, "Internal Server Error");

      expect(error404.status).toBe(404);
      expect(error404.title).toBe("Not Found");
      expect(error500.status).toBe(500);
      expect(error500.title).toBe("Internal Server Error");
    });
  });

  describe("type getter", () => {
    it("should generate correct URI for status code", () => {
      const error = new StandardError(404, "Not Found");
      expect(error.type).toBe("https://httpstatuses.io/404");
    });

    it("should generate correct URI for different status codes", () => {
      const error400 = new StandardError(400, "Bad Request");
      const error500 = new StandardError(500, "Internal Server Error");

      expect(error400.type).toBe("https://httpstatuses.io/400");
      expect(error500.type).toBe("https://httpstatuses.io/500");
    });
  });

  describe("error() method", () => {
    it("should create ProblemDetails with all required fields", () => {
      const error = new StandardError(404, "Not Found");

      const problemDetails = expectErr(error.error("Resource not found"));
      expect(problemDetails).toHaveProperty("type");
      expect(problemDetails).toHaveProperty("title");
      expect(problemDetails).toHaveProperty("status");
      expect(problemDetails).toHaveProperty("detail");
      expect(problemDetails).toHaveProperty("timestamp");
    });

    it("should populate ProblemDetails correctly with message only", () => {
      const error = new StandardError(404, "Not Found");

      const problemDetails = expectErr(error.error("Resource not found"));
      expect(problemDetails.type).toBe("https://httpstatuses.io/404");
      expect(problemDetails.title).toBe("Not Found");
      expect(problemDetails.status).toBe(404);
      expect(problemDetails.detail).toBe("Resource not found");
      expect(problemDetails.instance).toBeUndefined();
    });

    it("should generate ISO timestamp when not provided", () => {
      const error = new StandardError(500, "Internal Server Error");

      const problemDetails = expectErr(error.error("Something went wrong"));
      expect(problemDetails.timestamp).toBeDefined();
      expect(typeof problemDetails.timestamp).toBe("string");
      expect(() => new Date(problemDetails.timestamp)).not.toThrow();
    });

    it("should use provided timestamp when given", () => {
      const error = new StandardError(400, "Bad Request");
      const customTimestamp = "2024-01-15T10:30:00.000Z";

      const problemDetails = expectErr(
        error.error("Invalid input", { timestamp: customTimestamp }),
      );
      expect(problemDetails.timestamp).toBe(customTimestamp);
    });

    it("should preserve caller-supplied timestamps without parsing them", () => {
      const error = new StandardError(400, "Bad Request");
      const callerTimestamp = "upstream-clock-unavailable";

      const problemDetails = expectErr(
        error.error("Invalid input", { timestamp: callerTimestamp }),
      );
      expect(problemDetails.timestamp).toBe(callerTimestamp);
    });

    it("records an instance URI as instance and generates a timestamp", () => {
      const error = new StandardError(404, "Not Found");
      const instance = "https://api.example.com/users/123";

      const problemDetails = expectErr(
        error.error("User not found", { instance }),
      );
      expect(problemDetails.instance).toBe(instance);
      expect(problemDetails.timestamp).not.toBe(instance);
      expect(problemDetails.timestamp).toBe(
        new Date(problemDetails.timestamp).toISOString(),
      );
    });

    it("should handle all options provided", () => {
      const error = new StandardError(403, "Forbidden");
      const timestamp = "2024-02-14T12:00:00.000Z";
      const instance = "https://api.example.com/resource";

      const problemDetails = expectErr(
        error.error("Access denied", { timestamp, instance }),
      );
      expect(problemDetails.type).toBe("https://httpstatuses.io/403");
      expect(problemDetails.title).toBe("Forbidden");
      expect(problemDetails.status).toBe(403);
      expect(problemDetails.detail).toBe("Access denied");
      expect(problemDetails.timestamp).toBe(timestamp);
      expect(problemDetails.instance).toBe(instance);
    });

    it("should handle empty message", () => {
      const error = new StandardError(500, "Internal Server Error");

      const problemDetails = expectErr(error.error(""));
      expect(problemDetails.detail).toBe("");
    });
  });

  describe("static add() method", () => {
    it.each([404, 500])(
      "rejects replacing the built-in status %i",
      (status) => {
        const original = StandardError.getOrDefault(status);

        expect(() => StandardError.add(status, "Poisoned")).toThrow(
          /built-in/i,
        );
        expect(StandardError.getOrDefault(status)).toBe(original);
        expect(StandardError.getOrDefault(status).title).toBe(original.title);
      },
    );

    it("registers an app-specific status for the process when called explicitly", async () => {
      // A fresh module graph keeps the explicit opt-in from leaking into the
      // shared registry used by the rest of this suite.
      vi.resetModules();
      const { StandardError: FreshStandardError } = await import(
        "../src/problem-details"
      );

      FreshStandardError.add(599, "Upstream Failure");

      expect(FreshStandardError.getOrDefault(599).status).toBe(599);
      expect(FreshStandardError.getOrDefault(599).title).toBe(
        "Upstream Failure",
      );
    });

    it("should isolate the registry from mutations to a types snapshot", () => {
      expect(Object.isFrozen(StandardError.types.get(404))).toBe(true);

      const snapshot = StandardError.types as Map<number, StandardError>;
      const original404 = snapshot.get(404);
      const original500 = snapshot.get(500);

      try {
        snapshot.delete(500);
        snapshot.set(404, new StandardError(503, "Poisoned registry"));

        expect(StandardError.getOrDefault(404).status).toBe(404);
        expect(StandardError.getOrDefault(404).title).toBe("Not Found");
        expect(StandardError.getOrDefault(500).status).toBe(500);
      } finally {
        if (original404) {
          snapshot.set(404, original404);
        }
        if (original500) {
          snapshot.set(500, original500);
        }
      }
    });
  });

  describe("createStandardErrorRegistry", () => {
    it("starts from the built-in IANA registrations", () => {
      const registry = createStandardErrorRegistry();

      expect(registry.getOrDefault(404).title).toBe("Not Found");
      expect(registry.getOrDefault(418).status).toBe(500);
      expect(registry.types.has(418)).toBe(false);
    });

    it("registers app-specific statuses without changing the shared defaults", () => {
      const registry = createStandardErrorRegistry();
      registry.add(599, "Upstream Failure");

      expect(registry.getOrDefault(599).status).toBe(599);
      expect(registry.getOrDefault(599).title).toBe("Upstream Failure");
      expect(StandardError.getOrDefault(599).status).toBe(500);
      expect(StandardError.types.has(599)).toBe(false);
    });

    it("returns a fresh registry on every call", () => {
      const first = createStandardErrorRegistry();
      const second = createStandardErrorRegistry();
      first.add(598, "Network Read Timeout");

      expect(first.types.has(598)).toBe(true);
      expect(second.types.has(598)).toBe(false);
      expect(StandardError.types.has(598)).toBe(false);
    });

    it("can replace a built-in title only inside the isolated registry", () => {
      const registry = createStandardErrorRegistry();
      registry.add(404, "Missing");

      expect(registry.getOrDefault(404).title).toBe("Missing");
      expect(StandardError.getOrDefault(404).title).toBe("Not Found");
    });

    it("injects an isolated registry into a shared lookup", () => {
      const registry = createStandardErrorRegistry();
      registry.add(599, "Upstream Failure");

      expect(StandardError.getOrDefault(599, registry).title).toBe(
        "Upstream Failure",
      );
      expect(StandardError.getOrDefault(599).title).toBe(
        "Internal Server Error",
      );
    });

    it("should create StandardError instances in the map", () => {
      const registry = createStandardErrorRegistry();
      registry.add(9999, "Test Error");

      const retrieved = registry.types.get(9999);
      expect(retrieved).toBeInstanceOf(StandardError);
      expect(retrieved?.status).toBe(9999);
      expect(retrieved?.title).toBe("Test Error");
    });

    it("should overwrite an app-specific error type with the same status", () => {
      const registry = createStandardErrorRegistry();
      registry.add(9999, "Original");
      const sizeAfterFirst = registry.types.size;
      registry.add(9999, "Updated");

      expect(registry.getOrDefault(9999).title).toBe("Updated");
      expect(registry.types.size).toBe(sizeAfterFirst);
    });
  });

  describe("pre-registered error types", () => {
    it("should have at least 5 pre-registered error types", () => {
      // Verify the pre-registered ones exist
      const preRegisteredStatuses = [404, 415, 416, 500, 507];
      const allRegistered = preRegisteredStatuses.every((status) =>
        StandardError.types.has(status),
      );

      expect(allRegistered).toBe(true);
    });

    it("should pre-register every IANA-assigned 4xx and 5xx status code", () => {
      // https://www.iana.org/assignments/http-status-codes/
      const ianaAssignedStatuses = [
        400, 401, 402, 403, 404, 405, 406, 407, 408, 409, 410, 411, 412, 413,
        414, 415, 416, 417, 421, 422, 423, 424, 425, 426, 428, 429, 431, 451,
        500, 501, 502, 503, 504, 505, 506, 507, 508, 510, 511,
      ];

      for (const status of ianaAssignedStatuses) {
        expect(StandardError.types.has(status)).toBe(true);
      }
    });

    it("should not pre-register 418, which IANA reserves as unused", () => {
      // RFC 9110 §15.5.19 defines no semantics for 418 and marks it
      // "(Unused)" in the IANA registry, so it stays a good example of an
      // unregistered code that falls back to 500 via getOrDefault().
      expect(StandardError.types.has(418)).toBe(false);
    });
  });

  describe("static getOrDefault() method", () => {
    it("should return the registered error type when it exists", () => {
      const error = StandardError.getOrDefault(404);
      expect(error.status).toBe(404);
      expect(error.title).toBe("Not Found");
    });

    it("should return 500 Internal Server Error for unknown status codes", () => {
      const error = StandardError.getOrDefault(418);
      expect(error.status).toBe(500);
      expect(error.title).toBe("Internal Server Error");
    });

    it("should return registered error for any pre-registered status", () => {
      const statuses = [404, 415, 416, 500, 507];
      statuses.forEach((status) => {
        const error = StandardError.getOrDefault(status);
        expect(error.status).toBe(status);
      });
    });

    it("should never return undefined", () => {
      const error1 = StandardError.getOrDefault(999);
      const error2 = StandardError.getOrDefault(123);
      const error3 = StandardError.getOrDefault(-1);

      expect(error1).toBeDefined();
      expect(error2).toBeDefined();
      expect(error3).toBeDefined();
    });

    it("should allow creating error objects from getOrDefault result", () => {
      const error = StandardError.getOrDefault(418);

      const problemDetails = expectErr(error.error("Teapot error"));
      expect(problemDetails.status).toBe(500);
      expect(problemDetails.title).toBe("Internal Server Error");
      expect(problemDetails.detail).toBe("Teapot error");
    });

    it("should handle custom registered error types through an isolated registry", () => {
      const registry = createStandardErrorRegistry();
      registry.add(8888, "Custom Error");
      const error = StandardError.getOrDefault(8888, registry);

      expect(error.status).toBe(8888);
      expect(error.title).toBe("Custom Error");
    });

    it("should still default to 500 for unregistered codes even after adding custom ones", () => {
      const registry = createStandardErrorRegistry();
      registry.add(7777, "Another Custom");
      const error = StandardError.getOrDefault(6666, registry);

      expect(error.status).toBe(500);
      expect(error.title).toBe("Internal Server Error");
    });
  });

  describe("usage patterns", () => {
    it("should allow retrieving and using pre-registered errors", () => {
      const notFoundError = StandardError.types.get(404);
      if (!notFoundError) throw new Error("expected 404 to be pre-registered");

      const problemDetails = expectErr(
        notFoundError.error("manifest.yml not found"),
      );
      expect(problemDetails.status).toBe(404);
      expect(problemDetails.title).toBe("Not Found");
      expect(problemDetails.detail).toBe("manifest.yml not found");
    });

    it("should support creating error from types map with all parameters", () => {
      const serverError = StandardError.types.get(500);
      if (!serverError) throw new Error("expected 500 to be pre-registered");

      const timestamp = "2024-02-14T14:00:00.000Z";
      const instance = "https://api.example.com/endpoint";

      const problemDetails = expectErr(
        serverError.error("Unexpected error occurred", {
          timestamp,
          instance,
        }),
      );
      expect(problemDetails.status).toBe(500);
      expect(problemDetails.timestamp).toBe(timestamp);
      expect(problemDetails.instance).toBe(instance);
    });

    it("should handle multiple errors from same type", () => {
      const badRequestError = StandardError.types.get(415);
      if (!badRequestError) {
        throw new Error("expected 415 to be pre-registered");
      }

      // .match() also works as a value-extracting expression, not just a
      // side-effecting call — useful when a later assertion needs the value.
      let problemDetails = expectErr(
        badRequestError.error("Invalid YAML format"),
      );
      expect(problemDetails.detail).toBe("Invalid YAML format");
      const status1 = problemDetails.status;

      problemDetails = expectErr(
        badRequestError.error("Invalid manifest structure"),
      );
      expect(problemDetails.detail).toBe("Invalid manifest structure");
      const status2 = problemDetails.status;

      expect(status1).toBe(status2);
    });
  });

  describe("ProblemDetails interface compliance", () => {
    it("should return object matching ProblemDetails interface", () => {
      const error = new StandardError(404, "Not Found");

      const problemDetails = expectErr(
        error.error("Resource not found", {
          timestamp: "2024-01-01T00:00:00.000Z",
          instance: "https://example.com/resource/1",
        }),
      );
      expect(problemDetails.type).toBe("https://httpstatuses.io/404");
      expect(problemDetails.title).toBe("Not Found");
      expect(problemDetails.status).toBe(404);
      expect(problemDetails.detail).toBe("Resource not found");
      expect(problemDetails.timestamp).toBe("2024-01-01T00:00:00.000Z");
      expect(problemDetails.instance).toBe("https://example.com/resource/1");
    });

    it("should have correct types for all required fields", () => {
      const error = new StandardError(500, "Internal Server Error");

      const problemDetails = expectErr(error.error("Error message"));
      expect(typeof problemDetails.type).toBe("string");
      expect(typeof problemDetails.title).toBe("string");
      expect(typeof problemDetails.status).toBe("number");
      expect(typeof problemDetails.detail).toBe("string");
      expect(typeof problemDetails.timestamp).toBe("string");
    });
  });

  describe("toExitCode() method", () => {
    it("should return 0 for 2xx success statuses", () => {
      expect(StandardError.toExitCode(200)).toBe(0);
      expect(StandardError.toExitCode(201)).toBe(0);
      expect(StandardError.toExitCode(204)).toBe(0);
      expect(StandardError.toExitCode(299)).toBe(0);
    });

    it("should return 1 for 4xx client errors", () => {
      expect(StandardError.toExitCode(400)).toBe(1);
      expect(StandardError.toExitCode(404)).toBe(1);
      expect(StandardError.toExitCode(415)).toBe(1);
      expect(StandardError.toExitCode(416)).toBe(1);
      expect(StandardError.toExitCode(418)).toBe(1);
      expect(StandardError.toExitCode(499)).toBe(1);
    });

    it("should return 1 for 5xx server errors", () => {
      expect(StandardError.toExitCode(500)).toBe(1);
      expect(StandardError.toExitCode(501)).toBe(1);
      expect(StandardError.toExitCode(507)).toBe(1);
      expect(StandardError.toExitCode(599)).toBe(1);
    });

    it("should throw for redirect statuses", () => {
      expect(() => StandardError.toExitCode(301)).toThrow(RangeError);
      expect(() => StandardError.toExitCode(304)).toThrow(RangeError);
    });

    it("should throw for informational statuses", () => {
      expect(() => StandardError.toExitCode(100)).toThrow(RangeError);
      expect(() => StandardError.toExitCode(103)).toThrow(RangeError);
    });

    it("should throw for values outside the HTTP status range", () => {
      expect(() => StandardError.toExitCode(0)).toThrow(RangeError);
      expect(() => StandardError.toExitCode(99)).toThrow(RangeError);
      expect(() => StandardError.toExitCode(600)).toThrow(RangeError);
      expect(() => StandardError.toExitCode(404.5)).toThrow(RangeError);
      expect(() => StandardError.toExitCode(Number.NaN)).toThrow(RangeError);
    });

    it("should agree with the ShellExitCodes table for success and error", () => {
      expect(ShellExitCodes.get(StandardError.toExitCode(200))).toBe("Success");
      expect(ShellExitCodes.get(StandardError.toExitCode(404))).toBe(
        "Catchall for general errors",
      );
    });
  });

  describe("readonly properties", () => {
    it("should have status and title properties", () => {
      const error = new StandardError(404, "Not Found");

      // Verify properties are set correctly
      expect(error.status).toBe(404);
      expect(error.title).toBe("Not Found");

      // Note: TypeScript's readonly keyword provides compile-time type safety
      // but doesn't make properties truly immutable at runtime. The readonly
      // modifier will prevent accidental mutation in TypeScript code.
      expect(error).toHaveProperty("status", 404);
      expect(error).toHaveProperty("title", "Not Found");
    });
  });

  describe("ShellExitCodes", () => {
    it("should export ShellExitCodes map", () => {
      expect(ShellExitCodes).toBeDefined();
      expect(ShellExitCodes instanceof Map).toBe(true);
    });

    it("should contain standard POSIX exit codes", () => {
      expect(ShellExitCodes.get(0)).toBe("Success");
      expect(ShellExitCodes.get(1)).toBe("Catchall for general errors");
      expect(ShellExitCodes.get(2)).toBe("Misuse of shell builtins");
      expect(ShellExitCodes.get(126)).toBe("Command invoked cannot execute");
      expect(ShellExitCodes.get(127)).toBe("Command not found");
      expect(ShellExitCodes.get(128)).toBe("Invalid argument to exit");
      expect(ShellExitCodes.get(130)).toBe("Script terminated by Control-C");
    });

    it("should have at least 7 exit codes defined", () => {
      expect(ShellExitCodes.size).toBeGreaterThanOrEqual(7);
    });
  });
});

describe("isProblemDetails", () => {
  it("allows reading an optional application-defined integer code", () => {
    const problem: ProblemDetails = { title: "Conflict", code: -32001 };
    const code: number | undefined = problem.code;

    expect(code).toBe(-32001);
    expect(isProblemDetails(problem)).toBe(true);
  });

  it("preserves upstream problems with string codes", () => {
    const upstream = { title: "Upstream error", code: "E_UPSTREAM" };

    expect(isProblemDetails(upstream)).toBe(true);
    expect(toProblemDetails(upstream)).toBe(upstream);
    expect(upstream.code).toBe("E_UPSTREAM");
  });

  it("accepts problems without a code", () => {
    const problem: ProblemDetails = { title: "Not Found" };
    const code: number | undefined = problem.code;

    expect(code).toBeUndefined();
    expect(isProblemDetails(problem)).toBe(true);
  });

  it("should return true for a valid ProblemDetails object", () => {
    const pd: ProblemDetails = {
      type: "https://httpstatuses.io/404",
      title: "Not Found",
      status: 404,
      detail: "Resource not found",
      timestamp: "2024-01-01T00:00:00.000Z",
    };
    expect(isProblemDetails(pd)).toBe(true);
  });

  it("should return true when optional instance field is present", () => {
    const pd: ProblemDetails = {
      type: "https://httpstatuses.io/500",
      title: "Internal Server Error",
      status: 500,
      detail: "Something went wrong",
      timestamp: "2024-01-01T00:00:00.000Z",
      instance: "https://example.com/error/1",
    };
    expect(isProblemDetails(pd)).toBe(true);
  });

  it("should return false for null", () => {
    expect(isProblemDetails(null)).toBe(false);
  });

  it("should return false for undefined", () => {
    expect(isProblemDetails(undefined)).toBe(false);
  });

  it("should return false for a plain string", () => {
    expect(isProblemDetails("error message")).toBe(false);
  });

  it("should return false for a number", () => {
    expect(isProblemDetails(42)).toBe(false);
  });

  it("should return false for an Error instance", () => {
    expect(isProblemDetails(new Error("oops"))).toBe(false);
  });

  it.each([
    ["a status member", Object.assign(new Error("disk full"), { status: 503 })],
    [
      "a type member",
      Object.assign(new Error("upstream failed"), { type: "system" }),
    ],
    [
      "both members",
      Object.assign(new Error("rate limited"), {
        type: "https://example.com/problems/rate-limited",
        status: 429,
      }),
    ],
  ])(
    "rejects an Error carrying %s and preserves its message",
    (_label, error) => {
      expect(isProblemDetails(error)).toBe(false);
      expect(toErrorMessage(error)).toBe(error.message);
      expect(toProblemDetails(error).detail).toBe(error.message);
    },
  );

  it.each([
    ["an inherited member", Object.create({ title: "Inherited" })],
    ["an array carrying a member", Object.assign([], { title: "Array" })],
  ])("rejects %s", (_label, value) => {
    expect(isProblemDetails(value)).toBe(false);
  });

  it("returns false without invoking a getter that would yield a valid member", () => {
    let read = false;
    const candidate = Object.defineProperty({}, "title", {
      enumerable: true,
      get() {
        read = true;
        return "Not Found";
      },
    });

    expect(isProblemDetails(candidate)).toBe(false);
    expect(read).toBe(false);
  });

  it("returns false instead of throwing when a member accessor throws", () => {
    const candidate = Object.defineProperty({}, "detail", {
      get() {
        throw new Error("hostile getter");
      },
    });

    expect(() => isProblemDetails(candidate)).not.toThrow();
    expect(isProblemDetails(candidate)).toBe(false);
  });

  it("returns false instead of throwing when the prototype trap throws", () => {
    const candidate = new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new Error("hostile prototype trap");
        },
      },
    );

    expect(() => isProblemDetails(candidate)).not.toThrow();
    expect(isProblemDetails(candidate)).toBe(false);
  });

  it("returns false instead of throwing when proxy traps throw", () => {
    const candidate = new Proxy(
      {},
      {
        get() {
          throw new Error("hostile get trap");
        },
        getOwnPropertyDescriptor() {
          throw new Error("hostile descriptor trap");
        },
        ownKeys() {
          throw new Error("hostile ownKeys trap");
        },
      },
    );

    expect(() => isProblemDetails(candidate)).not.toThrow();
    expect(isProblemDetails(candidate)).toBe(false);
  });

  it("accepts a candidate whose serialised form is a non-empty document", () => {
    const candidate = { title: "Not Found", status: 404 };
    expect(isProblemDetails(candidate)).toBe(true);
    expect(JSON.parse(JSON.stringify(candidate))).toEqual(candidate);
  });

  it("should accept a partial ProblemDetails object with extensions", () => {
    const candidate = {
      title: "Not Found",
      status: 404,
      detail: "Resource not found",
      traceId: "abc-123",
    };
    expect(isProblemDetails(candidate)).toBe(true);
  });

  it("should return false when status is a string instead of number", () => {
    const candidate = {
      type: "https://httpstatuses.io/404",
      title: "Not Found",
      status: "404",
      detail: "Resource not found",
      timestamp: "2024-01-01T00:00:00.000Z",
    };
    expect(isProblemDetails(candidate)).toBe(false);
  });

  it.each([
    ["NaN", Number.NaN],
    ["positive infinity", Number.POSITIVE_INFINITY],
    ["negative infinity", Number.NEGATIVE_INFINITY],
    ["a fraction", 404.5],
  ])("rejects %s as a status", (_label, status) => {
    expect(isProblemDetails({ title: "Failure", status })).toBe(false);
  });

  it.each([100, 404, 599])("accepts the finite integer status %i", (status) => {
    expect(isProblemDetails({ title: "Failure", status })).toBe(true);
  });

  it("should return false for an empty object", () => {
    expect(isProblemDetails({})).toBe(false);
  });

  it("should accept ProblemDetails produced by StandardError.error()", () => {
    const problemDetails = expectErr(
      StandardError.getOrDefault(500).error("boom"),
    );
    expect(isProblemDetails(problemDetails)).toBe(true);
  });
});

describe("isProblemDetailsWithCode", () => {
  it("narrows unknown problems carrying a safe integer code", () => {
    const value: unknown = {
      type: "https://example.com/problems/conflict",
      code: -32001,
    };

    if (!isProblemDetailsWithCode(value)) {
      throw new Error("Expected a coded problem");
    }
    const problem: ProblemDetails = value;
    const code: number = value.code;
    expect(problem.type).toBe("https://example.com/problems/conflict");
    expect(code).toBe(-32001);
  });

  it("rejects non-problems even when they carry a safe integer code", () => {
    for (const value of [
      null,
      "error",
      42,
      {},
      { code: 7 },
      { title: 12, code: 7 },
    ]) {
      expect(isProblemDetailsWithCode(value)).toBe(false);
      expect(isProblemDetails(value)).toBe(false);
    }
  });

  it("rejects missing and unusable codes without changing problem recognition", () => {
    for (const code of [undefined, "42", 1.5, NaN, Infinity, 2 ** 53]) {
      const value = {
        title: "Upstream error",
        ...(code !== undefined && { code }),
      };
      expect(isProblemDetails(value)).toBe(true);
      expect(isProblemDetailsWithCode(value)).toBe(false);
    }
  });

  it("does not invoke a code accessor and returns false instead", () => {
    const value = Object.defineProperty({ title: "Domain failure" }, "code", {
      enumerable: true,
      get() {
        throw new Error("hostile code getter");
      },
    });

    expect(isProblemDetails(value)).toBe(true);
    expect(() => isProblemDetailsWithCode(value)).not.toThrow();
    expect(isProblemDetailsWithCode(value)).toBe(false);
  });

  it("requires the code to be an own data property", () => {
    const value = Object.create({ code: 7 }) as { title?: string };
    value.title = "Domain failure";

    expect(isProblemDetails(value)).toBe(true);
    expect(isProblemDetailsWithCode(value)).toBe(false);
  });

  it("accepts zero and the safe-integer boundary", () => {
    for (const code of [0, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER]) {
      const value: unknown = { title: "Domain failure", code };
      expect(isProblemDetailsWithCode(value)).toBe(true);
    }
  });
});

describe("toErrorMessage", () => {
  it("should return the detail field from a ProblemDetails", () => {
    const pd = expectErr(StandardError.getOrDefault(404).error("Not here"));
    expect(toErrorMessage(pd)).toBe("Not here");
  });

  it("should fall back to the title for ProblemDetails without detail", () => {
    expect(toErrorMessage({ title: "Bad Request", status: 400 })).toBe(
      "Bad Request",
    );
  });

  it("should return the message from an Error instance", () => {
    const error = new Error("something broke");
    expect(toErrorMessage(error)).toBe("something broke");
  });

  it("returns the fallback when an Error message accessor throws", () => {
    const error = new Error("seed");
    Object.defineProperty(error, "message", {
      get() {
        throw new Error("hostile message getter");
      },
    });

    expect(() => toErrorMessage(error)).not.toThrow();
    expect(toErrorMessage(error)).toBe("An unexpected error occurred.");
  });

  it("should return a non-empty plain string as-is", () => {
    expect(toErrorMessage("plain error string")).toBe("plain error string");
  });

  it("should return the fallback message for an empty string", () => {
    expect(toErrorMessage("")).toBe("An unexpected error occurred.");
  });

  it("should return the fallback message for an Error with an empty message", () => {
    expect(toErrorMessage(new Error(""))).toBe("An unexpected error occurred.");
    expect(toProblemDetails(new Error("")).detail).toBe(
      "An unexpected error occurred.",
    );
  });

  it("should return the fallback message for null", () => {
    expect(toErrorMessage(null)).toBe("An unexpected error occurred.");
  });

  it("should return the fallback message for undefined", () => {
    expect(toErrorMessage(undefined)).toBe("An unexpected error occurred.");
  });

  it("should return the fallback message for a number", () => {
    expect(toErrorMessage(42)).toBe("An unexpected error occurred.");
  });

  it("should return the fallback message for a plain object", () => {
    expect(toErrorMessage({ code: 500 })).toBe("An unexpected error occurred.");
  });

  it("should prefer ProblemDetails.detail over Error.message when both could match", () => {
    // A ProblemDetails is also an object; confirm isProblemDetails wins
    const pd = expectErr(StandardError.getOrDefault(500).error("pd detail"));
    expect(toErrorMessage(pd)).toBe("pd detail");
  });
});

describe("toProblemDetails", () => {
  it("should pass through partial ProblemDetails unchanged", () => {
    const original = {
      type: "about:blank",
      title: "Bad Request",
      status: 400,
      traceId: "abc-123",
    };

    expect(toProblemDetails(original)).toBe(original);
  });

  it("should pass through an existing ProblemDetails unchanged", () => {
    const original = expectErr(
      StandardError.getOrDefault(404).error("original"),
    );
    const result = toProblemDetails(original);
    expect(result).toBe(original); // same reference
  });

  it("should convert an Error to ProblemDetails with default status 500", () => {
    const error = new Error("something broke");
    const pd = toProblemDetails(error);
    expect(pd.status).toBe(500);
    expect(pd.detail).toBe("something broke");
    expect(pd.title).toBe("Internal Server Error");
    expect(typeof pd.timestamp).toBe("string");
  });

  it("should convert an Error to ProblemDetails with a specified status", () => {
    const error = new Error("not available");
    const pd = toProblemDetails(error, 503);
    expect(pd.status).toBe(503);
    expect(pd.detail).toBe("not available");
    expect(pd.title).toBe("Service Unavailable");
  });

  it("should convert a plain string to ProblemDetails", () => {
    const pd = toProblemDetails("string error", 400);
    expect(pd.status).toBe(400);
    expect(pd.detail).toBe("string error");
  });

  it("should use fallback message for unknown error types", () => {
    const pd = toProblemDetails(null);
    expect(pd.detail).toBe("An unexpected error occurred.");
    expect(pd.status).toBe(500);
  });

  it.each([418, 599])(
    "should preserve the supplied unregistered status %i",
    (status) => {
      const pd = toProblemDetails(new Error("oops"), status);
      expect(pd.status).toBe(status);
      expect(pd.title).toBe("Unknown Error");
      expect(pd.type).toBe(`https://httpstatuses.io/${status}`);
    },
  );

  it("should use the registered title for a supplied registered status", () => {
    const pd = toProblemDetails(new Error("oops"), 503);
    expect(pd.status).toBe(503);
    expect(pd.title).toBe("Service Unavailable");
  });

  it("should produce an object that satisfies isProblemDetails", () => {
    const pd = toProblemDetails(new Error("test"));
    expect(isProblemDetails(pd)).toBe(true);
  });

  it("should prepend context to the message when error is not a ProblemDetails", () => {
    const error = new Error("network timeout");
    const pd = toProblemDetails(error, 502, "fetching schema");
    expect(pd.detail).toBe("fetching schema: network timeout");
    expect(pd.status).toBe(502);
  });

  it("should ignore status and context when error is already a ProblemDetails", () => {
    const original = expectErr(
      StandardError.getOrDefault(404).error("original"),
    );
    const result = toProblemDetails(original, 502, "fetching schema");
    expect(result).toBe(original);
  });

  describe("diagnostic capture", () => {
    it("omits stack, cause, and custom properties by default", () => {
      const error = Object.assign(new Error("boom"), { retryable: true });
      error.cause = new Error("root cause");

      const pd = toProblemDetails(error);

      expect(pd).not.toHaveProperty("diagnostics");
      expect(JSON.parse(JSON.stringify(pd))).not.toHaveProperty("diagnostics");
    });

    it("captures a control-character-free, bounded stack when requested", () => {
      const error = new Error("boom");
      error.stack = "Error: boom\n\tat doWork\u0007\u009b (file:///app.ts:1:2)";

      const pd = toProblemDetails(error, { diagnostics: true });
      const diagnostics = pd.diagnostics as ProblemDiagnostics;

      expect(diagnostics.stack).toContain("at doWork");
      expect(diagnostics.stack).not.toContain("\u0007");
      expect(diagnostics.stack).not.toContain("\u009b");
      expect(JSON.parse(JSON.stringify(pd)).diagnostics).toEqual(diagnostics);
    });

    it("bounds a very long stack", () => {
      const error = new Error("boom");
      error.stack = "x".repeat(10_000);

      const pd = toProblemDetails(error, {
        diagnostics: { maxStackLength: 32 },
      });
      const diagnostics = pd.diagnostics as ProblemDiagnostics;

      expect(diagnostics.stack).toHaveLength(32 + "… [truncated]".length);
      expect(diagnostics.stack).toContain("[truncated]");
    });

    it("retains a bounded cause chain and flags deeper causes", () => {
      const root = new Error("root");
      let current = root;
      for (let index = 1; index <= 6; index += 1) {
        const cause = new Error(`cause ${index}`);
        current.cause = cause;
        current = cause;
      }

      const pd = toProblemDetails(root, {
        diagnostics: { maxCauseDepth: 3 },
      });
      const diagnostics = pd.diagnostics as ProblemDiagnostics;

      expect(diagnostics.causes?.map((cause) => cause.message)).toEqual([
        "cause 1",
        "cause 2",
        "cause 3",
      ]);
      expect(diagnostics.causesTruncated).toBe(true);
      expect(JSON.parse(JSON.stringify(pd)).diagnostics).toEqual(diagnostics);
    });

    it("terminates a cyclic cause chain and stays serialisable", () => {
      const first = new Error("first");
      const second = new Error("second");
      first.cause = second;
      second.cause = first;

      const pd = toProblemDetails(first, { diagnostics: true });
      const diagnostics = pd.diagnostics as ProblemDiagnostics;

      expect(diagnostics.causes?.map((cause) => cause.message)).toEqual([
        "second",
      ]);
      expect(diagnostics.causesTruncated).toBe(true);
      expect(() => JSON.stringify(pd)).not.toThrow();
    });

    it("omits custom properties unless requested, then keeps them JSON-safe", () => {
      const error = Object.assign(new Error("boom"), {
        retryable: true,
        attempts: 3,
        big: 10n,
        skipped: () => "not serialisable",
        nested: { ok: true, when: new Date("2024-01-01T00:00:00.000Z") },
      });
      (error as { self?: unknown }).self = error;

      expect(toProblemDetails(error, { diagnostics: true })).not.toHaveProperty(
        "diagnostics.properties",
      );

      const pd = toProblemDetails(error, {
        diagnostics: { properties: true },
      });
      const properties = (pd.diagnostics as ProblemDiagnostics).properties;

      expect(properties).toEqual({
        retryable: true,
        attempts: 3,
        big: "10",
        nested: { ok: true, when: "2024-01-01T00:00:00.000Z" },
        self: "[Circular]",
      });
      expect(JSON.parse(JSON.stringify(pd)).diagnostics.properties).toEqual(
        properties,
      );
    });

    it("represents a non-Error cause without losing the chain", () => {
      const error = new Error("boom");
      error.cause = { code: "E_UPSTREAM", retry: false };

      const pd = toProblemDetails(error, { diagnostics: true });
      const diagnostics = pd.diagnostics as ProblemDiagnostics;

      expect(diagnostics.causes).toEqual([
        { message: '{"code":"E_UPSTREAM","retry":false}' },
      ]);
      expect(JSON.parse(JSON.stringify(pd)).diagnostics).toEqual(diagnostics);
    });

    it("does not invoke an accessor custom property", () => {
      let read = false;
      const error = new Error("boom");
      Object.defineProperty(error, "secret", {
        enumerable: true,
        get() {
          read = true;
          return "leaked";
        },
      });

      const pd = toProblemDetails(error, {
        diagnostics: { properties: true },
      });
      const diagnostics = pd.diagnostics as ProblemDiagnostics;

      expect(read).toBe(false);
      expect(diagnostics.properties).toBeUndefined();
    });

    it("does not throw when the stack accessor throws", () => {
      const error = new Error("boom");
      Object.defineProperty(error, "stack", {
        configurable: true,
        get() {
          throw new Error("hostile stack getter");
        },
      });

      expect(() =>
        toProblemDetails(error, { diagnostics: true }),
      ).not.toThrow();
      expect(toProblemDetails(error, { diagnostics: true })).not.toHaveProperty(
        "diagnostics.stack",
      );
    });

    it("falls back to defaults for invalid bounds", () => {
      const error = new Error("boom", { cause: new Error("cause") });

      const pd = toProblemDetails(error, {
        diagnostics: {
          maxCauseDepth: -1,
          maxStackLength: Number.NaN,
        },
      });
      const diagnostics = pd.diagnostics as ProblemDiagnostics;

      expect(diagnostics.stack).toContain("boom");
      expect(diagnostics.causes).toHaveLength(1);
    });

    it("captures nothing for a non-Error thrown value", () => {
      const pd = toProblemDetails("plain failure", { diagnostics: true });
      expect(pd).not.toHaveProperty("diagnostics");
      expect(pd.detail).toBe("plain failure");
    });

    it("omits diagnostics when explicitly disabled", () => {
      const pd = toProblemDetails(new Error("boom"), {
        diagnostics: false,
      });
      expect(pd).not.toHaveProperty("diagnostics");
    });

    it("treats an unusable status argument as the default instead of throwing", () => {
      const unusable = null as unknown as number;

      expect(() => toProblemDetails(new Error("boom"), unusable)).not.toThrow();
      expect(toProblemDetails(new Error("boom"), unusable).status).toBe(500);
    });
  });
});

describe("untrusted detail text", () => {
  it("removes C0 and C1 control characters from generated detail, keeping newline and tab", () => {
    const detail = "before\u0000\u0007\u000b\u001b\u0085\u009bmid\nafter\tend";

    expect(problemDetails(400, detail).detail).toBe("beforemid\nafter\tend");
  });

  it("redacts common secret shapes from generated detail", () => {
    const detail = [
      "Authorization: Bearer abc123",
      "api_key=sk_live_1234567890abcdef",
      "token=abcdef1234567890",
      "AWS_SECRET_ACCESS_KEY=awssecretvalue",
      "x-api-key: headerkeyvalue",
      "postgres://user:hunter2@db.example.com/app",
      '{"password":"hunter2"}',
      "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEsecretkeymaterial\n-----END RSA PRIVATE KEY-----",
    ].join(" | ");

    const output = problemDetails(502, detail).detail;

    for (const secret of [
      "abc123",
      "sk_live_1234567890abcdef",
      "abcdef1234567890",
      "awssecretvalue",
      "headerkeyvalue",
      "hunter2",
      "eyJhbGciOiJIUzI1NiJ9",
      "MIIEsecretkeymaterial",
    ]) {
      expect(output).not.toContain(secret);
    }
    expect(output).not.toContain("PRIVATE KEY");
    expect(output).toContain("[REDACTED]");
  });

  it("leaves harmless text unchanged", () => {
    const detail =
      "Failed to update token cache: unexpected newline\ntab\tkept";

    expect(problemDetails(500, detail).detail).toBe(detail);
  });

  it("redacts secrets from captured diagnostics", () => {
    const error = Object.assign(
      new Error("token=ghp_abcdefghijklmnopqrstuvwxyz"),
      { connection: "postgres://user:hunter2@db.example.com/app" },
    );
    error.cause = new Error("Authorization: Bearer abc123");
    error.stack =
      "Error: token=ghp_abcdefghijklmnopqrstuvwxyz\n    at doWork (app.ts:1:2)";

    const pd = toProblemDetails(error, { diagnostics: { properties: true } });
    const diagnostics = pd.diagnostics as ProblemDiagnostics;

    expect(diagnostics.stack).not.toContain("ghp_");
    expect(diagnostics.causes?.[0].message).not.toContain("abc123");
    expect(diagnostics.properties?.connection).not.toContain("hunter2");
    expect(JSON.stringify(diagnostics)).not.toContain("hunter2");
  });

  it("redacts secrets from StandardError output too", () => {
    const pd = expectErr(
      StandardError.getOrDefault(502).error("password=hunter2"),
    );

    expect(pd.detail).not.toContain("hunter2");
    expect(pd.detail).toContain("[REDACTED]");
  });

  const alphanumeric = "abcdefghijklmnopqrstuvwxyz0123456789";
  const tokenBody = fc
    .array(fc.constantFrom(...alphanumeric), {
      minLength: 20,
      maxLength: 40,
    })
    .map((characters) => characters.join(""));

  const credential = fc.oneof(
    tokenBody.map((token) => ({ token, text: `api_key=${token}` })),
    tokenBody.map((token) => ({ token, text: `password: ${token}` })),
    tokenBody.map((token) => ({
      token,
      text: `Authorization: Bearer ${token}`,
    })),
    tokenBody.map((token) => ({
      token,
      text: `postgres://user:${token}@db.example.com/app`,
    })),
    tokenBody.map((token) => ({ token, text: `ghp_${token}` })),
    tokenBody.map((token) => ({ token, text: `sk-${token}` })),
  );

  it("never emits a generated credential shape in detail", () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 20 }),
        credential,
        fc.string({ maxLength: 20 }),
        (before, { token, text }, after) => {
          const detail = problemDetails(
            400,
            `${before} ${text} ${after}`,
          ).detail;

          expect(detail).not.toContain(token);
          expect(detail).toContain("[REDACTED]");
        },
      ),
      { numRuns: 100 },
    );
  });

  const forbiddenControl = fc
    .oneof(
      fc.integer({ min: 0x00, max: 0x1f }),
      fc.integer({ min: 0x7f, max: 0x9f }),
    )
    .filter((codePoint) => codePoint !== 0x09 && codePoint !== 0x0a);

  it("never emits C0 or C1 controls other than newline and tab", () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.string({ maxLength: 12 }), forbiddenControl), {
          maxLength: 8,
        }),
        (fragments) => {
          const input = fragments
            .map(
              ([text, codePoint]) =>
                `${text}${String.fromCodePoint(codePoint)}`,
            )
            .join("");
          const detail = problemDetails(400, input).detail;

          for (const character of detail) {
            const codePoint = character.codePointAt(0) ?? 0;
            const isForbidden =
              codePoint !== 0x09 &&
              codePoint !== 0x0a &&
              ((codePoint >= 0x00 && codePoint <= 0x1f) ||
                (codePoint >= 0x7f && codePoint <= 0x9f));
            expect(isForbidden).toBe(false);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe("problemDetails", () => {
  it("should return a ProblemDetails, not a Result, for a registered status code", () => {
    const pd = problemDetails(404, "Resource not found");
    expect(pd.status).toBe(404);
    expect(pd.title).toBe("Not Found");
    expect(pd.detail).toBe("Resource not found");
    expect(pd.type).toBe("https://httpstatuses.io/404");
    expect(typeof (pd as unknown as { isErr?: unknown }).isErr).not.toBe(
      "function",
    );
  });

  it.each([418, 599])(
    "should preserve the explicit unregistered status %i",
    (status) => {
      const pd = problemDetails(status, "Upstream error");
      expect(pd.status).toBe(status);
      expect(pd.title).toBe("Unknown Error");
      expect(pd.type).toBe(`https://httpstatuses.io/${status}`);
      expect(pd.detail).toBe("Upstream error");
    },
  );

  it("should use the registered title for an explicit registered status", () => {
    const pd = problemDetails(503, "Unavailable");
    expect(pd.status).toBe(503);
    expect(pd.title).toBe("Service Unavailable");
  });

  it("should pass through optional timestamp and instance unchanged", () => {
    const timestamp = "2024-02-14T12:00:00.000Z";
    const instance = "https://api.example.com/resource";
    const pd = problemDetails(403, "Access denied", { timestamp, instance });
    expect(pd.timestamp).toBe(timestamp);
    expect(pd.instance).toBe(instance);
  });

  it("records an instance URI as instance and generates a timestamp", () => {
    const instance = "https://api.example.com/resource";
    const before = Date.now();
    const pd = problemDetails(403, "Access denied", { instance });
    const after = Date.now();

    expect(pd.instance).toBe(instance);
    expect(pd.timestamp).not.toBe(instance);
    const parsed = new Date(pd.timestamp).getTime();
    expect(parsed).toBeGreaterThanOrEqual(before);
    expect(parsed).toBeLessThanOrEqual(after);
  });

  it("should produce the same document as the Result-returning factory", () => {
    const options = {
      timestamp: "2024-02-14T12:00:00.000Z",
      instance: "https://api.example.com/resource",
    };

    expect(problemDetails(503, "Unavailable", options)).toEqual(
      expectErr(StandardError.getOrDefault(503).error("Unavailable", options)),
    );
  });

  it("should produce a current ISO 8601 timestamp when timestamp is omitted", () => {
    const before = Date.now();
    const pd = problemDetails(500, "Server error");
    const after = Date.now();

    expect(() => new Date(pd.timestamp)).not.toThrow();
    const parsed = new Date(pd.timestamp).getTime();
    expect(parsed).toBeGreaterThanOrEqual(before);
    expect(parsed).toBeLessThanOrEqual(after);
  });
});

describe("problem construction without neverthrow internals", () => {
  it("builds a problem when the internal unwrap helper is unavailable", () => {
    const original = Err.prototype._unsafeUnwrapErr;
    Err.prototype._unsafeUnwrapErr = () => {
      throw new Error("_unsafeUnwrapErr is not a supported neverthrow API");
    };

    try {
      const built = problemDetails(404, "Resource not found");
      expect(built.status).toBe(404);
      expect(built.title).toBe("Not Found");
      expect(built.detail).toBe("Resource not found");

      const wrapped = expectErr(StandardError.getOrDefault(500).error("boom"));
      expect(wrapped.status).toBe(500);
      expect(wrapped.detail).toBe("boom");
    } finally {
      Err.prototype._unsafeUnwrapErr = original;
    }
  });
});

describe("problemResult", () => {
  it("should return an err Result containing ProblemDetails", () => {
    const result = problemResult(new Error("boom"));
    expect(result.isErr()).toBe(true);
    expect(result.isOk()).toBe(false);
  });

  it("should wrap an Error with default status 500", () => {
    const problemDetails = expectErr(
      problemResult(new Error("something broke")),
    );
    expect(problemDetails.status).toBe(500);
    expect(problemDetails.detail).toBe("something broke");
  });

  it("should wrap an Error with a specified status", () => {
    const problemDetails = expectErr(
      problemResult(new Error("not available"), 503),
    );
    expect(problemDetails.status).toBe(503);
    expect(problemDetails.detail).toBe("not available");
  });

  it("should preserve an unregistered supplied status", () => {
    const problemDetails = expectErr(
      problemResult(new Error("upstream failed"), 599),
    );
    expect(problemDetails.status).toBe(599);
    expect(problemDetails.title).toBe("Unknown Error");
  });

  it("should pass through an existing ProblemDetails", () => {
    const original = expectErr(
      StandardError.getOrDefault(404).error("original"),
    );

    const problemDetails = expectErr(problemResult(original, 500));
    expect(problemDetails).toBe(original);
  });

  it("should wrap a plain string error", () => {
    const problemDetails = expectErr(problemResult("string error", 400));
    expect(problemDetails.detail).toBe("string error");
    expect(problemDetails.status).toBe(400);
  });

  it("should wrap null with fallback message", () => {
    const problemDetails = expectErr(problemResult(null));
    expect(problemDetails.detail).toBe("An unexpected error occurred.");
  });

  it("should satisfy isProblemDetails on the error value", () => {
    const problemDetails = expectErr(problemResult(new Error("test")));
    expect(isProblemDetails(problemDetails)).toBe(true);
  });

  it("should prepend context to the message when error is not a ProblemDetails", () => {
    const problemDetails = expectErr(
      problemResult(new Error("network timeout"), 502, "fetching schema"),
    );
    expect(problemDetails.detail).toBe("fetching schema: network timeout");
    expect(problemDetails.status).toBe(502);
  });

  it("should ignore status and context when error is already a ProblemDetails", () => {
    const original = expectErr(
      StandardError.getOrDefault(404).error("original"),
    );

    const problemDetails = expectErr(
      problemResult(original, 502, "fetching schema"),
    );
    expect(problemDetails).toBe(original);
  });

  it("supports the options form and captures diagnostics", () => {
    const error = new Error("boom", { cause: new Error("cause") });

    const problemDetails = expectErr(
      problemResult(error, {
        status: 503,
        context: "loading widget",
        diagnostics: true,
      }),
    );

    expect(problemDetails.status).toBe(503);
    expect(problemDetails.detail).toBe("loading widget: boom");
    const diagnostics = problemDetails.diagnostics as ProblemDiagnostics;
    expect(diagnostics.causes?.[0].message).toBe("cause");
    expect(JSON.parse(JSON.stringify(problemDetails)).diagnostics).toEqual(
      diagnostics,
    );
  });

  it("passes an existing Problem Details through unchanged even with diagnostics", () => {
    const original = expectErr(
      StandardError.getOrDefault(404).error("original"),
    );

    expect(expectErr(problemResult(original, { diagnostics: true }))).toBe(
      original,
    );
  });
});

describe("Problem Details boundary properties", () => {
  const text = fc.string({ maxLength: 40 });
  const standardFields = fc.record(
    {
      type: text,
      title: text,
      status: fc.integer({ min: 100, max: 599 }),
      detail: text,
      instance: text,
    },
    { requiredKeys: [] },
  );
  const requiredField = fc.oneof(
    text.map((type) => ({ type })),
    text.map((title) => ({ title })),
    fc.integer({ min: 100, max: 599 }).map((status) => ({ status })),
    text.map((detail) => ({ detail })),
    text.map((instance) => ({ instance })),
  );
  const validProblem = fc
    .tuple(
      standardFields,
      requiredField,
      fc.record({ timestamp: text }, { requiredKeys: [] }),
      // Prefix keys so extensions cannot accidentally replace standard fields.
      fc.dictionary(
        text.map((key) => `x-${key}`),
        fc.jsonValue({ maxDepth: 2 }),
        { maxKeys: 2 },
      ),
    )
    .map(([fields, required, timestamp, extensions]) => ({
      ...fields,
      ...required,
      ...timestamp,
      ...extensions,
    }));

  it("accepts partial problems and preserves their identity, including extensions", () => {
    fc.assert(
      fc.property(
        validProblem,
        fc.integer(),
        text,
        (problem, status, context) => {
          expect(isProblemDetails(problem)).toBe(true);
          expect(toProblemDetails(problem, status, context)).toBe(problem);
        },
      ),
      { numRuns: 100 },
    );
  });

  it.each(["type", "title", "status", "detail", "instance"])(
    "rejects a defined wrong type for %s, even with other valid members",
    (member) => {
      const wrongValue =
        member === "status"
          ? fc.oneof(text, fc.boolean(), fc.constant(null), fc.constant({}))
          : fc.oneof(
              fc.integer(),
              fc.boolean(),
              fc.constant(null),
              fc.constant({}),
            );
      fc.assert(
        fc.property(validProblem, wrongValue, (problem, value) => {
          // Retain a valid standard member independently of the mutated member.
          const anchor =
            member === "title" ? { detail: "failure" } : { title: "Failure" };
          expect(
            isProblemDetails({ ...problem, ...anchor, [member]: value }),
          ).toBe(false);
        }),
        { numRuns: 100 },
      );
    },
  );

  it("accepts only finite integer statuses", () => {
    fc.assert(
      fc.property(fc.double(), (status) => {
        expect(isProblemDetails({ title: "Failure", status })).toBe(
          Number.isInteger(status),
        );
      }),
      { numRuns: 100 },
    );
  });

  it("does not discard a valid problem because of a non-standard extension", () => {
    const problem = {
      title: "Upstream failure",
      status: 502,
      timestamp: 1_700_000_000_000,
      code: "E_UPSTREAM",
      traceId: { nested: true },
      retryAfter: 30,
    };

    expect(isProblemDetails(problem)).toBe(true);
    expect(toProblemDetails(problem)).toBe(problem);
  });

  it("recognizes codes exactly when they are safe integers on valid problems", () => {
    const code = fc.oneof(
      fc.integer({
        min: Number.MIN_SAFE_INTEGER,
        max: Number.MAX_SAFE_INTEGER,
      }),
      fc.double(),
      text,
      fc.boolean(),
      fc.constantFrom(
        undefined,
        null,
        0,
        Number.MIN_SAFE_INTEGER,
        Number.MAX_SAFE_INTEGER,
        Number.MIN_SAFE_INTEGER - 1,
        Number.MAX_SAFE_INTEGER + 1,
        0.5,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
      ),
    );
    fc.assert(
      fc.property(validProblem, code, (problem, code) => {
        const candidate = { ...problem, code };
        expect(isProblemDetails(candidate)).toBe(true);
        expect(isProblemDetailsWithCode(candidate)).toBe(
          Number.isSafeInteger(code),
        );
      }),
      { numRuns: 100 },
    );
  });
});
