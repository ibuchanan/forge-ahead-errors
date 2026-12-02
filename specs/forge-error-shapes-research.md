# Research: Forge / Atlassian error shapes and RFC 9457 mapping

Research date: 2026-12-01. Primary sources only; `[Sn]` labels resolve to the source list at the end. Local code references are to `src/http-response.ts`.

## 1. `@forge/api` response shapes

`fetch`, `requestJira`, `requestConfluence`, and `requestGraph` all return `Promise<Response>`; Forge's `fetch` is a partial undici implementation and the Atlassian-bound variants inject `Authorization` from the context-bound call [S1][S2][S3][S4]. Docs show `const result = await api.asApp().requestJira(path); result.status`, and examples call `response.json()`/`response.text()` [S2][S5]. Ordinary HTTP failures therefore **do not throw**: callers get a normal `Response` with `status`, `ok`, `headers`, and body readers, and must branch on `status`/`ok` themselves [S2][S5].

`asUser()` is the exception: without a grant the request is sent with no valid `Authorization` header; if the API replies `401` an `Error` is thrown, which when uncaught prompts the consent flow and re-initializes the app [S2][S4]. Calling an operation that does not support OAuth 2.0 with `asUser()` returns `401` [S6]. Frontend `@forge/bridge` `requestJira`/`requestConfluence` also resolve to a WHATWG `Response`, always as the current user; missing product permission yields `403` even with correct scopes [S5][S24].

## 2. Product REST error bodies

Jira uses standard status codes; an error response body may be an "ErrorCollection": `errorMessages: string[]`, `errors: {[field: string]: string}`, optional `status: integer` [S7]. Example: `{"errorMessages":[],"errors":{"projectKey":"A project with that project key already exists."}}` — notably returned with HTTP `200` by project validation [S8].

Confluence returns an envelope such as `{"statusCode":404,"data":{"authorized":false,"valid":false,"errors":[{"message":{"translation":"This is an example error message.","args":[]}}],"successful":false},"message":"..."}` [S9]. Some endpoints define structured `errors` with stable `code` plus `statusCode` (for example `503 SERVICE_UNAVAILABLE`, `504 REQUEST_TIMEOUT`) and warn that platform `401`/`403`/`429` may not carry that envelope at all [S10].

## 3. GraphQL error envelopes

`requestGraph(query, variables, headers)` returns a `Response`; Forge documents that successful queries put results in `data` and any errors in an `errors` array [S4]. The GraphQL spec requires `errors` when errors were raised, allows `data` alongside them, and defines each error as a map with required `message` plus optional `locations` and `path` [S11]. GraphQL-over-HTTP states that field errors encountered during execution still yield `200 OK`, and recommends `200`/`294` when `data` and `errors` coexist [S12]. Confluence's gateway adds that an HTTP `429` applies to the whole request and "will not appear as a GraphQL error" [S13]. Consequently `response.ok === true` says nothing about GraphQL correctness.

## 4. Rate limiting and 429 shapes

Jira sends `RateLimit-Reason` only on `429`, with scopes `jira-burst-based`, `jira-per-issue-on-write`, `jira-quota-global-based`, `jira-quota-tenant-based`; `Retry-After` on `429` and some transient `503`; `X-RateLimit-Reset` (ISO 8601) only on `429`; `X-RateLimit-Remaining`; and structured `RateLimit`/`RateLimit-Policy` (`q`, `w`, `r`, `t`) plus `Beta-*` variants. Burst limits always return `Retry-After: 1`, which must be treated as a minimum [S14].

Confluence sends `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset` (ISO 8601), `X-RateLimit-NearLimit`, `RateLimit-Reason` (`conf-global-based`/`conf-tenant-based`; its example shows `confluence-quota-global-based`), `Retry-After` on `429` only, and `Beta-RateLimit(-Policy)`. Example `429`: `Retry-After: 1847`, `X-RateLimit-Reset: 2025-10-08T15:00:00Z` [S15]. Its GraphQL gateway instead uses a `RETRY-AFTER` timestamp such as `2021-05-10T11:00Z` [S13].

`Retry-After = HTTP-date / delay-seconds`, where `delay-seconds` is a non-negative decimal integer [S16]. Parsers must accept both numeric seconds and dates.

Forge platform throttling differs: web-trigger responses include `X-Ratelimit-Limit/Remaining/Reset` where reset is **seconds since epoch**, and callers retry after `X-Ratelimit-Reset` [S17][S19]. Bridge `invoke` 429s surface as a thrown error with `statusCode`/`status` 429; with `rateLimitProperties: true`, `metadata.rateLimitProperties.rateLimitReset` is again epoch seconds [S18][S17]. A web-trigger handler must return `{ statusCode, body?, headers?, statusText? }`; an incompatible result becomes `500` [S19].

Frontend `@forge/bridge` calls run in the browser, so only CORS-safelisted response headers are readable unless `Access-Control-Expose-Headers` lists them; Atlassian engineering recommends reading rate-limit headers in a backend resolver with `@forge/api` [S20][S21].

## 5. Async events / `InvocationError`

Async events are auto-retried with exponential backoff up to ~15 minutes inside a 24-hour retention window (extendable to 96 hours for platform errors). A consumer requests a retry by returning `InvocationError({retryAfter, retryReason, retryData})`; `retryAfter` is capped at 900 seconds and reasons include `FUNCTION_RETRY_REQUEST` and `FUNCTION_UPSTREAM_RATE_LIMITED`; retried events carry `retryContext` [S22]. An upstream `Retry-After` can feed `retryAfter` directly [S22].

## 6. Gaps in the current helper and proposed mapping

`validateHttpResponse` accepts only `ok`, `status`, `statusText`, optional `body`, and `text()`; it returns `ok(response)` immediately when `ok` is true, and on non-2xx builds a problem from status, statusText, and a bounded body string. It never reads `headers` or parses JSON. Invisible to it: all retry/rate-limit headers, GraphQL `errors[]` on `200`, and Jira validation `errors` on `200`.

RFC 9457 defines `type` (URI, primary identifier, default `about:blank`), advisory `status` (must match an emitted HTTP status), stable `title`, occurrence-specific `detail`, `instance`, and extension members that clients MUST ignore when unrecognized; extension names should start with a letter, be at least three characters, and use letters/digits/`_`; problem types may specify `Retry-After` [S23]. Minimal compatible extensions:

- `retryAfter?: number | string` — numeric seconds or an HTTP-date/ISO timestamp, normalized from `Retry-After` or epoch-second reset headers; document the unit in the type URI.
- `rateLimit?: { reason?: string; limit?: number; remaining?: number; resetAfterSeconds?: number; policy?: string }` — from `RateLimit-Reason` and the `X-RateLimit-*`/`RateLimit*` families.
- GraphQL adapter: `type` under an app-controlled URI, `title: "GraphQL execution errors"`, `status: 200` (advisory; HTTP was 200), `detail` from the first `message`, plus `graphqlErrors: [{message, path?, locations?}]` matching [S11]. If serialized to HTTP, either emit 200 (RFC 9457 permits any status) or rewrite both the HTTP status and the `status` member together.
- Shape: keep `validateHttpResponse` for transport failures; add an opt-in header extractor or optional `headers` on `HttpLikeResponse`, plus a separate `adaptGraphQLResult(response)` that runs only after `ok`. Both return `ProblemDetails` without inventing standard members.

## 7. What stays the app's responsibility

GraphQL extraction (parsing `errors[]`, deciding partial-data policy), retry policy (seconds vs dates, backoff/jitter, idempotency, scope from `RateLimit-Reason`, retry caps), `asUser()` consent handling, and mapping diagnostics to `InvocationError`. The library only preserves structured evidence.

## Sources

[S1]: https://developer.atlassian.com/platform/forge/runtime-reference/fetch-api/ "Forge Fetch API runtime reference"
[S2]: https://developer.atlassian.com/platform/forge/apis-reference/fetch-api-product.requestjira/ "requestJira (@forge/api)"
[S3]: https://developer.atlassian.com/platform/forge/apis-reference/fetch-api-product.requestconfluence/ "requestConfluence (@forge/api)"
[S4]: https://developer.atlassian.com/platform/forge/apis-reference/fetch-api-product.requestgraph/ "requestGraph (@forge/api)"
[S5]: https://developer.atlassian.com/platform/forge/apis-reference/ui-api-bridge/requestJira/ "requestJira (@forge/bridge)"
[S6]: https://developer.atlassian.com/platform/forge/apis-reference/product-rest-api-reference/ "Atlassian app REST APIs and asUser 401"
[S7]: https://developer.atlassian.com/cloud/jira/platform/rest/v3/intro/ "Jira Cloud REST API v3: status codes / ErrorCollection"
[S8]: https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-project-key-and-name-validation/ "Jira project key validation example"
[S9]: https://developer.atlassian.com/cloud/confluence/rest/v1/intro/ "Confluence REST API: status codes / error body"
[S10]: https://developer.atlassian.com/cloud/confluence/databases-api-getting-started/ "Confluence Databases structured errors"
[S11]: https://spec.graphql.org/October2021/#sec-Response-Format "GraphQL spec §7.1 Response Format"
[S12]: https://graphql.github.io/graphql-over-http/draft/#sec-Status-Codes "GraphQL over HTTP §5.4 Status Codes"
[S13]: https://developer.atlassian.com/cloud/confluence/graphql/ "Confluence GraphQL API rate limiting"
[S14]: https://developer.atlassian.com/cloud/jira/platform/build-an-app-that-respects-rate-limits/ "Build an app that respects Jira rate limits"
[S15]: https://developer.atlassian.com/cloud/confluence/rate-limiting/ "Confluence rate limiting"
[S16]: https://www.rfc-editor.org/rfc/rfc9110.html#section-10.2.3 "RFC 9110 §10.2.3 Retry-After"
[S17]: https://developer.atlassian.com/platform/forge/limits-invocation/ "Forge invocation limits and retry examples"
[S18]: https://developer.atlassian.com/platform/forge/apis-reference/ui-api-bridge/invoke/ "Forge bridge invoke"
[S19]: https://developer.atlassian.com/platform/forge/runtime-reference/web-trigger/ "Forge web trigger response contract"
[S20]: https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Access-Control-Expose-Headers "MDN: Access-Control-Expose-Headers"
[S21]: https://community.developer.atlassian.com/t/action-required-update-your-apps-to-comply-with-jira-cloud-burst-api-rate-limits/97202 "Atlassian engineering on frontend CORS vs backend headers"
[S22]: https://developer.atlassian.com/platform/forge/runtime-reference/async-events-api/ "Forge Async Events API, retries and InvocationError"
[S23]: https://www.rfc-editor.org/rfc/rfc9457.html "RFC 9457 Problem Details for HTTP APIs"
[S24]: https://developer.atlassian.com/platform/forge/apis-reference/ui-api-bridge/requestConfluence/ "requestConfluence (@forge/bridge)"
