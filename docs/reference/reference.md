# API reference

`@forge-ahead/errors` is a Node.js 22+ TypeScript package that exposes ESM and CommonJS entrypoints.

## Result utilities (neverthrow re-exports)

The package re-exports these `neverthrow` symbols:

| Export                                | Description                                               |
| ------------------------------------- | --------------------------------------------------------- |
| `ok`, `err`                           | Create synchronous `Result` values.                       |
| `okAsync`, `errAsync`                 | Create `ResultAsync` values.                              |
| `Result`, `ResultAsync`               | Synchronous and asynchronous result types.                |
| `fromThrowable`, `fromAsyncThrowable` | Convert throwing functions to result-producing functions. |
| `fromPromise`, `fromSafePromise`      | Convert promises to result values.                        |
| `safeTry`                             | Compose result-returning generators.                      |

`Result` and `ResultAsync` are re-exported types as well as values: they are part of this package's public surface, so consumer code may name them in its own signatures. Removing or replacing a re-export is a breaking change. Problem construction is implemented directly rather than by calling an underscore-prefixed `neverthrow` method, so a minor library upgrade cannot break it.

## Core Problem Details types and utilities

### `ProblemDetails`

RFC 9457-compatible problem document shape.

| Property         | Type      | Required |
| ---------------- | --------- | -------- |
| `type`           | `string`  | No       |
| `title`          | `string`  | No       |
| `status`         | `number`  | No       |
| `detail`         | `string`  | No       |
| `instance`       | `string`  | No       |
| `timestamp`      | `string`  | No       |
| `code`           | `number`  | No       |
| extension member | `unknown` | No       |

`timestamp` and `code` are package extensions rather than RFC 9457 members. `isProblemDetails` validates only the standard members (`type`, `title`, `status`, `detail`, `instance`). Extension members, including a non-string `timestamp` or a string `code`, pass through unchanged and do not cause an otherwise valid problem to be rejected. Use `isProblemDetailsWithCode` when numeric access to `code` is required.

### `StandardProblemDetails`

Package-generated Problem Details. `type`, `title`, `status`, `detail`, and `timestamp` are required. When the caller omits `timestamp`, the package generates a canonical UTC ISO-8601 value. A caller-supplied `timestamp` is preserved unchanged; callers are responsible for its format.

### `DiagnosticOptions`

Optional diagnostic metadata accepted by `StandardError.error` and `problemDetails`.

| Property    | Type     | Description                                                                                      |
| ----------- | -------- | ------------------------------------------------------------------------------------------------ |
| `timestamp` | `string` | Caller-supplied timestamp, preserved unchanged. When omitted, the package generates a UTC value. |
| `instance`  | `string` | URI reference identifying this specific occurrence. It is never interpreted as a timestamp.      |

```ts
import { problemDetails, StandardError } from "@forge-ahead/errors";

const result = StandardError.getOrDefault(404).error("Workspace not found", {
  instance: "/workspaces/42",
});
const problem = problemDetails(404, "Workspace not found", {
  instance: "/workspaces/42",
});
```

Use the options form: the removed positional `(timestamp, instance)` form made it too easy to record an instance URI as the timestamp.

### `ProblemNormalizationOptions`

Options accepted by `toProblemDetails` and `problemResult` in place of the positional `status` and `context` arguments.

| Property      | Type                                  | Description                                                                                         |
| ------------- | ------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `status`      | `number`                              | Status for a newly created problem. Defaults to `500`; an unregistered status is preserved.         |
| `context`     | `string`                              | Short operation description prepended to the extracted message.                                     |
| `diagnostics` | `boolean \| DiagnosticCaptureOptions` | Capture diagnostic extensions. `true` uses the defaults; an object customises them. Off by default. |

```ts
import { toProblemDetails } from "@forge-ahead/errors";

const problem = toProblemDetails(error, {
  status: 502,
  context: "loading widget",
  diagnostics: { properties: true },
});
```

### `DiagnosticCaptureOptions`

| Property         | Type      | Default | Behaviour                                                             |
| ---------------- | --------- | ------- | --------------------------------------------------------------------- |
| `stack`          | `boolean` | `true`  | Include a sanitised stack trace.                                      |
| `properties`     | `boolean` | `false` | Include own enumerable custom properties of the error and each cause. |
| `maxCauseDepth`  | `number`  | `5`     | Maximum nested causes retained after the root error.                  |
| `maxStackLength` | `number`  | `4096`  | Maximum characters retained from each stack.                          |

A non-negative safe integer is required for the numeric bounds; any other value falls back to the default rather than throwing from a catch block.

### `ProblemDiagnostics` and `CauseDiagnostics`

`ProblemDiagnostics` is attached to a generated problem as the `diagnostics` extension member only when capture is requested. It is not part of the compact default document.

| `ProblemDiagnostics` member | Type                                 | Description                                                        |
| --------------------------- | ------------------------------------ | ------------------------------------------------------------------ |
| `stack`                     | `string` (optional)                  | Sanitised root stack.                                              |
| `properties`                | `Record<string, unknown>` (optional) | JSON-safe custom properties of the root error.                     |
| `causes`                    | `CauseDiagnostics[]` (optional)      | Nested causes, nearest first.                                      |
| `causesTruncated`           | `boolean` (optional)                 | Present when the chain exceeded the depth or repeated an ancestor. |

A `CauseDiagnostics` entry contains optional `name`, `message`, and `stack` strings, plus optional JSON-safe `properties`. A non-`Error` cause is represented by its message so the chain is not silently lost.

Capture is defensive and bounded:

- C0 and C1 control characters other than newline and tab are removed from captured text, and stacks and messages are length-bounded.
- Cause chains stop at `maxCauseDepth` and when a cause repeats an ancestor, so a cyclic or very deep chain stays serialisable.
- Custom properties are read from own enumerable data properties; accessors and proxy traps are never invoked. Values are converted to JSON-safe data: `BigInt` becomes a string, `Date` becomes an ISO string, functions and symbols are omitted, circular references become `"[Circular]"`, and nesting, key count, and array length are capped.
- Every advertised field survives `JSON.stringify`.

Diagnostics are opt-in because they may contain internal paths or application data. Log them server-side; do not return them to untrusted callers. See [How to log diagnostic details in the Forge Developer Console](../how-to/how-to-log-diagnostic-details.md).

### `ValidationError`

A field-level error.

| Property  | Type     |
| --------- | -------- |
| `field`   | `string` |
| `reason`  | `string` |
| `message` | `string` |

### `ValidationProblemDetails`

A `ProblemDetails` value with a required `errors: ValidationError[]` member.

### `StandardError`

`StandardError` associates an HTTP status with a title and produces `Result<never, StandardProblemDetails>` values.

| Member         | Signature                                                      | Behavior                                                                                                                                                                                                            |
| -------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| constructor    | `new StandardError(status, title)`                             | Creates an immutable status/title pair.                                                                                                                                                                             |
| `status`       | `number`                                                       | HTTP status associated with the instance.                                                                                                                                                                           |
| `title`        | `string`                                                       | Human-readable title associated with the instance.                                                                                                                                                                  |
| `type`         | `string` getter                                                | `https://httpstatuses.io/{status}`.                                                                                                                                                                                 |
| `error`        | `(message, options?) => Result<never, StandardProblemDetails>` | Produces an error result. `options` accepts an optional `timestamp` and `instance`. When `timestamp` is omitted, it generates a canonical UTC ISO-8601 timestamp; a supplied timestamp is passed through unchanged. |
| `add`          | `(status, title) => void`                                      | Registers an app-specific status on the shared registry. Process-wide and persistent across warm invocations. Throws for a built-in status.                                                                         |
| `getOrDefault` | `(statusCode, registry?) => StandardError`                     | Registry lookup: returns a registered entry or the 500 entry. Pass an isolated registry to keep app-specific statuses out of the shared defaults.                                                                   |
| `types`        | `ReadonlyMap<number, StandardError>` getter                    | Returns an isolated snapshot of the registry. The built-in registry is initialised on first access.                                                                                                                 |
| `toExitCode`   | `(statusCode) => number`                                       | Maps 2xx to `0` and 4xx/5xx to `1`. Throws `RangeError` for 1xx, 3xx, and invalid statuses.                                                                                                                         |

The registry contains the package's supported IANA 4xx and 5xx statuses. Status 418 is not pre-registered. `getOrDefault(418)` returns the 500 entry, while a directly constructed `new StandardError(418, "I'm a teapot")` retains 418.

Importing the package does not populate the registry. Built-in definitions are static data, and the default registry is created lazily on first lookup. This keeps unused registry code out of consumer bundles and avoids import-time mutation; see the [lazy registration guidance](../../specs/lazy-registration-guidance.md) for the reasoning and its limits.

### `StandardErrorRegistry`

An isolated HTTP status registry returned by `createStandardErrorRegistry()`.

| Member         | Signature                                   | Behavior                                                                                     |
| -------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `types`        | `ReadonlyMap<number, StandardError>` getter | Returns an isolated snapshot of this registry. Mutating it does not change the registry.     |
| `add`          | `(status, title) => void`                   | Adds or replaces a status in this registry only. Built-in overrides are safe here.           |
| `getOrDefault` | `(statusCode) => StandardError`             | Returns a registered entry or this registry's 500 entry. It does not construct error values. |
| `titleFor`     | `(status) => string`                        | Returns the registered title, or `Unknown Error` for an unregistered status.                 |

### `createStandardErrorRegistry`

```ts
function createStandardErrorRegistry(): StandardErrorRegistry;
```

Creates a new registry containing the package's built-in statuses. Use it for app-specific statuses instead of mutating the shared registry:

```ts
import {
  createStandardErrorRegistry,
  StandardError,
} from "@forge-ahead/errors";

const registry = createStandardErrorRegistry();
registry.add(599, "Upstream Connection Failed");

// Use the isolated lookup directly.
const upstream = registry.getOrDefault(599).error("upstream refused");

// Or inject it into the shared lookup.
const sameUpstream = StandardError.getOrDefault(599, registry).error(
  "upstream refused",
);
```

`StandardError.add()` is still available as an explicit process-wide opt-in. On Forge, Node.js module state survives warm invocations, so a status registered that way can outlive the request that added it and affect later tenants. Prefer an isolated registry. Built-in statuses cannot be replaced through the shared `add()` or through a mutated `types` snapshot.

One status policy applies to every constructor and converter: an explicitly supplied status is preserved in the emitted problem, even when the package does not register it. Only `getOrDefault` substitutes 500, and it is documented as a lookup rather than a constructor. Registered statuses use their canonical title; unregistered statuses use the generic title `Unknown Error`.

### Problem Details conversion helpers

| Export             | Signature                                                                                                                                                                                         | Behavior                                                                                                                                                                                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `isProblemDetails` | `(error: unknown) => error is ProblemDetails`                                                                                                                                                     | Returns true for a non-array object with at least one own data property among the standard members and valid member types; `status` must be a finite integer. Error instances, inherited members, and accessors are rejected without invoking getters.              |
| `toErrorMessage`   | `(error: unknown) => string`                                                                                                                                                                      | Selects Problem Details detail/title, `Error.message`, a non-empty string, or a safe fallback. An empty or unreadable `Error` message falls back to the standard unexpected-error message.                                                                          |
| `toProblemDetails` | `(error: unknown, status?: number, context?: string) => ProblemDetails` or `(error: unknown, options: ProblemNormalizationOptions) => ProblemDetails`                                             | Passes through Problem Details; otherwise creates a standard problem using the supplied status (500 by default) and optional context. The status is preserved even when unregistered. Request diagnostics with the options form; see `ProblemNormalizationOptions`. |
| `problemResult`    | `<T = never>(error: unknown, status?: number, context?: string) => Result<T, ProblemDetails>` or `<T = never>(error: unknown, options: ProblemNormalizationOptions) => Result<T, ProblemDetails>` | Wraps `toProblemDetails` in an error result and accepts the same two call shapes.                                                                                                                                                                                   |
| `problemDetails`   | `(status: number, message: string, options?: DiagnosticOptions) => StandardProblemDetails`                                                                                                        | Produces an unwrapped package-generated problem document for the exact status supplied. It generates a canonical UTC ISO-8601 timestamp when omitted and otherwise passes the supplied timestamp through unchanged.                                                 |

`toProblemDetails` passes genuine Problem Details through unchanged. Ordinary and subclassed `Error` instances are never mistaken for problems, even when they carry `status` or `type` members, so their messages survive normalisation. Diagnostics are captured only when normalising a thrown `Error`; an existing Problem Details value passes through by identity even when `diagnostics` is set.

## HTTP response adaptation

### `HttpLikeResponse`

Fetch-compatible response contract accepted by `validateHttpResponse`.

| Member       | Type                                              |
| ------------ | ------------------------------------------------- |
| `ok`         | `boolean`                                         |
| `status`     | `number`                                          |
| `statusText` | `string`                                          |
| `body`       | Optional or null readable body with `getReader()` |
| `text`       | `() => Promise<string>`                           |

### `ValidateHttpResponseOptions`

| Property            | Type      | Default | Constraint                                                                                                                                    |
| ------------------- | --------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `maxErrorBodyBytes` | `number`  | `8192`  | Positive safe integer. Invalid values produce an error result, even for an OK response.                                                       |
| `allowTextFallback` | `boolean` | `false` | Allow reading responses without a readable body. The whole body is materialised before truncation; memory, transfer and time are not bounded. |

### `validateHttpResponse`

```ts
function validateHttpResponse<T extends HttpLikeResponse>(
  response: T,
  context: string,
  status?: number,
  options?: ValidateHttpResponseOptions,
): ResultAsync<T, ProblemDetails>;
```

An `ok` response produces `Ok<T>`. A non-OK response produces a Problem Details error using the response's actual status and status text, so an unregistered upstream status is preserved just as it is by `problemDetails` and `toProblemDetails`. When `statusText` is empty, the registered title is used, falling back to `Unknown Error` for an unregistered status.

The function never throws synchronously: invalid options produce an error result even when `response.ok` is true. A readable error body is consumed up to the configured byte limit, cancelled when additional data remains or reading/decoding fails, and its lock is released on every exit path. Endlessly empty chunks and invalid UTF-8 produce an error result instead of hanging or emitting a replacement character.

Responses without a readable body are skipped unless `allowTextFallback` is set. With that opt-in, `text()` is read in full and then truncated to the byte budget: the retained detail is bounded, but memory, transfer, and time are not. Errors while reading, decoding, or validating options use fallback status 502 unless `status` is supplied.

For the Web Streams and UTF-8 reasoning behind these guarantees, see [bounded error-body research](../../specs/bounded-error-body-research.md).

## Shell helpers

### `ShellExitCodes`

`ShellExitCodes` is a `ReadonlyMap<number, string>` documenting common shell exit-code meanings. It is descriptive data; it does not perform process termination. The export is read-only at the type level, so a consumer cannot replace an entry for every importer in the process.

### `StandardError.toExitCode`

`StandardError.toExitCode(status)` maps a completed HTTP outcome to a shell exit code:

| Status            | Exit code | Meaning                                                     |
| ----------------- | --------- | ----------------------------------------------------------- |
| 2xx               | `0`       | Success                                                     |
| 4xx, 5xx          | `1`       | Error; prevents shell-script continuation                   |
| 1xx, 3xx, invalid | throws    | `RangeError`; there is no unambiguous success-or-error code |

Use the method only for a status that represents the process outcome. A redirect or informational status is not a success or a failure by itself, so the method throws instead of silently exiting with the wrong code. Application-defined problem codes are separate from HTTP statuses and shell exit codes; map them at the CLI boundary as described in [How to create a downstream error registry](../how-to/how-to-create-a-downstream-error-registry.md).
