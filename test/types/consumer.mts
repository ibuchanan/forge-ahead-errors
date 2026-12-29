import {
  err,
  ok,
  problemDetails,
  ShellExitCodes,
  StandardError,
} from "@forge-ahead/errors";
import { expectErr, expectOk } from "@forge-ahead/errors/testing";
import { expect, expectTypeOf } from "vitest";

StandardError.getOrDefault(404).error("missing", {
  timestamp: "2024-01-01T00:00:00.000Z",
  instance: "https://example.test/items/1",
});
problemDetails(404, "missing", { instance: "https://example.test/items/1" });
// @ts-expect-error The built-in status registry cannot be extended.
StandardError.add(599, "Upstream Failure");
StandardError.getOrDefault(404).error(
  "missing",
  // @ts-expect-error Positional timestamps are not accepted.
  "https://example.test/items/1",
);
// @ts-expect-error Positional timestamps are not accepted.
problemDetails(404, "missing", "https://example.test/items/1");

expectTypeOf(ShellExitCodes).toEqualTypeOf<ReadonlyMap<number, string>>();
// @ts-expect-error ShellExitCodes is a read-only map.
ShellExitCodes.set(3, "changed");
// @ts-expect-error ShellExitCodes is a read-only map.
ShellExitCodes.delete(0);
// @ts-expect-error ShellExitCodes is a read-only map.
ShellExitCodes.clear();

const value = expectOk(ok({ id: 42 }));
const error = expectErr(err({ code: "FAIL" as const }));
expectTypeOf(value).toEqualTypeOf<{ id: number }>();
expectTypeOf(error).toEqualTypeOf<{ code: "FAIL" }>();
expect(value.id).toBe(42);
// @ts-expect-error The inferred result must not become any.
value.missing;
// @ts-expect-error Real Vitest matcher types must remain intact.
expect(value).notARealMatcher();
