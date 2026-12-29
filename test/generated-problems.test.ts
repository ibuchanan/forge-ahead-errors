/**
 * Generated-problem invariants
 *
 * Every problem this package constructs, whichever public entry point builds
 * it, carries sanitised text in `title` and `detail` and never holds a
 * standard member whose value is `undefined`. Upstream problems passed through
 * unchanged are outside this guarantee.
 */

import * as fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import {
  adaptGraphQLResult,
  createProblemCatalog,
  defineProblem,
  type ProblemDetails,
  problemDetails,
  StandardError,
  toProblemDetails,
  validateHttpResponse,
} from "../src/errors";
import { expectErr } from "../src/testing";

type EntryPoint = readonly [
  name: string,
  construct: (text: string) => Promise<ProblemDetails>,
];

const entryPoints: readonly EntryPoint[] = [
  ["problemDetails", async (text) => problemDetails(400, text)],
  [
    "StandardError.error",
    async (text) => expectErr(new StandardError(599, text).error(text)),
  ],
  ["toProblemDetails", async (text) => toProblemDetails(new Error(text))],
  [
    "defineProblem().create",
    async (text) =>
      defineProblem({ type: "urn:test:x", title: text }).create(text),
  ],
  [
    "createProblemCatalog().get().create",
    async (text) => {
      const catalog = createProblemCatalog("https://example.com/problems", {
        entry: { title: text },
      });
      const definition = catalog.get("entry");
      if (definition === undefined) {
        throw new Error("catalog entry missing");
      }
      return definition.create(text);
    },
  ],
  [
    "validateHttpResponse",
    async (text) =>
      expectErr(
        await validateHttpResponse(
          {
            ok: false,
            status: 502,
            statusText: text,
            text: vi.fn().mockResolvedValue(text),
          },
          "call upstream",
          502,
          { allowTextFallback: true },
        ),
      ),
  ],
  [
    "adaptGraphQLResult",
    async (text) =>
      expectErr(
        await adaptGraphQLResult(
          {
            ok: true,
            status: 200,
            statusText: "OK",
            text: vi
              .fn()
              .mockResolvedValue(
                JSON.stringify({ data: null, errors: [{ message: text }] }),
              ),
          },
          "query issues",
        ),
      ),
  ],
];

const alphanumeric = "abcdefghijklmnopqrstuvwxyz0123456789";
const tokenBody = fc
  .array(fc.constantFrom(...alphanumeric), { minLength: 20, maxLength: 40 })
  .map((characters) => characters.join(""));

const credential = fc.oneof(
  tokenBody.map((token) => ({ token, text: `api_key=${token}` })),
  tokenBody.map((token) => ({ token, text: `password: ${token}` })),
  tokenBody.map((token) => ({ token, text: `Authorization: Bearer ${token}` })),
  tokenBody.map((token) => ({
    token,
    text: `postgres://user:${token}@db.example.com/app`,
  })),
);

const forbiddenControl = fc
  .oneof(
    fc.integer({ min: 0x00, max: 0x1f }),
    fc.integer({ min: 0x7f, max: 0x9f }),
  )
  .filter((codePoint) => codePoint !== 0x09 && codePoint !== 0x0a)
  .map((codePoint) => String.fromCodePoint(codePoint));

function containsForbiddenControl(value: string): boolean {
  return Array.from(value).some((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return (
      codePoint !== 0x09 &&
      codePoint !== 0x0a &&
      ((codePoint >= 0x00 && codePoint <= 0x1f) ||
        (codePoint >= 0x7f && codePoint <= 0x9f))
    );
  });
}

describe.each(entryPoints)("generated problems from %s", (_, construct) => {
  it("never emits a credential shape in title or detail", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.string({ maxLength: 20 }),
        credential,
        fc.string({ maxLength: 20 }),
        async (before, { token, text }, after) => {
          const problem = await construct(`${before} ${text} ${after}`);

          expect(problem.title).not.toContain(token);
          expect(problem.detail).not.toContain(token);
        },
      ),
      { numRuns: 50 },
    );
  });

  it("never emits C0 or C1 controls other than newline and tab", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.tuple(fc.string({ maxLength: 12 }), forbiddenControl), {
          minLength: 1,
          maxLength: 8,
        }),
        async (fragments) => {
          const text = fragments.map((pair) => pair.join("")).join("");
          const problem = await construct(`message ${text}`);

          expect(containsForbiddenControl(problem.title ?? "")).toBe(false);
          expect(containsForbiddenControl(problem.detail ?? "")).toBe(false);
        },
      ),
      { numRuns: 50 },
    );
  });

  it("omits absent members instead of holding undefined", async () => {
    const problem = await construct("Something failed");

    for (const [member, value] of Object.entries(problem)) {
      expect(value, member).not.toBeUndefined();
    }
  });
});

describe("sanitised text", () => {
  it("is unchanged by sanitising it again", () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 20 }),
        fc.oneof(
          credential.map(({ text }) => text),
          forbiddenControl,
          fc.string(),
        ),
        fc.string({ maxLength: 20 }),
        (before, middle, after) => {
          const once = problemDetails(400, `${before} ${middle} ${after}`);
          const twice = problemDetails(400, once.detail);

          expect(twice.detail).toBe(once.detail);
        },
      ),
      { numRuns: 200 },
    );
  });
});
