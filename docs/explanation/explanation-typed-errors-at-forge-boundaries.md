# Explanation: typed errors at Forge boundaries

Forge applications cross several boundaries
that do not share a single failure convention.
Application code uses TypeScript values,
HTTP services communicate with status codes and bodies,
[resolvers](https://developer.atlassian.com/platform/forge/runtime-reference/forge-resolver/)
return values to a [UI bridge](https://developer.atlassian.com/platform/forge/custom-ui-bridge/invoke/),
[web triggers](https://developer.atlassian.com/platform/forge/runtime-reference/web-trigger/)
produce HTTP responses,
and [asynchronous work](https://developer.atlassian.com/platform/forge/runtime-reference/async-events-api/)
has retry semantics.
`@forge-ahead/errors` supplies one internal vocabulary for those boundaries:
`Result<T, ProblemDetails>`.

## Results make failure part of the contract

A thrown exception has an implicit type-level contract:
any expression might throw any value.
A `Result<T, ProblemDetails>` makes the alternative explicit.
The successful path contains `T`;
the failure path contains a structured document
with an HTTP-oriented status, title, detail, type, optional instance, and extension fields.

This is not an argument against exceptions in every situation.
Runtime failures still occur,
and third-party APIs still throw.
The package’s conversion helpers exist
precisely because application boundaries must normalize those unknown values.
The important design choice is
that the normalized result is visible to the caller
rather than being left as control flow.

## Why Problem Details is the shared error shape

RFC 9457 defines a portable problem-document format for HTTP APIs.
Its standard members support both people and programs:
`title` gives a short summary,
`status` corresponds to the HTTP status,
`detail` gives event-specific context,
`type` identifies the class of problem,
and `instance` can identify a particular occurrence.

Using that shape internally is useful
even before an error becomes an HTTP response.
A resolver can return it to a UI,
a command can log it,
and a web trigger can serialize it as `application/problem+json`.
Extension fields allow application-specific data
without requiring each consumer to adopt a different error class hierarchy.

## Forge makes boundary contracts consequential

Forge resolvers are backend functions invoked through the Forge bridge.
The documented resolver callback signature permits object, string, promise, or `void` results,
and the bridge invocation similarly resolves to an object or `void`.
That flexibility is useful,
but it means an absent value and an unmodeled failure
can be indistinguishable in a broad application contract.
A typed success-or-problem value supplies the distinction deliberately.
See the [Forge resolver](https://developer.atlassian.com/platform/forge/runtime-reference/forge-resolver/)
and [bridge invoke](https://developer.atlassian.com/platform/forge/custom-ui-bridge/invoke/) documentation.

Web triggers sit on a different boundary.
Forge forms the HTTP response from the handler’s return object
and sends a 500 response
when that result is incompatible with the required shape.
A Problem Details adapter is
therefore a deliberate translation
from an application result
into a valid HTTP response;
it is not merely an error-formatting preference.
The [web-trigger event reference](https://developer.atlassian.com/platform/forge/events-reference/web-trigger/)
defines that response contract.

Async events have yet another meaning for failure.
Forge retries failed asynchronous event delivery within a retention window,
and a handler can request a retry by returning `InvocationError`.
An operational upstream failure might therefore need two representations:
Problem Details for diagnostics
and an `InvocationError` for retry control.
The package does not replace Forge retry policy;
it helps preserve the diagnostic information that informs that policy.
The [Async Events API](https://developer.atlassian.com/platform/forge/runtime-reference/async-events-api/)
documents retries and `InvocationError`.

## HTTP normalization protects both context and resources

An upstream non-OK response contains valuable diagnostics,
but blindly copying its body into an error object can be expensive or unsafe.
`validateHttpResponse` preserves the actual upstream status and status text
and retains a limited amount of response-body detail.
For readable bodies,
it stops reading and cancels the stream
when the configured byte limit is reached,
and releases the reader lock on every exit path.
Invalid limits return an error result rather than throwing,
and malformed streams settle instead of hanging.
The default limit is 8 KiB.

That behavior reflects a trade-off.
Enough upstream context usually makes an incident diagnosable,
while a byte limit prevents the retained detail from becoming an unbounded log payload.
The bound applies to streamed bodies, where reading can actually be stopped.
Text-only Forge wrappers expose no stream:
their body is skipped unless the caller opts in with `allowTextFallback`,
because reading one materialises the whole response before any truncation.
The fallback status for body-reading failures is separate
because an inability to read diagnostics is
not necessarily the same failure as the upstream response itself.

## Some failures are invisible to the transport status

HTTP status alone does not describe every Forge failure.
Jira and Confluence send rate-limit evidence in headers on a `429`,
and GraphQL field errors can arrive with a successful `200` status
and an `errors` array in the body.
A transport-only check therefore misses two things the application needs
to decide what to do next.

The response contract makes headers optional,
and `validateHttpResponse` preserves a `retryAfter` extension plus a
`rateLimit` extension when the relevant headers are present.
`adaptGraphQLResult` applies the same transport validation,
then parses the envelope and maps GraphQL `errors` into a problem.
Both helpers retain structured evidence;
neither chooses a backoff schedule or decides whether partial data is usable.
Those policies stay with the application,
along with `asUser()` consent handling and mapping a delay to `InvocationError`.
The [Forge error shapes research](../../specs/forge-error-shapes-research.md)
records the upstream header and payload shapes behind these decisions.

## Registry snapshots protect shared behavior

`StandardError` contains a registry of conventional HTTP error titles.
The built-in titles are static data and the runtime registry is created lazily
on first lookup, so importing the package performs no registration work.
The `types` getter returns a snapshot rather than the mutable internal map.
This keeps inspection convenient
while preventing accidental mutations from changing
how unrelated calls construct errors.

A process-global registry is a poor home for application-specific statuses.
Forge runs on a managed Node.js runtime that reuses the module cache across warm
invocations, and separate tenants can be served by the same warm process.
A registration made while handling one request therefore outlives that request
and can change how an unrelated tenant's errors are titled.
Calling `StandardError.add()` is an explicit opt-in with those process-wide
effects, and it refuses to replace a built-in status.

The recommended pattern is to keep app-specific statuses in an isolated
registry and scope it to the code that needs it:

```ts
import {
  createStandardErrorRegistry,
  type StandardErrorRegistry,
} from "@forge-ahead/errors";

const registry: StandardErrorRegistry = createStandardErrorRegistry();
registry.add(599, "Upstream Connection Failed");

// Use the registry directly, or inject it into the shared lookup.
return registry
  .getOrDefault(599)
  .error("The upstream service refused the connection");
```

For the full tree-shaking and lazy-registration rationale, including what is and
is not known about Forge cold starts, see the
[lazy registration guidance](../../specs/lazy-registration-guidance.md).

## Diagnostics cross the boundary only on request

A normalized problem is deliberately compact.
A stack trace, a nested cause chain, and custom error properties
are useful while diagnosing a failure,
but they are also internal detail that may carry file paths or application data.
`toProblemDetails` and `problemResult` therefore omit them by default.

Opting in with `diagnostics` attaches a bounded `diagnostics` extension:
a sanitised stack, a cause chain that stops at a depth limit or a repeated
ancestor, and JSON-safe custom properties.
Because the extension is part of the problem document,
the caller decides which boundary receives it.
Log it server-side and return the compact problem to a client;
see [How to log diagnostic details in the Forge Developer Console](../how-to/how-to-log-diagnostic-details.md).

The same separation appears throughout the package:
normalize unknown failures at the edge,
retain structured context,
and make the value that crosses the next boundary explicit.
