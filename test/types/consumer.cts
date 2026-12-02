import {
  err,
  ok,
  problemDetails,
  ShellExitCodes,
  StandardError,
  type Result,
} from "@forge-ahead/errors";

StandardError.getOrDefault(404).error("missing", {
  instance: "https://example.test/items/1",
});
problemDetails(404, "missing", { instance: "https://example.test/items/1" });
StandardError.getOrDefault(404).error(
  "missing",
  // @ts-expect-error Positional timestamps are not accepted.
  "https://example.test/items/1",
);
// @ts-expect-error Positional timestamps are not accepted.
problemDetails(404, "missing", "https://example.test/items/1");

export const exitCodes: ReadonlyMap<number, string> = ShellExitCodes;
// @ts-expect-error ShellExitCodes is a read-only map.
ShellExitCodes.set(3, "changed");

export const value: Result<{ id: number }, never> = ok({ id: 42 });
export const error: Result<never, { code: "FAIL" }> = err({
  code: "FAIL" as const,
});
// @ts-expect-error The Ok value must retain its inferred type.
export const wrongValue: Result<string, never> = ok(42);
// @ts-expect-error The Err value must retain its inferred type.
export const wrongError: Result<never, number> = err("failure");
