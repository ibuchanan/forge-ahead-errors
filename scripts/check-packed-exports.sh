#!/usr/bin/env sh
set -eu

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
if [ ! -f "$repo_root/dist/index.mjs" ]; then
  echo "dist/ is missing: run npm run build before checking packed exports" >&2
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
mkdir -p "$consumer/node_modules/@forge-ahead"
tar -xzf "$tarball" -C "$consumer/node_modules/@forge-ahead"
mv "$consumer/node_modules/@forge-ahead/package" \
  "$consumer/node_modules/@forge-ahead/errors"
printf '{"name":"packed-export-consumer","private":true,"type":"module"}\n' \
  >"$consumer/package.json"
ln -s "$repo_root/node_modules/neverthrow" "$consumer/node_modules/neverthrow"
ln -s "$repo_root/node_modules/vitest" "$consumer/node_modules/vitest"

cd "$consumer"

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
  try {
    require("@forge-ahead/errors/testing");
    throw new Error("CommonJS require of @forge-ahead/errors/testing must be rejected");
  } catch (error) {
    if (error.code !== "ERR_PACKAGE_PATH_NOT_EXPORTED" && error.code !== "ERR_REQUIRE_ESM") {
      throw error;
    }
  }
'

echo "Packed testing subpath loads via ESM and rejects CommonJS require"
