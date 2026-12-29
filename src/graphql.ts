/**
 * GraphQL-over-HTTP adaptation.
 *
 * GraphQL field errors are commonly returned with HTTP 200 and an `errors`
 * array, so a transport-only check cannot detect them. `adaptGraphQLResult`
 * validates the transport with `validateHttpResponse`, then parses the envelope
 * and maps any errors to a Problem Details value.
 *
 * Partial-data policy and retry policy remain the caller's responsibility.
 */

import {
  err,
  fromPromise,
  ok,
  type Result,
  type ResultAsync,
} from "neverthrow";
import {
  type HttpLikeResponse,
  type ValidateHttpResponseOptions,
  validateHttpResponse,
} from "./http-response";
import {
  type ProblemDetails,
  problemDetails,
  toProblemDetails,
} from "./problem-details";
import { constructProblem } from "./internal/problem-construction";
import { sanitiseText } from "./sanitise";

const GRAPHQL_PROBLEM_TYPE = "urn:forge-ahead:problem:graphql-errors";
const GRAPHQL_PROBLEM_TITLE = "GraphQL execution errors";
const FALLBACK_GRAPHQL_MESSAGE = "The GraphQL operation returned errors.";

/** A source location attached to a GraphQL error. */
export interface GraphQLErrorLocation {
  line: number;
  column: number;
}

/** A single entry in a GraphQL response's `errors` array. */
export interface GraphQLResponseError {
  message: string;
  path?: ReadonlyArray<string | number>;
  locations?: ReadonlyArray<GraphQLErrorLocation>;
}

/** The application payload of a GraphQL response, after transport success. */
export interface GraphQLResponse<T = unknown> {
  data?: T;
  errors?: GraphQLResponseError[];
  extensions?: Record<string, unknown>;
}

/**
 * A problem generated from a GraphQL `errors` array returned with HTTP 200.
 *
 * `status` is advisory: it records the HTTP status the upstream transport used,
 * which is 200, not a newly invented transport failure. If the problem is later
 * serialised as an HTTP response, either send 200 or change both the HTTP status
 * and this member together.
 */
export interface GraphQLProblemDetails extends ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail: string;
  timestamp: string;
  graphqlErrors: GraphQLResponseError[];
}

/** Options for `adaptGraphQLResult`. */
export interface GraphQLAdaptationOptions extends ValidateHttpResponseOptions {
  /**
   * Treat a response that contains both `data` and `errors` as a success.
   * Defaults to `false`, so any GraphQL error becomes a problem. Set this when
   * the caller has a deliberate partial-data policy.
   */
  allowPartialData?: boolean;
}

/**
 * Validate and adapt a fetch-like GraphQL response.
 *
 * A non-OK HTTP response is handled by `validateHttpResponse` and keeps its
 * upstream status, bounded body detail, and any rate-limit metadata. An OK
 * response with a non-empty GraphQL `errors` array becomes an
 * `Err(GraphQLProblemDetails)` whose `status` is the upstream HTTP status (200).
 *
 * The successful value is the parsed GraphQL envelope. GraphQL `errors` are
 * sanitised before they enter the problem document. Partial data is discarded
 * unless `allowPartialData` is set, and retry policy remains with the caller.
 *
 * @param response - A fetch-like GraphQL response
 * @param context - Short description of the operation for diagnostics
 * @param options - Transport validation and partial-data options
 * @returns The parsed envelope, or a Problem Details value
 */
export function adaptGraphQLResult<T>(
  response: HttpLikeResponse,
  context: string,
  options: GraphQLAdaptationOptions = {},
): ResultAsync<GraphQLResponse<T>, ProblemDetails> {
  const { allowPartialData = false, ...httpOptions } = options;

  return validateHttpResponse(response, context, 502, httpOptions).andThen(
    (okResponse) =>
      fromPromise(okResponse.text(), (error) =>
        toProblemDetails(error, 502, `decode ${context}`),
      ).andThen((text) =>
        parseGraphQLResponse<T>(text, context, allowPartialData),
      ),
  );
}

function parseGraphQLResponse<T>(
  text: string,
  context: string,
  allowPartialData: boolean,
): Result<GraphQLResponse<T>, ProblemDetails> {
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch (error) {
    return err(toProblemDetails(error, 502, `decode ${context}`));
  }

  if (!isRecord(payload)) {
    return err(
      problemDetails(
        502,
        `Decoding ${context} failed: GraphQL response body must be a JSON object`,
      ),
    );
  }

  const errors = normaliseGraphQLErrors(payload.errors);
  if (errors === undefined) {
    return err(
      problemDetails(
        502,
        `Decoding ${context} failed: GraphQL errors must be an array of objects with a message`,
      ),
    );
  }

  if (errors.length === 0) {
    return ok(payload as GraphQLResponse<T>);
  }

  if (allowPartialData && payload.data !== undefined && payload.data !== null) {
    return ok({ ...(payload as GraphQLResponse<T>), errors });
  }

  return err(buildGraphQLProblem(errors));
}

function buildGraphQLProblem(
  errors: GraphQLResponseError[],
): GraphQLProblemDetails {
  return constructProblem(
    {
      type: GRAPHQL_PROBLEM_TYPE,
      title: GRAPHQL_PROBLEM_TITLE,
      status: 200,
      detail: errors[0]?.message || FALLBACK_GRAPHQL_MESSAGE,
    },
    { graphqlErrors: errors },
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** `undefined` means the member is present but malformed. */
function normaliseGraphQLErrors(
  value: unknown,
): GraphQLResponseError[] | undefined {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    return undefined;
  }

  const errors: GraphQLResponseError[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.message !== "string") {
      return undefined;
    }

    const message = sanitiseText(entry.message) || FALLBACK_GRAPHQL_MESSAGE;
    const error: GraphQLResponseError = { message };
    const path = normaliseErrorPath(entry.path);
    if (path !== undefined) {
      error.path = path;
    }
    const locations = normaliseErrorLocations(entry.locations);
    if (locations !== undefined) {
      error.locations = locations;
    }
    errors.push(error);
  }

  return errors;
}

function normaliseErrorPath(
  value: unknown,
): ReadonlyArray<string | number> | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    return undefined;
  }

  const path: Array<string | number> = [];
  for (const segment of value) {
    if (typeof segment === "string") {
      path.push(sanitiseText(segment));
    } else if (typeof segment === "number" && Number.isFinite(segment)) {
      path.push(segment);
    } else {
      return undefined;
    }
  }
  return path;
}

function normaliseErrorLocations(
  value: unknown,
): ReadonlyArray<GraphQLErrorLocation> | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    return undefined;
  }

  const locations: GraphQLErrorLocation[] = [];
  for (const location of value) {
    if (
      !isRecord(location) ||
      !isNonNegativeInteger(location.line) ||
      !isNonNegativeInteger(location.column)
    ) {
      continue;
    }
    locations.push({ line: location.line, column: location.column });
  }
  return locations.length > 0 ? locations : undefined;
}
