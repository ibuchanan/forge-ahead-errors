import { sanitiseText } from "../sanitise";

/**
 * Standard members of a generated problem, before sanitisation.
 *
 * Callers resolve `type` and `title` themselves; construction knows nothing
 * about status registries or catalogs.
 *
 * @internal
 */
export interface ProblemMembers {
  type: string;
  title: string;
  detail: string;
  status?: number;
  code?: number;
  instance?: string;
  timestamp?: string;
}

/** @internal */
export type GeneratedProblem<M extends ProblemMembers, X extends object> = X &
  Omit<M, "timestamp"> & { timestamp: string };

/**
 * Construct a generated problem.
 *
 * This is the single place that enforces the generated-problem rule: `title`
 * and `detail` are sanitised text, an absent member is omitted rather than
 * held as `undefined`, and a missing timestamp is generated. Extension members
 * belong to their producer and are copied as given, but can never replace a
 * standard member.
 *
 * @internal
 */
export function constructProblem<
  M extends ProblemMembers,
  X extends object = Record<never, never>,
>(members: M, extensions?: X): GeneratedProblem<M, X> {
  const { type, title, detail, status, code, instance, timestamp } = members;
  const standard = {
    type,
    title: sanitiseText(title),
    ...(status !== undefined && { status }),
    detail: sanitiseText(detail),
    ...(code !== undefined && { code }),
    ...(instance !== undefined && { instance }),
    timestamp: timestamp ?? new Date().toISOString(),
  };
  // Standard members lead the key order, and are applied again last so that
  // an extension member can never replace one.
  return { ...standard, ...extensions, ...standard } as GeneratedProblem<M, X>;
}
