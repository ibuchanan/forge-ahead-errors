# Codebase audit: `@forge-ahead/errors` v0.4.0

Audit date: 2026-11-13

Scope: read-only audit of the entire library at `/Users/ibuchanan/dev/git/github.com/ibuchanan/forge-ahead-errors`.

## Repository map and verification

**Package shape**

- `@forge-ahead/errors` v0.4.0, private, Node.js ≥22, `type: module`, runtime dependency `neverthrow@^8.2`, optional peer `vitest@^5.1`.
- Root entry point: `src/errors.ts` → `dist/index.mjs` / `dist/index.cjs`; declarations at `dist/errors.d.ts` / `.d.cts`.
- Subpath `./testing`: `src/testing.ts` → `dist/testing.mjs` / `dist/testing.cjs`.
- Modules: `problem-details.ts` (RFC 9457 types, `StandardError` registry, converters), `domain-problem.ts` (domain definitions and catalogs), `http-response.ts` (`validateHttpResponse`), `testing.ts` + `testing/internal.ts` (Vitest helpers).
- Tooling: `tsdown` JS bundles + `tsc` declaration emission (`scripts/build.sh`), Vitest, Biome, Lefthook.

**Verification**

- `vitest run --coverage`: 122 tests pass; 96.31% statements / 94.05% branches.
- `tsc --noEmit`: passes.
- Additional Node probes exercised the built package for invalid options, stream failures, UTF-8 boundaries, abnormal error objects, catalog collisions, CJS loading, and NodeNext consumption.
- `git status` remained clean; generated `dist/` and `coverage/` are ignored.

**No `[Critical]` findings.** The most serious issues are consumer-facing packaging failures and error-path correctness/resource-safety bugs.

---

## 1. Architecture & Public API Design

### 1.1 `[Major]` The public APIs disagree about whether an explicit status is preserved

**Location:** `src/problem-details.ts:153-159`, `src/problem-details.ts:400-416`, `src/problem-details.ts:465-474`; contrast `src/http-response.ts:152-154`.

**Failure scenario:** `StandardError.getOrDefault(status)` silently substitutes 500 for any unregistered status. Consequently `problemDetails(418, "teapot")` and `problemDetails(599, "custom")` both return `status: 500`, while `validateHttpResponse()` preserves an upstream 418 or 599 through `new StandardError(response.status, ...)`. A web-trigger adapter that calls `problemDetails(upstream.status, ...)` for an unregistered upstream status silently emits 500. Verified: `problemDetails(599, "nope").status === 500`.

**Recommended fix:** Separate "registry lookup" from "construct a problem with this exact status." Keep `getOrDefault` as-is, but have `problemDetails()`/`toProblemDetails()` construct `new StandardError(status, titleFor(status))` so explicit statuses survive; use a generic title when the status is not registered. Whichever policy you choose, apply it in `StandardError`, `problemDetails`, and `toProblemDetails` consistently.

### 1.2 `[Minor]` Positional `timestamp`/`instance` string arguments are easy to swap

**Location:** `src/problem-details.ts:229-233`, `src/problem-details.ts:465-470`.

**Failure scenario:** `StandardError.getOrDefault(404).error("not found", "/api/users/1")` type-checks but records the instance URI as `timestamp`, leaving `instance` undefined. `problemDetails(404, "not found", "/api/users/1")` has the same problem. Both parameters are `string`, so TypeScript cannot catch the mistake.

**Recommended fix:** Accept an options object, matching `defineProblem().create()`: `error(message, { timestamp?, instance? })` and `problemDetails(status, message, { timestamp?, instance? })`. Keep the positional form as a deprecated overload if compatibility matters.

### 1.3 `[Minor]` The `StandardError` registry is process-global and publicly mutable

**Location:** `src/problem-details.ts:95`, `src/problem-details.ts:131-133`.

**Failure scenario:** Any dependency can call `StandardError.add(500, "Poisoned")`, after which `getOrDefault(418)` and every other unknown status report the poisoned title process-wide. Verified. `types` is an isolated snapshot, but `add()` is not isolated.

**Recommended fix:** Treat built-in registrations as immutable defaults and expose registry creation (`createStandardErrorRegistry()`) instead of a single global map. At minimum document that `add()` is process-global and provide a test-only reset/remove.

### 1.4 `[Minor]` `StandardProblemDetails` always has an `instance` key, but domain problems omit it

**Location:** `src/problem-details.ts:239`; contrast `src/domain-problem.ts:98`.

**Failure scenario:** `"instance" in StandardError.getOrDefault(404).error("x")._unsafeUnwrapErr()` is `true`, while `"instance" in defineProblem(...).create("x")` is `false`. JSON serialization hides the difference, but `in`, `Object.keys`, `toEqual`, and generic serializers do not.

**Recommended fix:** Use the conditional spread consistently: `...(instance !== undefined && { instance })`.

### 1.5 `[Minor]` Exit-code helpers are internally inconsistent and the exported map is mutable

**Location:** `src/problem-details.ts:179-181`, `src/problem-details.ts:486-496`.

**Failure scenario:** `ShellExitCodes.get(0)` says success maps to 0, but `StandardError.toExitCode(200)` returns 1. A CLI that generically calls `process.exit(StandardError.toExitCode(result.status))` after a 200 response exits with failure. Separately, `ShellExitCodes` is typed and exported as `Map`, so any consumer can mutate it for every importer in the process.

**Recommended fix:** Either return 0 for 2xx statuses or throw for non-error statuses so the misuse is loud. Export `ReadonlyMap<number, string>` and keep the mutable map private.

### 1.6 `[Minor]` `ProblemDetails.code` is typed as `number` but string codes pass through

**Location:** `src/problem-details.ts:29`, `src/problem-details.ts:343-347`; codified in `test/problem-details.test.ts:465-471`.

**Failure scenario:** `isProblemDetails({ title: "x", code: "E_UPSTREAM" })` is `true`. Consumers then read `problem.code` as `number` and perform arithmetic or pass it to a numeric API, even though the runtime value is a string. `isProblemDetailsWithCode` exists but is optional, so the base type remains unsound.

**Recommended fix:** Type the extension as `code?: number | string` and require `isProblemDetailsWithCode` for numeric use, or do not expose `code` on the base `ProblemDetails` type at all.

---

## 2. Bugs, Edge Cases & Error Handling

### 2.1 `[Major]` `isProblemDetails` misclassifies ordinary `Error` objects, losing their messages

**Location:** `src/problem-details.ts:310-340` (especially `316-333`).

**Failure scenario:** Many real error classes carry a property whose name matches a Problem Details member. A `node-fetch` `FetchError` has `type: "system"`; a custom `class HttpError extends Error { status = 503 }` has `status`. Both satisfy the guard because it only requires one standard member. Then:

- `toErrorMessage(new HttpError("disk full", 503))` returns `"An unexpected error occurred."` instead of `"disk full"`.
- `toProblemDetails(httpError)` returns the `Error` instance unchanged, typed as `ProblemDetails`. `JSON.stringify` drops the non-enumerable `message`, yielding `{"name":"HttpError","status":503}` rather than a serializable problem.

Verified against the built package.

**Recommended fix:** Reject `error instanceof Error` at the start of `isProblemDetails`, and require at least one of `type`, `title`, or `detail` (not merely `status`/`instance`). Consider `Object.prototype.toString`-based checks for cross-realm errors if consumers may pass VM-realm errors.

### 2.2 `[Minor]` `isProblemDetails` can throw on getters and accepts inherited members

**Location:** `src/problem-details.ts:316-333`.

**Failure scenario:** `isProblemDetails(Object.defineProperty({}, "title", { get() { throw new Error("boom"); } }))` throws `boom` instead of returning `false`. Called from a `catch` block, this masks the original error. `isProblemDetails(Object.create({ title: "Inherited" }))` returns `true`, but `JSON.stringify` of that value is `{}`, so `toProblemDetails` can pass through a "problem" with no serializable content.

**Recommended fix:** Check `Object.hasOwn(candidate, member)` before reading and wrap member reads in `try/catch` (or reject accessor properties via descriptors). Also reject arrays.

### 2.3 `[Minor]` Extension validation is asymmetric: non-finite statuses pass, numeric timestamps fail

**Location:** `src/problem-details.ts:319`, `src/problem-details.ts:329-339`.

**Failure scenario:**

- `isProblemDetails({ status: NaN })` and `{ status: Infinity }` return `true`, so invalid HTTP statuses enter typed code and serialize as `null`.
- `isProblemDetails({ title: "Not Found", status: 404, timestamp: 1700000000000 })` returns `false`, because `timestamp` must be a string. `toProblemDetails()` then discards the valid 404 problem and creates a 500 fallback. Numeric timestamps are common in upstream payloads, and `timestamp` is a non-standard extension.
- `code` is deliberately not validated at all (documented), so two extensions follow opposite policies.

**Recommended fix:** Validate `status` as a finite integer in the HTTP range (or at least `Number.isFinite`). Do not reject a whole problem because a non-standard extension has an unexpected type; either ignore `timestamp` during validation or accept `string | number` and normalize it.

### 2.4 `[Major]` `validateHttpResponse` throws synchronously for invalid options despite returning `ResultAsync`

**Location:** `src/http-response.ts:147`, `src/http-response.ts:115-121`.

**Failure scenario:** `validateHttpResponse(response, "ctx", 502, { maxErrorBodyBytes: 0 })` throws `RangeError: maxErrorBodyBytes must be a positive safe integer` before returning a `ResultAsync`. A caller using `.andThen()`/`.match()` never receives `Err`, so an env/config value of `0` crashes the request. Verified. The same invalid option is not validated when `response.ok` is true, so behaviour depends on the upstream status.

**Recommended fix:** Return `errAsync(toProblemDetails(new RangeError(...), status))`, or expose a separate synchronous validation function, and run it before the `response.ok` branch for consistent behavior.

### 2.5 `[Major]` The body reader is not cancelled when `read()` rejects

**Location:** `src/http-response.ts:80-112`; cancellation helper at `src/http-response.ts:59-65`.

**Failure scenario:** A response stream errors after the first chunk. `reader.read()` rejects, `fromPromise` converts that to a 502, but `cancelReader()` is never called. The reader lock and underlying connection can remain held. In a long-lived Forge function or server handling many failing requests, this leaks sockets/file descriptors. Verified with a reader that throws on its second read: `cancel` was not called.

**Recommended fix:** Wrap the read loop in `try/catch` and call `cancelReader(reader)` before rethrowing. Also cancel on decoder failures.

### 2.6 `[Minor]` A no-progress stream can hang `validateHttpResponse` forever

**Location:** `src/http-response.ts:86-89`.

**Failure scenario:** A non-conforming or buggy fetch-like wrapper returns `{ done: false, value: undefined }` (or a zero-length `Uint8Array`) repeatedly. The loop executes `continue` without any progress or retry budget, so the returned `ResultAsync` never settles. Verified with a 51-read stream: it consumed all 51 reads and still kept looping.

**Recommended fix:** Treat a `done: false` result with no non-empty `value` as a protocol error, or bail after one consecutive empty chunk with a Problem Details error. At minimum track progress and abort after a bounded number of empty reads.

### 2.7 `[Minor]` A streamed body exactly at the byte limit can end with `U+FFFD`

**Location:** `src/http-response.ts:100-107`.

**Failure scenario:** A chunk split leaves the decoder with an incomplete UTF-8 sequence at the same time `bytesRead === maxErrorBodyBytes`, and the stream is then done. `decoder.decode()` flushes the partial sequence as a replacement character. Verified: body `"A🙂"` with `maxErrorBodyBytes: 3` produces `detail: "... A�"`. The existing test at `test/http-response.test.ts:167-191` only covers the over-limit path.

**Recommended fix:** When the limit is reached, flush with `{ stream: true }` and drop an incomplete trailing sequence, or read the next byte before deciding that the stream ended on a character boundary.

### 2.8 `[Minor]` `toErrorMessage` returns an empty string for `new Error("")`

**Location:** `src/problem-details.ts:371-372`.

**Failure scenario:** `toErrorMessage(new Error(""))` returns `""`, while `toErrorMessage("")` returns `"An unexpected error occurred."`. `toProblemDetails(new Error(""))` therefore emits an empty `detail`, giving consumers no diagnostic. Verified.

**Recommended fix:** `return error.message || "An unexpected error occurred.";` for the `Error` branch.

### 2.9 `[Minor]` Catalog lookups can be shadowed by a name that equals another entry's resolved type

**Location:** `src/domain-problem.ts:67-71`.

**Failure scenario:** With `{ "https://e.test/b": { type: "urn:z", title: "Zed" }, b: { title: "Bee" } }`, `catalog.get("https://e.test/b")` returns the entry named `"https://e.test/b"` (title `"Zed"`), not the entry whose resolved type is `https://e.test/b` (title `"Bee"`). Verified. `byName` is consulted before `byType`, so an explicit name can mask a type URI.

**Recommended fix:** Reject names that collide with any resolved type, or separate lookup methods (`getByName`, `getByType`) with documented precedence. Checking `byType` first does not solve the general ambiguity; rejecting collisions does.

### 2.10 `[Minor]` Domain definitions and catalogs perform no runtime validation

**Location:** `src/domain-problem.ts:37-48`, `src/domain-problem.ts:75-86`, `src/domain-problem.ts:87-99`.

**Failure scenario:** `defineProblem({ type: "", title: "", status: NaN, code: 1.5 })` succeeds and produces a problem with empty type/title and non-finite status. `createProblemCatalog("", { x: { title: "" } })` produces a type of `/x`. These values can flow directly into HTTP or JSON-RPC output.

**Recommended fix:** Validate in `defineProblem`/`createProblemCatalog`: non-empty `type` and `title`, `status` a finite integer in 100–599 when present, `code` a safe integer when present. Throw a `TypeError` naming the offending field; these are construction-time programmer errors, so throwing is appropriate.

### 2.11 `[Minor]` Empty `statusText` produces an empty problem title

**Location:** `src/http-response.ts:152-154`.

**Failure scenario:** HTTP/2 responses commonly expose `statusText === ""` (Node/undici and some Forge wrappers). A non-OK response then produces `title: ""` and a detail like `"Failed to fetch: 404  - body"`. Consumers that render `title` show a blank heading.

**Recommended fix:** Use `response.statusText || StandardError.getOrDefault(response.status).title` when constructing the `StandardError`, while still preserving `response.status`.

---

## 3. Security & Dependency Hygiene

### 3.1 `[Minor]` Upstream-controlled text is embedded verbatim in `detail`

**Location:** `src/http-response.ts:42-57`, `src/http-response.ts:152-154`; logging example at `README.md:43`.

**Failure scenario:** A malicious upstream returns ANSI/terminal escape sequences or control characters in its error body. The library embeds them in `ProblemDetails.detail`, and the documentation shows `console.error(problem.detail)`. Terminal escape injection and log forging are possible. HTML injection is also possible if a consumer renders the detail without escaping, though the docs favor JSON serialization.

**Recommended fix:** Strip C0/C1 control characters except `\n` and `\t` when truncating the body, or document that `detail` is untrusted text and must be escaped/sanitized at the presentation boundary.

### 3.2 `[Minor]` Reliance on neverthrow's internal `_unsafeUnwrapErr()`

**Location:** `src/problem-details.ts:471-473`, `src/http-response.ts:156`.

**Failure scenario:** `_unsafeUnwrapErr` is a neverthrow internal-prefixed API. A neverthrow minor update can rename or remove it, breaking this package at compile or runtime. The library also constructs a `Result` only to immediately unwrap it, which is unnecessary.

**Recommended fix:** Extract a private `buildStandardProblem(error, message, timestamp, instance)` helper used by `StandardError.error`, `problemDetails`, and `validateHttpResponse`. Avoid depending on underscore-prefixed APIs.

### 3.3 Dependency assessment

- Only one runtime dependency, `neverthrow@8.2.0`; it is intentionally re-exported, so its public types are part of this package's API. That is a deliberate facade design, but it means neverthrow major upgrades are breaking changes for consumers.
- `vitest` is correctly an optional peer/dev dependency and is externalized from the bundle. See 3.4 for the CJS consequence.
- **No direct injection, unsafe deserialization, `eval`, or prototype-pollution vector found.** `createProblemCatalog` uses `Object.entries` plus `Map`, and the `StandardError` registry is private. The inherited-property issue in 2.2 is a guard-spoofing problem, not prototype pollution.

### 3.4 `[Major]` The advertised CommonJS `./testing` entry point crashes at load time

**Location:** `package.json:18-27`, `src/testing.ts:1`, generated `dist/testing.cjs:2`.

**Failure scenario:** `require("@forge-ahead/errors/testing")` on Node 22 throws `Error: Vitest cannot be imported in a CommonJS module using require(). Please use "import" instead.` because Vitest 5 is ESM-only and the CJS bundle emits `require("vitest")`. This directly contradicts the `require` export condition and acceptance criterion in `specs/errors-result-testing.md:103-104`. Verified against the built package.

**Recommended fix:** Remove the `require` condition (and `.d.cts` mapping) for `./testing` and make it ESM-only, or implement the helpers via a CJS-compatible mechanism. Document that `@forge-ahead/errors/testing` is import-only. Update the spec and README.

---

## 4. Performance & Complexity

### 4.1 `[Major]` Text-only responses are read without any bound, despite the documented 8 KiB limit

**Location:** `src/http-response.ts:71-73`; the module header claims bounded handling at `src/http-response.ts:3-5`. Contradictory docs: `docs/tutorial/tutorial-validate-upstream-responses.md:51`, `docs/how-to/how-to-use-results-with-forge-fetch.md:55`, `docs/explanation/explanation-typed-errors-at-forge-boundaries.md:98-100`, `docs/reference/reference.md:114`.

**Failure scenario:** When a fetch-like response has no readable `body` (common for mocks and some platform wrappers), the code calls `response.text()` and only truncates afterward. A 500 MB upstream error body is fully materialized in memory before the limit applies. The explanation explicitly claims "a hard limit prevents one error response from becoming unbounded memory," which is false on this path. The JSDoc at `src/http-response.ts:128-129` acknowledges the caveat, but the consumer-facing docs do not.

**Recommended fix:** Either (a) do not include upstream body text when no readable stream is available, or (b) require an explicit opt-in such as `allowTextFallback: true`, or (c) if the platform provides `content-length`, refuse bodies above the limit before reading. Add a test proving a large text-only body is not fully consumed when the bound is exceeded. At minimum, correct all docs to state that text-only wrappers are unbounded.

### 4.2 `[Minor]` `truncateErrorBody` allocates an encoding result per code point

**Location:** `src/http-response.ts:42-57`.

**Failure scenario:** With a large configured `maxErrorBodyBytes`, the loop calls `encoder.encode(character)` for every code point. A 5 MB text-only body with a 5 MB limit took ~657 ms in a local probe, versus a single encode being effectively linear with a much lower constant. The default 8 KiB limit hides this, but `maxErrorBodyBytes` is public and may be raised for diagnostics.

**Recommended fix:** Encode once (`const bytes = encoder.encode(text)`), compare `bytes.byteLength` to the limit, and decode `bytes.subarray(0, maxBytes)` with `{ stream: true }` to avoid splitting a code point. This also removes the per-character allocation.

---

## 5. Test Coverage & Docs Gaps

### 5.1 `[Major]` No test validates the built package as consumers use it

**Location:** `scripts/build.sh:4-10`, `package.json:46`, `tsconfig.json:11`, `test/`.

**Failure scenario:** The suite imports `../src/errors` directly and runs with `skipLibCheck: true`, while `pack:check` only runs `npm pack --dry-run` and inspects the tarball. Neither NodeNext declaration resolution nor CJS `require()` is exercised. As a result, both the broken NodeNext declarations (5.2) and the broken CJS `./testing` entry point (3.4) ship undetected.

**Recommended fix:** Add a CI fixture that packs the tarball, installs it into a temporary consumer, and runs:

1. `tsc` with `"module": "NodeNext"`, `"moduleResolution": "NodeNext"`, `skipLibCheck: false`, importing both root and `./testing`;
2. `node --input-type=module -e 'import ...'`;
3. `node -e 'require(...)'` for the root and, if CJS is supported, `./testing`.

Wire this into `npm run check`. This is the highest-leverage test addition because it protects the entire public contract.

### 5.2 `[Major]` NodeNext/Node16 consumers cannot type-check the generated declarations

**Location:** source imports at `src/errors.ts:28-52`, `src/domain-problem.ts:1`, `src/http-response.ts:9-10`, `src/testing.ts:2-7`, `src/testing/internal.ts:2`; declaration generation at `scripts/build.sh:5`; generated `dist/errors.d.ts:8-13`.

**Failure scenario:** A consumer with `"module": "NodeNext"` and `"moduleResolution": "NodeNext"`, `skipLibCheck: false`, imports `@forge-ahead/errors` and gets repeated `TS2834: Relative import paths need explicit file extensions in ECMAScript imports`. Verified. The declarations contain `from "./domain-problem"` etc., which NodeNext ESM resolution rejects.

**Recommended fix:** Use explicit `.js` extensions in relative source imports (`./domain-problem.js`, `../errors.js`, etc.). TypeScript's bundler resolution maps `.js` back to `.ts`, so this works for both builds, and the emitted `.d.ts` becomes NodeNext-compatible. Alternatively bundle declarations with `tsdown`/`rollup-plugin-dts` so no relative imports remain.

### 5.3 `[Minor]` Important error-path branches are untested

**Location:** `src/http-response.ts:83`, `88`, `109-110`, `118`; `src/problem-details.ts:415`.

**Failure scenario:** Coverage confirms these lines/branches are uncovered:

- immediate `done` stream (line 83);
- empty/undefined stream chunk (line 88), which is the no-progress hang in 2.6;
- extra chunk after reaching the exact byte limit (lines 109–110);
- invalid `maxErrorBodyBytes` (line 118), which is the synchronous throw in 2.4;
- the unreachable "Expected StandardError.error…" branch (line 415).

These gaps correspond directly to real bugs, so the suite currently verifies the happy path of the bounded reader rather than its failure behavior.

**Recommended fix:** Add tests for: immediate end-of-stream, empty chunks, a reader that rejects, a stream that ends exactly at the limit mid-character, invalid/zero/negative limits, and a text-only body larger than the limit.

### 5.4 `[Minor]` Tests permanently mutate the global HTTP registry

**Location:** `test/problem-details.test.ts:151`, `162-168`, `288`, `296`.

**Failure scenario:** Tests add statuses 9999, 9001–9003, 8888, and 7777 to the process-global registry and never remove them. Assertions currently use relative sizes, so they pass, but the registry leaks into later tests and any code sharing the process. Adding an assertion on an exact built-in count would make the suite order-dependent.

**Recommended fix:** Snapshot and restore the registry around each test, or refactor `StandardError` to support an injectable registry. A test-only `reset()`/`remove()` on the private registry would also work, but the injectable-registry design is cleaner.

### 5.5 `[Minor]` README and spec overstate CommonJS support

**Location:** `README.md:9`, `specs/errors-result-testing.md:103-104`.

**Failure scenario:** The README says the package "ships ESM and CommonJS entrypoints," and the spec explicitly requires `./testing` for both `import` and `require` consumers. The require path crashes (3.4).

**Recommended fix:** After making `./testing` ESM-only, change the README to distinguish the dual-format root entry point from the ESM-only testing subpath, and update the spec acceptance criterion.

### 5.6 `[Minor]` Docs claim a hard 8 KiB bound that the text fallback does not provide

**Location:** `docs/tutorial/tutorial-validate-upstream-responses.md:51`, `docs/how-to/how-to-use-results-with-forge-fetch.md:55`, `docs/explanation/explanation-typed-errors-at-forge-boundaries.md:98-100`, `docs/reference/reference.md:114`.

**Failure scenario:** Consumers rely on the stated memory/log bound for untrusted upstream bodies. Text-only wrappers read the entire body first (4.1), so the guarantee is false precisely when the wrapper cannot be streamed.

**Recommended fix:** Either fix the fallback as described in 4.1 or explicitly document: "Responses without a readable body are read in full before truncation; callers that cannot stream untrusted bodies should not use this helper on them."

### 5.7 `[Minor]` API reference omits several consumer-visible edge behaviors

**Location:** `docs/reference/reference.md:67`, `71`, `81`, `94`, `97-101`, `114`.

**Failure scenario:** The reference does not document:

- `HttpLikeResponse.body` may be `null` (the type allows it, the table only says "optional");
- invalid `maxErrorBodyBytes` throws synchronously rather than returning `Err`;
- `problemDetails(status, ...)` silently downgrades unregistered statuses to 500;
- `code` string pass-through and the resulting type unsoundness;
- the text-only fallback's unbounded read.

**Recommended fix:** Add these caveats to the reference and link them from the relevant how-to guides.

### 5.8 `[Minor]` No tests cover guard false positives, catalog ambiguity, or definition validation

**Location:** `test/problem-details.test.ts`, `test/problem-catalog.test.ts`, `test/domain-problem.test.ts`.

**Failure scenario:** The suite never tests:

- an `Error` subclass with `status`/`type` (2.1);
- inherited members or throwing getters (2.2);
- `NaN`/`Infinity` status or numeric `timestamp` (2.3);
- a catalog name colliding with another entry's type (2.9);
- empty/NaN definition inputs (2.10).

These are exactly the cases where the public contracts are weakest.

**Recommended fix:** Add a table-driven guard test matrix and catalog/definition validation tests. Keep them in the existing feature test files rather than creating new ones unnecessarily.

---

## Top 3 High-Leverage Refactors

### 1. Make packaging consumer-verified, then fix the two export breakages

Fix NodeNext declarations by using explicit `.js` relative imports (or bundling declarations), and make `./testing` ESM-only with a clear error/documentation path. Add a packed-tarball consumer fixture that runs NodeNext `tsc`, ESM import, and CJS require in CI.

**Why first:** These are `[Major]` failures that block entire classes of consumers, yet they are invisible to the current suite because it imports `src/` directly and uses `skipLibCheck`. The fixture prevents regressions permanently.

### 2. Rewrite `validateHttpResponse`/`readBoundedErrorBody` as one resource-safe, Result-native unit

Address, in one pass: return `Err` instead of synchronously throwing for invalid options; `try/finally` cancel the reader on read/decoder failure; guard against no-progress chunks; handle the exact-limit UTF-8 boundary; bound or explicitly opt out of the text-only fallback; and fall back to a registry title when `statusText` is empty.

**Why second:** This is the library's only I/O path and the one exposed to untrusted upstream data. The current tests cover the happy path but miss every failure branch. A single focused rewrite plus the missing branch tests closes several Majors and prevents socket/memory leaks.

### 3. Redesign the normalization boundary around a strict, well-typed guard and consistent status semantics

Make `isProblemDetails` reject real `Error` instances, require own `type`/`title`/`detail` members, ignore or normalize non-standard extensions rather than rejecting valid problems, and validate `status` as a finite HTTP status. Then unify status preservation and the `{ timestamp?, instance? }` options object across `StandardError.error`, `problemDetails`, and `toProblemDetails`, and replace `_unsafeUnwrapErr()` with a shared direct constructor.

**Why third:** `toProblemDetails` and `toErrorMessage` are the primary public entry points for every caught value. The current false-positive on `Error` subclasses silently destroys messages and produces non-serializable "problems"; the status policy inconsistency silently rewrites explicit HTTP statuses. This refactor fixes the broadest set of minor bugs and makes the library's central abstraction trustworthy.
