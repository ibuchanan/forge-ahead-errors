/**
 * GraphQL response adaptation tests
 *
 * These tests specify how a GraphQL-over-HTTP response with an `errors` array
 * is mapped to a Problem Details value, including partial-data policy.
 *
 * @see {@link https://spec.graphql.org/October2021/#sec-Response-Format|GraphQL response format}
 */

import { describe, expect, it, vi } from "vitest";
import { adaptGraphQLResult } from "../src/errors";
import { expectErr, expectOk } from "../src/testing";

function graphQLResponse(
  payload: unknown,
  overrides: Record<string, unknown> = {},
) {
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    text: vi.fn().mockResolvedValue(JSON.stringify(payload)),
    ...overrides,
  };
}

describe("adaptGraphQLResult", () => {
  it("maps GraphQL errors returned with HTTP 200 to a Problem Details value", async () => {
    const response = graphQLResponse({
      data: null,
      errors: [
        {
          message:
            "Issue does not exist or you do not have permission to see it.",
          path: ["issue", 0, "key"],
          locations: [{ line: 2, column: 3 }],
        },
      ],
    });

    const problem = expectErr(await adaptGraphQLResult(response, "query Jira"));

    expect(problem.status).toBe(200);
    expect(problem.type).toBe("urn:forge-ahead:problem:graphql-errors");
    expect(problem.title).toBe("GraphQL execution errors");
    expect(problem.detail).toContain("Issue does not exist");
    expect(problem.graphqlErrors).toEqual([
      {
        message:
          "Issue does not exist or you do not have permission to see it.",
        path: ["issue", 0, "key"],
        locations: [{ line: 2, column: 3 }],
      },
    ]);
  });

  it("returns the parsed payload when the GraphQL response has no errors", async () => {
    const response = graphQLResponse({ data: { issue: { key: "ABC-1" } } });

    const payload = expectOk(
      await adaptGraphQLResult<{ issue: { key: string } }>(
        response,
        "query Jira",
      ),
    );

    expect(payload.data).toEqual({ issue: { key: "ABC-1" } });
  });

  it("preserves a non-OK transport failure instead of parsing the body", async () => {
    const text = vi.fn().mockResolvedValue("slow down");
    const response = {
      ok: false,
      status: 429,
      statusText: "Too Many Requests",
      headers: {
        get: (name: string) =>
          name.toLowerCase() === "retry-after" ? "30" : null,
      },
      text,
    };

    const problem = expectErr(
      await adaptGraphQLResult(response, "query Jira", {
        allowTextFallback: true,
      }),
    );

    expect(problem.status).toBe(429);
    expect(problem.retryAfter).toBe(30);
    expect(problem.graphqlErrors).toBeUndefined();
    expect(text).toHaveBeenCalledOnce();
  });

  it("returns a 502 problem when the response body is not valid JSON", async () => {
    const response = {
      ok: true,
      status: 200,
      statusText: "OK",
      text: vi.fn().mockResolvedValue("not json"),
    };

    const problem = expectErr(await adaptGraphQLResult(response, "query Jira"));

    expect(problem.status).toBe(502);
    expect(problem.detail).toContain("decode query Jira");
  });

  it("returns a 502 problem when the response body is not a JSON object", async () => {
    const response = graphQLResponse([{ message: "not an envelope" }]);

    const problem = expectErr(await adaptGraphQLResult(response, "query Jira"));

    expect(problem.status).toBe(502);
    expect(problem.detail).toContain("JSON object");
  });

  it("returns a 502 problem when errors is not an array", async () => {
    const response = graphQLResponse({ errors: "boom" });

    const problem = expectErr(await adaptGraphQLResult(response, "query Jira"));

    expect(problem.status).toBe(502);
    expect(problem.detail).toContain("errors");
  });

  it("treats an error with both data and errors as a failure by default", async () => {
    const response = graphQLResponse({
      data: { issue: { key: "ABC-1" } },
      errors: [{ message: "Field-level failure" }],
    });

    const problem = expectErr(await adaptGraphQLResult(response, "query Jira"));

    expect(problem.status).toBe(200);
    expect(problem.graphqlErrors).toHaveLength(1);
  });

  it("returns partial data when the caller opts in", async () => {
    const response = graphQLResponse({
      data: { issue: { key: "ABC-1" } },
      errors: [{ message: "Field-level failure" }],
    });

    const payload = expectOk(
      await adaptGraphQLResult<{ issue: { key: string } }>(
        response,
        "query Jira",
        { allowPartialData: true },
      ),
    );

    expect(payload.data).toEqual({ issue: { key: "ABC-1" } });
    expect(payload.errors).toEqual([{ message: "Field-level failure" }]);
  });

  it("sanitises GraphQL error messages before they enter the problem", async () => {
    const response = graphQLResponse({
      errors: [
        { message: "denied\u0007 for api_key=sk_live_1234567890abcdef" },
      ],
    });

    const problem = expectErr(await adaptGraphQLResult(response, "query Jira"));

    expect(problem.detail).not.toContain("\u0007");
    expect(JSON.stringify(problem)).not.toContain("sk_live_1234567890abcdef");
  });

  it("returns a 502 problem when reading the response body fails", async () => {
    const response = {
      ok: true,
      status: 200,
      statusText: "OK",
      text: vi.fn().mockRejectedValue(new Error("stream errored")),
    };

    const problem = expectErr(await adaptGraphQLResult(response, "query Jira"));

    expect(problem.status).toBe(502);
    expect(problem.detail).toContain("stream errored");
  });
});
