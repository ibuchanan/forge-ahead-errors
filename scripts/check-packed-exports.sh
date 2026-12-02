#!/usr/bin/env sh
set -eu

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
if [ ! -f "$repo_root/dist/index.mjs" ] || [ ! -f "$repo_root/dist/index.cjs" ]; then
  echo "dist/ is incomplete: run npm run build before checking packed exports" >&2
  exit 1
fi

tmp_dir=$(mktemp -d)
trap 'rm -rf "$tmp_dir"' EXIT INT TERM

npm pack --ignore-scripts --silent --pack-destination "$tmp_dir" >/dev/null

tarball=
for candidate in "$tmp_dir"/*.tgz; do
  [ -f "$candidate" ] || continue
  tarball=$candidate
  break
done
if [ -z "$tarball" ]; then
  echo "npm pack did not produce a tarball" >&2
  exit 1
fi

consumer="$tmp_dir/consumer"
mkdir -p "$consumer"
printf '{"name":"packed-export-consumer","private":true,"type":"module"}\n' \
  >"$consumer/package.json"

(
  cd "$consumer"
  npm install --ignore-scripts --no-save --no-package-lock --no-audit \
    --no-fund --prefer-offline "$tarball" >/dev/null
)

# The testing helpers are an optional peer, so a consumer that uses them must
# provide Vitest. Reuse the repository install instead of downloading it again.
ln -s "$repo_root/node_modules/vitest" "$consumer/node_modules/vitest"

cd "$consumer"

node --input-type=module -e '
  import { err, ok, problemDetails } from "@forge-ahead/errors";

  if (ok("value").unwrapOr("fallback") !== "value") {
    throw new Error("ESM root entry did not expose a working Ok result");
  }
  if (err("failure").unwrapOr("fallback") !== "fallback") {
    throw new Error("ESM root entry did not expose a working Err result");
  }
  if (problemDetails(404, "missing").status !== 404) {
    throw new Error("ESM root entry did not expose problemDetails");
  }
'

node -e '
  const { err, ok, problemDetails } = require("@forge-ahead/errors");

  if (ok("value").unwrapOr("fallback") !== "value") {
    throw new Error("CommonJS root entry did not expose a working Ok result");
  }
  if (err("failure").unwrapOr("fallback") !== "fallback") {
    throw new Error("CommonJS root entry did not expose a working Err result");
  }
  if (problemDetails(404, "missing").status !== 404) {
    throw new Error("CommonJS root entry did not expose problemDetails");
  }
'

node --input-type=module -e '
  import { err, ok } from "@forge-ahead/errors";
  import { expectErr, expectOk } from "@forge-ahead/errors/testing";

  if (expectOk(ok("value")) !== "value") {
    throw new Error("expectOk did not unwrap an Ok from the packed package");
  }
  if (expectErr(err("failure")) !== "failure") {
    throw new Error("expectErr did not unwrap an Err from the packed package");
  }
'

node -e '
  let rejection;
  try {
    require("@forge-ahead/errors/testing");
  } catch (error) {
    rejection = error;
  }

  if (rejection === undefined) {
    throw new Error(
      "CommonJS require of @forge-ahead/errors/testing must be rejected",
    );
  }
  if (rejection.code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") {
    throw new Error(
      "Expected ERR_PACKAGE_PATH_NOT_EXPORTED for @forge-ahead/errors/testing, received " +
        (rejection.code || rejection.message),
    );
  }
'

echo "Packed consumer loads root via ESM and CommonJS, loads testing via ESM, and rejects testing via CommonJS"
