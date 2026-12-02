# How to handle rate limits and GraphQL errors

Use this pattern
when a Forge resolver calls Jira, Confluence, or `requestGraph`
and the application must distinguish a transport failure
from a rate-limited request or a GraphQL execution error.

`validateHttpResponse` already handles ordinary non-OK responses.
Two Forge shapes need extra evidence:

- a `429` response carries retry and rate-limit information in headers;
- a GraphQL response can carry an `errors` array with HTTP `200`.

`@forge-ahead/errors` preserves both without deciding your retry or
partial-data policy.

## Preserve rate-limit metadata from a 429

`HttpLikeHeaders` is optional on `HttpLikeResponse`.
A real `Response` from `requestJira`, `requestConfluence`, or Forge `fetch`
already satisfies the contract, so pass it through unchanged.
`validateHttpResponse` copies the relevant headers into the problem:

```ts
import api, { route } from "@forge/api";
import {
  validateHttpResponse,
  type HttpProblemDetails,
} from "@forge-ahead/errors";

type ReadIssueResult =
  | { ok: true; issue: unknown }
  | { ok: false; problem: HttpProblemDetails };

export async function readIssue(issueKey: string): Promise<ReadIssueResult> {
  const result = await validateHttpResponse(
    await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}`),
    `read Jira issue ${issueKey}`,
  );

  if (result.isErr()) {
    const problem = result.error;

    // A 429 problem carries retryAfter and rateLimit when the upstream sent them.
    if (problem.status === 429) {
      console.warn(
        JSON.stringify({
          retryAfter: problem.retryAfter,
          rateLimit: problem.rateLimit,
        }),
      );
    }
    return { ok: false as const, problem };
  }

  return { ok: true as const, issue: await result.value.json() };
}
```

`retryAfter` is a number of seconds when the header held a delay,
or an ISO 8601 timestamp when it held a date.
`rateLimit` carries `reason`, `limit`, `remaining`, `resetAfterSeconds`,
and `policy` when the corresponding headers were present.
Jira and Confluence send `X-RateLimit-Reset` as an ISO 8601 timestamp;
Forge platform throttling sends it as seconds since the Unix epoch.
The helper handles both.

## Map GraphQL errors returned with HTTP 200

Use `adaptGraphQLResult` instead of calling `response.json()` directly.
It validates the transport first, then maps a non-empty `errors` array
to a problem whose `status` records the upstream `200`:

```ts
import api from "@forge/api";
import { adaptGraphQLResult, type ProblemDetails } from "@forge-ahead/errors";

type JiraIssue = {
  issue: { key: string; summary: string };
};

type ResolverResult =
  | { ok: true; data: JiraIssue | undefined }
  | { ok: false; problem: ProblemDetails };

export async function getIssueSummary(
  issueKey: string,
): Promise<ResolverResult> {
  const result = await adaptGraphQLResult<JiraIssue>(
    await api.asApp().requestGraph(
      `query Issue($key: String!) {
        issue(key: $key) { key summary }
      }`,
      { key: issueKey },
    ),
    `query Jira issue ${issueKey}`,
  );

  return result.match(
    (payload) => ({ ok: true as const, data: payload.data }),
    (problem) => ({ ok: false as const, problem }),
  );
}
```

The adapter:

- returns the transport problem for a non-OK response,
  including any rate-limit metadata;
- returns `GraphQLProblemDetails` when the body has a non-empty `errors` array,
  with `detail` from the first message and every entry in `graphqlErrors`;
- returns the parsed `GraphQLResponse<T>` when there are no errors;
- returns a `502` problem for malformed JSON, a non-object body,
  or a malformed `errors` member instead of throwing.

By default, a response with both `data` and `errors` is a failure
and the partial data is discarded.
Pass `{ allowPartialData: true }` if your application has a deliberate policy
for using that data:

```ts
const result = await adaptGraphQLResult<JiraIssue>(
  response,
  "query Jira issue",
  { allowPartialData: true },
);
```

Sending a GraphQL problem as an HTTP response needs care.
The problem's `status` is `200` because that was the upstream transport status.
Either send an HTTP `200` response,
or rewrite both the HTTP status and the `status` member together.

## Keep policy in the application

The package preserves evidence; it does not make the operational decision:

- **Retry policy stays yours.** A Jira burst `Retry-After: 1` is a minimum.
  Choose backoff, jitter, idempotency, retry caps, and how to handle a date
  rather than a delay.
- **Async event retries stay yours.** If a failure should request a Forge retry,
  map the delay to `InvocationError({ retryAfter })` yourself. Forge caps
  `retryAfter` at 900 seconds.
- **Partial-data policy stays yours.** Use `allowPartialData` only when the
  application can use a response that contains both data and errors.
- **`asUser()` consent handling stays yours.** A `401` that prompts the consent
  flow is still an application concern.
- **Presentation stays yours.** GraphQL messages and upstream detail are
  sanitised but still untrusted. Escape them at any presentation boundary,
  and do not return internal detail to unauthenticated web-trigger callers.

For the upstream shapes behind these rules, see
[Forge error shapes research](../../specs/forge-error-shapes-research.md).
For the API details, see the
[API reference](../reference/reference.md#graphql-response-adaptation).
