# How to return Problem Details from a Forge web trigger

Use this pattern
when a [Forge web trigger](https://developer.atlassian.com/platform/forge/runtime-reference/web-trigger/)
must return a valid HTTP response
for expected validation or domain failures.

Forge web-trigger handlers must return a response object containing `statusCode`;
an incompatible handler result is converted by Forge into a 500 response.
The response body is a string and header values are arrays of strings.
See the [Forge web-trigger event reference](https://developer.atlassian.com/platform/forge/events-reference/web-trigger/).

## Build a Problem Details response adapter

```ts
import {
  problemDetails,
  toProblemDetails,
  validateHttpResponse,
  type ProblemDetails,
} from "@forge-ahead/errors";

type WebTriggerResponse = {
  statusCode: number;
  statusText: string;
  headers: Record<string, string[]>;
  body: string;
};

function problemResponse(problem: ProblemDetails): WebTriggerResponse {
  return {
    statusCode: problem.status ?? 500,
    statusText: problem.title ?? "Internal Server Error",
    headers: {
      "Content-Type": ["application/problem+json"],
    },
    body: JSON.stringify(problem),
  };
}
```

## Map expected failures to a response

Convert malformed input into a fixed 400 Problem Details response at the handler boundary.
Use a message you control: do not reflect the parser's message, which may quote the request body.

```ts
export async function trigger(request: {
  body?: string;
  method: string;
}): Promise<WebTriggerResponse> {
  if (request.method !== "POST") {
    return problemResponse(problemDetails(405, "Only POST is supported"));
  }

  let input: unknown;
  try {
    input = JSON.parse(request.body ?? "{}");
  } catch {
    return problemResponse(
      problemDetails(400, "Request body must be valid JSON"),
    );
  }

  try {
    const widget = await createWidget(input);

    return {
      statusCode: 201,
      statusText: "Created",
      headers: { "Content-Type": ["application/json"] },
      body: JSON.stringify(widget),
    };
  } catch (error) {
    return internalErrorResponse(error, "create widget");
  }
}
```

One status policy applies across the package: an explicitly supplied status is preserved,
even when the package does not register it.
Unregistered statuses use the generic title `Unknown Error`.
`StandardError.getOrDefault` is the only API that substitutes 500,
because it is a registry lookup rather than a constructor.

## Do not return internal detail to callers

Forge does not authenticate web-trigger URLs.
A `detail` that describes an internal failure can disclose file paths,
upstream responses, or credentials.
Build the diagnostic problem for the log, then return a message you control:

```ts
function internalErrorResponse(
  error: unknown,
  context: string,
): WebTriggerResponse {
  const problem = toProblemDetails(error, { context });

  // Forge backend console output appears in Developer Console Logs and
  // through `forge logs`.
  console.error(
    JSON.stringify({ status: problem.status, detail: problem.detail }),
  );

  return problemResponse(problemDetails(500, "An unexpected error occurred."));
}
```

Treat `detail` as untrusted text even after the package has sanitised it.
The package removes control characters and redacts common credential shapes,
but it cannot know which values your app considers sensitive.
Use a fixed caller-facing message for unexpected failures,
and escape `detail` at any presentation boundary.
If a domain failure is genuinely safe to disclose,
return it explicitly, for example
`problemResponse(problemDetails(problem.status, problem.detail))`.

## Preserve an upstream HTTP failure

When the web trigger calls an upstream HTTP service,
use `validateHttpResponse` before decoding its body:

```ts
const response = await fetch("https://example.test/widgets");
const result = await validateHttpResponse(response, "create widget");

return result.match(
  async (upstreamResponse) => ({
    statusCode: 201,
    statusText: "Created",
    headers: { "Content-Type": ["application/json"] },
    body: JSON.stringify(await upstreamResponse.json()),
  }),
  (problem) => {
    // The upstream body can contain internal detail. Log it server-side.
    console.error(JSON.stringify(problem));

    return problemResponse(
      problemDetails(
        problem.status ?? 502,
        "The upstream service rejected the request.",
      ),
    );
  },
);
```

The problem emitted by `validateHttpResponse` preserves the upstream status and status text for the log,
including an unregistered upstream status.
The response above keeps the upstream status but replaces the title and detail.
When the upstream response has an empty `statusText`,
the logged title falls back to the registered title or `Unknown Error`.
For a streamed body, the retained upstream body slice is capped at 8 KiB
before sanitisation;
pass `{ maxErrorBodyBytes }`
when a different positive safe-integer limit is needed.
Forge wrappers that expose only `text()` are not read by default.
If you need their body detail, pass `{ allowTextFallback: true }`:
the whole body is materialised before truncation, so this bounds the detail
but not memory, transfer, or time. Avoid it for untrusted or very large bodies.

The package removes control characters and redacts common credential shapes
from the upstream detail before it enters the problem document,
but that redaction is not exhaustive.
Do not return upstream detail to unauthenticated callers.

## Keep authentication separate

Forge does not authenticate web-trigger URLs.
Authenticate incoming requests according to the calling system’s scheme
before performing protected work.
The [Forge web-trigger documentation](https://developer.atlassian.com/platform/forge/runtime-reference/web-trigger/)
describes this platform behavior.
