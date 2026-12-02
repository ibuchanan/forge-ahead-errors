# How to log diagnostic details in the Forge Developer Console

Use opt-in diagnostic capture
when a Forge function, resolver, or web trigger catches an unexpected `Error`
and you need its stack, nested causes, and custom properties
without exposing them to callers.

Diagnostics are off by default.
A Problem Details document stays compact unless you set
`diagnostics` on `toProblemDetails` or `problemResult`.
See the [API reference](../reference/reference.md#problemnormalizationoptions)
for the full option list.

## Log the diagnostics, return the compact problem

Build the problem with diagnostics for the log line,
then strip the extension before returning a response:

```ts
import { toProblemDetails, type ProblemDetails } from "@forge-ahead/errors";

export async function trigger(request: {
  body?: string;
  method: string;
}): Promise<WebTriggerResponse> {
  try {
    const input = JSON.parse(request.body ?? "{}");
    const widget = await createWidget(input);

    return {
      statusCode: 201,
      statusText: "Created",
      headers: { "Content-Type": ["application/json"] },
      body: JSON.stringify(widget),
    };
  } catch (error) {
    const problem = toProblemDetails(error, {
      context: "create widget",
      diagnostics: { properties: true },
    });

    // Forge backend console output appears in Developer Console Logs and
    // through `forge logs`. Log the detail and diagnostics server-side.
    console.error(
      JSON.stringify({
        message: problem.detail,
        status: problem.status,
        diagnostics: problem.diagnostics,
      }),
    );

    // Never return the diagnostics extension to an unauthenticated caller.
    const { diagnostics: _diagnostics, ...publicProblem } = problem;
    return problemResponse(publicProblem as ProblemDetails);
  }
}
```

`console.error` produces an `ERROR`-level entry in the Developer Console,
which is easier to filter than `console.log`.
See [View app logs](https://developer.atlassian.com/platform/forge/view-app-logs/)
for the log table, log attributes, and filters,
and the [Forge debugging guide](https://developer.atlassian.com/platform/forge/debugging/)
for the `forge logs` command.

## Keep capture at a trusted boundary

Only enable `diagnostics` where the thrown value is yours or trusted:

- `stack` is on by default once diagnostics are enabled.
  Set `{ stack: false }` when a stack is not useful.
- `properties` is off by default.
  It includes own enumerable properties of the error and each cause,
  so enable it deliberately for errors whose payload you control.
- Cause depth is capped at 5 entries by default.
  A cyclic chain stops at the repeated ancestor and sets `causesTruncated`.
- Captured text has control characters removed, common credential shapes
  redacted, and is length-bounded.
  Custom properties are converted to JSON-safe values, so the result
  survives `JSON.stringify`.

The redaction policy is bounded to conventional credential shapes:
credential-shaped key/value pairs, `Bearer` and `Basic` credentials,
URL userinfo, private-key blocks, and well-known token prefixes.
It cannot know which values your app considers sensitive,
so review `properties` before enabling it broadly.
Diagnostic fields are still application data.
Treat them as logs, not as a public response body,
and never include secrets in text you emit in the first place.

## Stay within Forge log limits

Forge limits logging per invocation, including for functions.
Captured values are bounded, but log selectively rather than on every request:

| Resource                 | Limit                              |
| ------------------------ | ---------------------------------- |
| Log lines per invocation | 100 per runtime minute, rounded up |
| Log size per invocation  | 200 KB                             |

These limits are documented in the
[Forge debugging guide](https://developer.atlassian.com/platform/forge/debugging/).
If a captured stack or property set is large,
lower `maxStackLength` or disable `properties` for that call site.

## Related guidance

- [Return Problem Details from a Forge web trigger](how-to-return-problem-details-from-a-web-trigger.md)
- [Typed errors at Forge boundaries](../explanation/explanation-typed-errors-at-forge-boundaries.md)
