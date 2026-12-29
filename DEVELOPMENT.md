# Development guide

<!-- cspell:words neverthrow Diátaxis -->

This is the contributor workflow for `@forge-ahead/errors`. For first use and package fit, start with the [README](README.md); for public behavior and task examples, use the [documentation](docs/reference/reference.md).

## Set up a checkout

Use Node.js 22 (pinned in [`.nvmrc`](.nvmrc)), npm, and Git. From the repository root:

```sh
npm ci
npm run check
```

Use `npm ci` for a fresh checkout, CI, or a clean reinstall. It replaces `node_modules` with the versions in `package-lock.json` and fails if the lockfile and `package.json` disagree. Use `npm install` when intentionally changing dependencies (for example, `npm install -D <package>`), and commit the resulting manifest and lockfile changes together.

In a local Git checkout, Lefthook's own install script sets up the Git hooks automatically when dependency scripts are enabled. If hooks are missing (for example, after `npm ci --ignore-scripts`), run `npm exec -- lefthook install` from the repository root. Lefthook skips automatic hook setup in CI by default.

Installation does not build `dist/`. Run `npm run build` if you need the built library locally, or `npm run check` to build and verify it. The package remains private and is not published to the public npm registry.

## Work on a change

1. Edit the implementation under `src/` and add or update a matching test under `test/`.
2. Run `npm test` and `npm run typecheck` while iterating. Use `npm run test:watch` for repeated test runs.
3. Run `npm run check` before opening a pull request. Follow [CONTRIBUTING.md](CONTRIBUTING.md) for collaboration rules.

`check` delegates to Lefthook: lint (Biome lint, formatting, and TypeScript typechecking), tests, and `pack:check` run in parallel. `pack:check` builds the package, runs `test:types` against its public exports with strict NodeNext ESM and CommonJS consumer fixtures, inspects the publishable files with `npm pack --dry-run --ignore-scripts`, then packs a tarball, installs it into a temporary consumer, and loads the root entry through both ESM and CommonJS plus the ESM-only testing subpath. Pre-commit runs the repository formatter and stages formatting fixes; pre-push runs `check`.

| Command                 | Use                                                 |
| ----------------------- | --------------------------------------------------- |
| `npm test`              | Run the Vitest suite once.                          |
| `npm run test:watch`    | Run Vitest in watch mode.                           |
| `npm run test:coverage` | Run tests with V8 coverage in `coverage/`.          |
| `npm run typecheck`     | Typecheck without emitting files.                   |
| `npm run format`        | Format supported files with Biome.                  |
| `npm run format:check`  | Check formatting without modifying files.           |
| `npm run lint:check`    | Run Biome lint.                                     |
| `npm run lint:fix`      | Apply supported Biome lint fixes.                   |
| `npm run build`         | Rebuild `dist/`.                                    |
| `npm run pack:check`    | Build, inspect, and load the package as a consumer. |
| `npm run clean`         | Remove `dist/` and `coverage/`.                     |

### Run the checks in Dagger

[Dagger](https://dagger.io) runs the same checks in containers, so a run on your machine matches CI. With the `dagger` CLI and a container engine running:

```sh
dagger check -l   # list checks
dagger check      # run them all in parallel
dagger check Ci.test
```

The workspace is `dagger.toml`; the TypeScript module is `.dagger/modules/ci`. Each check (`lint`, `format`, `typecheck`, `test`, `pack`) runs the matching `package.json` script in Node.js 22 after `npm ci`, so change behavior in the scripts, not the module. After editing `.dagger/modules/ci/src/index.ts`, run `dagger generate -y` and commit the regenerated `entrypoint/` and `clients/` files; the `WorkspaceSDK.generate.stale` check fails until you do.

Biome also formats Markdown in this repository. Keep documentation changes in the appropriate [tutorial](docs/tutorial/tutorial-validate-upstream-responses.md), [how-to](docs/how-to/how-to-define-domain-problems.md), [reference](docs/reference/reference.md), or [explanation](docs/explanation/explanation-typed-errors-at-forge-boundaries.md); keep the README a short entry point.

## Find the relevant code

| Path                                              | Responsibility                                                            |
| ------------------------------------------------- | ------------------------------------------------------------------------- |
| `src/errors.ts`                                   | Root public facade and `neverthrow` re-exports.                           |
| `src/problem-details.ts`                          | Problem Details shapes, `StandardError` HTTP registry, and normalization. |
| `src/domain-problem.ts`                           | Independent application-owned problem definitions and catalogs.           |
| `src/http-response.ts`                            | Bounded upstream HTTP error handling via `validateHttpResponse`.          |
| `src/testing.ts`, `src/testing/internal.ts`       | Vitest-oriented `expectOk`/`expectErr` helpers and internals.             |
| `test/*.test.ts`                                  | Vitest tests organized by feature.                                        |
| `docs/`                                           | Consumer-facing Diátaxis documentation.                                   |
| `scripts/build.sh`, `tsdown.config.json`          | Build pipeline and JS entrypoint settings.                                |
| `package.json`, `tsconfig.declarations.json`      | Conditional exports, scripts, and declaration generation.                 |
| `lefthook.yml`, `biome.jsonc`, `vitest.config.ts` | Hooks, formatting/lint, and test configuration.                           |
| `scripts/release-prepare.sh`, `cliff.toml`        | Release preparation and changelog rules.                                  |
| `dagger.toml`, `.dagger/modules/ci/src/index.ts`  | Dagger workspace and the containerized checks.                            |

Changes to the public API should be exported from `src/errors.ts`, covered by tests, and reflected in the [API reference](docs/reference/reference.md) and relevant how-to guides. Keep app-specific codes in a [downstream catalog](docs/how-to/how-to-create-a-downstream-error-registry.md), not in the shared HTTP registry.

## Build and inspect the package

`npm run build` uses tsdown to bundle the root and `./testing` entrypoints as ESM and CommonJS with source maps. It also bundles declarations using `tsconfig.declarations.json`, emitting `.d.mts` for ESM and `.d.cts` for CommonJS with format-specific relative imports. The declaration config falls back to a minimal build-only Vitest stub when the optional peer is absent; consumers using `./testing` still need real Vitest. The corresponding exports in `package.json` point to files in `dist/`; only `dist/` is included in the npm package contents.

```sh
npm run build
npm run pack:check
```

Inspect the package dry-run output if you change exports or build configuration. `pack:check` also installs the packed tarball into a temporary consumer and verifies that the root entry loads through ESM and CommonJS, the testing subpath loads through ESM, and CommonJS `require` of the testing subpath is rejected. The `./testing` subpath uses Vitest and declares it as an optional peer dependency; consumers using these helpers need Vitest. Do not edit generated `dist/` files directly.

## Prepare a release

To update the unreleased changelog, `npm run changelog` invokes `git cliff --offline --unreleased` and prepends the result to `CHANGELOG.md`. This command requires `git cliff` on the path and changes the changelog.

`npm run release:prepare` is a maintainer-only action. The script uses `git cliff` to calculate a version, updates `package.json`, `package-lock.json`, and `CHANGELOG.md`, commits and tags the release, then pushes `main` and the tag to `origin`. It does **not** itself run `check` or coverage. Use it only on the intended branch with a clean, reviewed tree, `git cliff` available, and permission to push; run `npm run check` first. See [CONTRIBUTING.md](CONTRIBUTING.md) for general pull request guidance rather than running release automation for ordinary changes.

## Troubleshoot a local checkout

- **Node version mismatch:** switch to Node.js 22 and reinstall with `npm ci`.
- **Stale declarations or exports:** run `npm run build`, then inspect `dist/` and `package.json` exports; use `npm run pack:check` to confirm package contents.
- **Formatting or lint failure:** run `npm run format` or `npm run lint:fix` as appropriate, review edits, then rerun `npm run check`.
- **Unexpected build or coverage artifacts:** run `npm run clean`, then `npm ci` and `npm run check`.
