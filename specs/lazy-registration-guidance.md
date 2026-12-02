# Guidance: lazy registration and tree-shaking in this package

Status: proposed decision for ticket 08. Date: 2026-12-01.

**Scope.** This document is the repo-specific change guidance. The reusable
detection rules are intentionally kept separate in
`ast-grep-module-side-effect-rules.md` so they can be copied into another
repository without carrying any project context.

## What to change in this repo

1. **Keep built-in status definitions as static, immutable data.** The titles and
   statuses themselves are fine; populating a runtime registry from them at import
   time is not.
2. **Initialise the runtime registry lazily, or accept an injected registry.** The
   goal is that importing the package performs no observable work: no collection
   population, no clock reads, no global mutation.
3. **Retain `add()` only as an explicit, documented opt-in.** It must replace the
   registry for a scope rather than mutate shared defaults. This removes the
   warm-invocation contamination hazard at the same time as the eager work.
4. **Do not set `sideEffects: false` yet.** Set it only after the generated modules
   are verified free of top-level work; otherwise list only the genuinely impure
   module. Over-optimistic configuration is a documented way to delete setup code
   that callers rely on [S1].
5. **Accept the first-use latency trade-off.** A resolver touches the registry only
   when it actually constructs an error, which is the rare path.

The measured footprint is small (~5.5 kB gzipped, 40 registrations, local
measurement). This is a general principle and a checkable rule, not a claimed
speed-up.

## Why: what the research established

**Tree-shaking mechanics.** Tree shaking relies on the static structure of ESM
`import`/`export` [S1][S3]. Webpack separates two mechanisms: `usedExports` lets
the minimiser remove dead statements but "can't skip subtree/dependencies since
the spec says that side effects need to be evaluated"; `sideEffects` is "much more
effective" because it lets the bundler skip whole modules and their subtree
[S1][S2]. Each resource is classified as **include** (evaluate), **skip over**
(do not evaluate, still analyse dependencies) or **exclude** (do not evaluate or
analyse dependencies) [S1]. A module that populates a registry at top level cannot
be skipped or excluded, so every consumer bundle retains it.

Statement-level annotations do not help: `/*#__PURE__*/` marks a call as
side-effect-free (arguments are not covered) and `#__NO_SIDE_EFFECTS__` marks a
function declaration; Rollup names these `@__PURE__`/`@__NO_SIDE_EFFECTS__` and
requires them to immediately precede the call or declaration [S1][S3]. Neither
makes an eager registry pure.

**The `sideEffects` field is a bundler hint, not an npm guarantee.** Webpack
accepts a boolean (`false` = every file in the package is pure) or an array of
globs naming the impure files [S1]. npm's own `package.json` reference does not
define the field at all [S4], and Rollup core does not read it — its node-resolve
plugin maps it to `moduleSideEffects` [S3]. The Forge CLI's bundler is therefore
the component that decides, which is why verification must be bundle-level rather
than manifest-level.

**Module evaluation and warm invocations.** ECMAScript requires module evaluation
"must be only performed once, as it can cause side effects" [S7]; Node caches
CommonJS and ESM separately [S5][S6]. The top-level map and its registrations run
once **per process**. AWS Lambda runs static code during `Init` and retains
objects declared outside the handler across warm invocations [S8]. Forge runs on
Lambda [S9][S10], and Atlassian states that the Node.js module cache is not
cleared between invocations and module-scope variables retain their values [S9].
Lazy/injected state removes both the eager work and the cross-invocation hazard.

**Size and cold start: be honest.** AWS says cold starts "typically occur in under
1% of invocations", last "from under 100 ms to over 1 second", that "the largest
contributor of latency before function execution comes from initialization code",
and recommends importing only needed dependencies and lazily loading globals used
only on certain paths [S8]. Atlassian publishes no cold-start SLA: its invocation
metric is measured inside the Lambda and "doesn't include cold start, but ...
includes the time it took for the lambda initialization phase to complete" [S12].
No primary source claims that removing a few kilobytes materially changes Forge
startup [S11][S12].

## Acceptance criteria for ticket 08

- [ ] A packed consumer importing only `ok`, bundled with the Forge CLI's bundler, contains no registry population code.
- [ ] Importing the package performs no observable work (no allocations, no clock reads), asserted by a module-load probe.
- [ ] The detection rules from `ast-grep-module-side-effect-rules.md` report zero findings for the shipped source.
- [ ] First registry lookup still returns the same built-in titles and statuses, including the unregistered-status fallback.
- [ ] Built-in registrations cannot be replaced through the exported snapshot or by accidental use.
- [ ] Consumers can obtain or inject an isolated registry for app-specific statuses.
- [ ] `add()` is documented as an explicit opt-in with process-wide, warm-invocation-scoped effects.
- [ ] Tests snapshot/restore or inject registries and leave no custom statuses behind.

## Sources

- [S1] webpack, *Tree Shaking*: https://webpack.js.org/guides/tree-shaking/
- [S2] webpack, *optimization.sideEffects / usedExports*: https://webpack.js.org/configuration/optimization/#optimizationsideeffects
- [S3] Rollup, *treeshake options*: https://rollupjs.org/configuration-options/#treeshake
- [S4] npm, *package.json* (no `sideEffects` field documented): https://docs.npmjs.com/cli/v11/configuring-npm/package-json
- [S5] Node.js, *CommonJS modules — Caching*: https://nodejs.org/api/modules.html#caching
- [S6] Node.js, *ECMAScript modules*: https://nodejs.org/api/esm.html
- [S7] ECMAScript spec, *Cyclic Module Record Graphs*: https://tc39.es/ecma262/multipage/ecmascript-language-scripts-and-modules.html#sec-example-cyclic-module-record-graphs
- [S8] AWS Lambda, *Execution environment lifecycle*: https://docs.aws.amazon.com/lambda/latest/dg/lambda-runtime-environment.html
- [S9] Atlassian Forge, *Tenant data isolation*: https://developer.atlassian.com/platform/forge/tenant-data-isolation/
- [S10] Atlassian Forge, *Upgrading from legacy runtime*: https://developer.atlassian.com/platform/forge/runtime-reference/legacy-runtime-migrating/
- [S11] Atlassian Forge, *Native Node.js runtime*: https://developer.atlassian.com/platform/forge/function-reference/nodejs-runtime/
- [S12] Atlassian Forge, *Monitor invocation metrics*: https://developer.atlassian.com/platform/forge/monitor-invocation-metrics/
