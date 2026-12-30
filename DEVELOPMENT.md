# Development guide

<!-- cspell:words neverthrow Diátaxis -->

This is the contributor workflow for `@forge-ahead/errors`. For first use and package fit, start with the [README](README.md); for public behavior and task examples, use the [documentation](docs/reference/reference.md).

## Set up a checkout

Use Node.js 22 (pinned in [`.nvmrc`](.nvmrc)), npm, Git, and the [Dagger](https://dagger.io) CLI with a running container engine. From the repository root:

```sh
npm ci
npm run check
```

Use `npm ci` for a fresh checkout, CI, or a clean reinstall. It replaces `node_modules` with the versions in `package-lock.json` and fails if the lockfile and `package.json` disagree. Use `npm install` when intentionally changing dependencies (for example, `npm install -D <package>`), and commit the resulting manifest and lockfile changes together.

In a local Git checkout, Lefthook's own install script sets up the Git hooks automatically when dependency scripts are enabled. If hooks are missing (for example, after `npm ci --ignore-scripts`), run `npm exec -- lefthook install` from the repository root. Lefthook skips automatic hook setup in CI by default.

Installation does not build `dist/`. Run `npm run build` if you need the built library locally, or `npm run check` to build and verify it in Dagger. The package remains private and is not published to the public npm registry.

## Work on a change

1. Edit the implementation under `src/` and add or update a matching test under `test/`.
2. Run `npm test` and `npm run typecheck` while iterating. Use `npm run test:watch` for repeated test runs.
3. Run `npm run check` before opening a pull request. Follow [CONTRIBUTING.md](CONTRIBUTING.md) for collaboration rules.

`check` runs `dagger check`: lint, formatting, typechecking, tests, and the package check run in parallel in containers (see [Run the checks in Dagger](#run-the-checks-in-dagger)). `npm run lint` runs only the lint, formatting, and typechecking checks; to skip containers, run one script directly, such as `npm run lint:check`. Pre-commit runs the repository formatter and stages formatting fixes; pre-push runs `dagger check`.

| Command                 | Use                                                |
| ----------------------- | -------------------------------------------------- |
| `npm test`              | Run the Vitest suite once.                         |
| `npm run test:watch`    | Run Vitest in watch mode.                          |
| `npm run test:coverage` | Run tests with V8 coverage in `coverage/`.         |
| `npm run test:packed`   | Build, then load the packed tarball as a consumer. |
| `npm run typecheck`     | Typecheck without emitting files.                  |
| `npm run format`        | Format supported files with Biome.                 |
| `npm run format:check`  | Check formatting without modifying files.          |
| `npm run lint:check`    | Run Biome lint and prelint.                        |
| `npm run lint:fix`      | Apply supported Biome lint fixes.                  |
| `npm run lint`          | Run the lint, format, and typecheck Dagger checks. |
| `npm run build`         | Rebuild `dist/`.                                   |
| `npm run check`         | Run every check in Dagger (`dagger check`).        |
| `npm run clean`         | Remove `dist/` and `coverage/`.                    |

### Run the checks in Dagger

[Dagger](https://dagger.io) runs the same checks in containers, so a run on your machine matches CI. With the `dagger` CLI and a container engine running:

```sh
dagger check -l   # list checks
dagger check      # run them all in parallel
dagger check Ci.test
```

The workspace is `dagger.toml`; the TypeScript module is `.dagger/modules/ci`. Every check runs a `package.json` script in Node.js 22 after `npm ci`: `lint` runs `lint:check`, `pack` runs `test:packed`, and the others run the script of the same name. Change their behavior in the scripts, not the module. After editing `.dagger/modules/ci/src/index.ts`, run `dagger generate -y` and commit the regenerated `entrypoint/` and `clients/` files; the `WorkspaceSDK.generate.stale` check fails until you do.

Biome also formats Markdown in this repository. Keep documentation changes in the appropriate [tutorial](docs/tutorial/tutorial-validate-upstream-responses.md), [how-to](docs/how-to/how-to-define-domain-problems.md), [reference](docs/reference/reference.md), or [explanation](docs/explanation/explanation-typed-errors-at-forge-boundaries.md); keep the README a short entry point.

## Find the relevant code

| Path                                                   | Responsibility                                                             |
| ------------------------------------------------------ | -------------------------------------------------------------------------- |
| `src/errors.ts`                                        | Root public facade and `neverthrow` re-exports.                            |
| `src/problem-details.ts`                               | Problem Details shapes, `StandardError` HTTP registry, and normalization.  |
| `src/domain-problem.ts`                                | Independent application-owned problem definitions and catalogs.            |
| `src/http-response.ts`                                 | Bounded upstream HTTP error handling via `validateHttpResponse`.           |
| `src/testing.ts`, `src/testing/internal.ts`            | Vitest-oriented `expectOk`/`expectErr` helpers and internals.              |
| `test/*.test.ts`                                       | Vitest tests organized by feature.                                         |
| `docs/`                                                | Consumer-facing Diátaxis documentation.                                    |
| `tsdown.config.json`, `types/vitest.d.ts`              | Build entrypoints and the declaration-build Vitest fallback.               |
| `package.json`, `tsconfig.declarations.json`           | Conditional exports, scripts, and declaration generation.                  |
| `lefthook.yml`, `biome.jsonc`, `vitest.config.ts`      | Hooks, formatting/lint, and test configuration.                            |
| `cliff.toml`                                           | Version bump and changelog rules.                                          |
| `dagger.toml`, `.dagger/modules/ci/src/index.ts`       | Dagger workspace: checks, packaging, and the Cattle Drive release wiring.  |
| `.github/workflows/delivery.yml`                       | Calls Cattle Drive's reusable workflow: checks pushes and releases `main`. |
| `test/types/`, `test/packed/`, `test/check-packed.mjs` | Consumer fixtures and runner for `npm run test:packed`.                    |

Changes to the public API should be exported from `src/errors.ts`, covered by tests, and reflected in the [API reference](docs/reference/reference.md) and relevant how-to guides. Keep app-specific codes in a [downstream catalog](docs/how-to/how-to-create-a-downstream-error-registry.md), not in the shared HTTP registry.

## Build and inspect the package

`npm run build` uses tsdown to bundle the root and `./testing` entrypoints as ESM and CommonJS with source maps. It also bundles declarations using `tsconfig.declarations.json`, emitting `.d.mts` for ESM and `.d.cts` for CommonJS with format-specific relative imports. The declaration config falls back to a minimal build-only Vitest stub when the optional peer is absent; consumers using `./testing` still need real Vitest. The corresponding exports in `package.json` point to files in `dist/`; only `dist/` is included in the npm package contents.

```sh
npm run test:packed
dagger api call ci tarball export --path .
```

`test:packed` (the Dagger `pack` check) builds the package, runs `test:types` against its public exports with strict NodeNext ESM and CommonJS consumer fixtures in `test/types/`, then `test/check-packed.mjs` packs a tarball, installs it into a clean consumer in a temporary directory, and runs the fixtures in `test/packed/`: the root entry loads through ESM and CommonJS, the testing subpath loads through ESM, and CommonJS `require` of the testing subpath is rejected. `tarball` returns the packed `.tgz`; inspect its contents if you change exports or build configuration. The `./testing` subpath uses Vitest and declares it as an optional peer dependency; consumers using these helpers need Vitest. Do not edit generated `dist/` files directly.

## Releases

Every push to `main` that passes the checks is released. The [Delivery workflow](.github/workflows/delivery.yml) calls [Cattle Drive](https://github.com/ibuchanan/ranch-rig-cattle-drive)'s reusable workflow, which runs `dagger check`, then the Dagger `release` function. `release` hands every Git and GitHub step to the Cattle Drive Dagger module and keeps only this repository's toolchain, checks, and tarball. It:

1. Clones `main` from GitHub (never your working tree) and lets `git-cliff` derive the next version from the Conventional Commits since the last tag: breaking changes bump the minor version while on 0.x, features bump minor, and everything else bumps patch.
2. Updates `package.json`, `package-lock.json`, and `CHANGELOG.md`, runs `npm run format`, then runs every check against the result and builds the tarball from it.
3. Commits `chore(release): vX.Y.Z` as `github-actions[bot]`, creates an annotated tag whose message is the release notes, and pushes `main` and the tag together.
4. Publishes a GitHub Release with the notes and the npm tarball attached. Consumers install a release from its tarball URL, such as `npm install https://github.com/ibuchanan/forge-ahead-errors/releases/download/v0.6.0/forge-ahead-errors-0.6.0.tgz`.

A push with nothing releasable, such as only `chore(deps)` or release commits, releases nothing. Because the release commits to `main`, pull before you start the next change; `git config pull.rebase true` keeps your history linear.

Write release notes in commit messages, not in `CHANGELOG.md`: the subject becomes the changelog entry, and a `BREAKING CHANGE:` footer becomes the migration note on a breaking entry. To preview the notes for the next release without changing files, run `npx git-cliff --offline --unreleased --bumped-version` for the version or `npx git-cliff --offline --unreleased` for the notes. `npm run changelog` prepends them to `CHANGELOG.md`; do not commit that change, because the release writes the changelog itself.

To rehearse a release from your machine, prepare and verify it without pushing:

```sh
secretspec run -- dagger api call ci release --github-token=env://GITHUB_TOKEN --dry-run
```

[`secretspec.toml`](secretspec.toml) declares the one secret releasing needs, `GITHUB_TOKEN`, and `secretspec run` injects it into the `dagger` process, which reads it with `env://`. Locally the token resolves through your `shared_secrets` SecretSpec provider alias; `secretspec check` prompts for it if it is missing. In GitHub Actions the workflow supplies `GITHUB_TOKEN` directly. `dagger check` needs no secrets.

If a release pushed its tag but failed to publish, create or complete the GitHub Release with `secretspec run -- dagger api call ci publish --github-token=env://GITHUB_TOKEN --tag=vX.Y.Z`. It is safe to rerun: it uploads only a missing tarball. Tags up to v0.6.1 are lightweight and carry no notes, so pass `--notes` for those.

## Troubleshoot a local checkout

- **Node version mismatch:** switch to Node.js 22 and reinstall with `npm ci`.
- **Stale declarations or exports:** run `npm run build`, then inspect `dist/` and `package.json` exports; use `npm run test:packed` to confirm package contents.
- **Formatting or lint failure:** run `npm run format` or `npm run lint:fix` as appropriate, review edits, then rerun `npm run check`.
- **Unexpected build or coverage artifacts:** run `npm run clean`, then `npm ci` and `npm run check`.
