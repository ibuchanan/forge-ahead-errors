/**
 * Root facade for @forge-ahead/errors
 *
 * Re-exports all public types and utilities without wildcard exports.
 * This is the primary entry point for the package.
 */

// Neverthrow Result utilities
export {
  err,
  errAsync,
  fromAsyncThrowable,
  fromPromise,
  fromSafePromise,
  fromThrowable,
  ok,
  okAsync,
  type Result,
  ResultAsync,
  safeTry,
} from "neverthrow";
// Opt-in diagnostic capture for normalised thrown values
export type {
  CauseDiagnostics,
  DiagnosticCaptureOptions,
  ProblemDiagnostics,
} from "./diagnostics";
// Caller-defined domain problems
export type {
  CatalogProblemDefinition,
  DomainProblemDetails,
  ProblemCatalog,
  ProblemDefinition,
} from "./domain-problem";
export { createProblemCatalog, defineProblem } from "./domain-problem";
// GraphQL-over-HTTP adaptation
export type {
  GraphQLAdaptationOptions,
  GraphQLErrorLocation,
  GraphQLProblemDetails,
  GraphQLResponse,
  GraphQLResponseError,
} from "./graphql";
export { adaptGraphQLResult } from "./graphql";
// HTTP response validation
export type {
  HttpLikeHeaders,
  HttpLikeResponse,
  HttpProblemDetails,
  RateLimitInfo,
  ValidateHttpResponseOptions,
} from "./http-response";
export { validateHttpResponse } from "./http-response";
// Problem Details types and utilities
export type {
  DiagnosticOptions,
  ProblemDetails,
  ProblemNormalizationOptions,
  StandardErrorRegistry,
  StandardProblemDetails,
  ValidationError,
  ValidationProblemDetails,
} from "./problem-details";
export {
  createStandardErrorRegistry,
  isProblemDetails,
  isProblemDetailsWithCode,
  problemDetails,
  problemResult,
  ShellExitCodes,
  StandardError,
  toErrorMessage,
  toProblemDetails,
} from "./problem-details";
