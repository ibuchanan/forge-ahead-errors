import { err, ok, type Result } from "@forge-ahead/errors";

export const value: Result<{ id: number }, never> = ok({ id: 42 });
export const error: Result<never, { code: "FAIL" }> = err({
  code: "FAIL" as const,
});
// @ts-expect-error The Ok value must retain its inferred type.
export const wrongValue: Result<string, never> = ok(42);
// @ts-expect-error The Err value must retain its inferred type.
export const wrongError: Result<never, number> = err("failure");
