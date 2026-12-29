// Load the packed tarball the way a consumer would: pack the built package,
// install it into an empty consumer, and run each fixture in test/packed with
// node. Run through `npm run test:packed`, which builds first.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const FIXTURES = ["root.mjs", "root.cjs", "testing.mjs", "testing-require.cjs"];

const repo = resolve(import.meta.dirname, "..");
const work = mkdtempSync(join(tmpdir(), "forge-ahead-errors-packed-"));
const consumer = join(work, "consumer");

// Run npm and node as the same installation that started this script: the npm
// CLI running `npm run test:packed`, or `npm` from PATH otherwise (when run
// directly, or by Bun, whose npm_execpath is its own binary).
const npmCli = process.env.npm_execpath ?? "";
const npm = /\.c?js$/.test(npmCli) ? [process.execPath, npmCli] : ["npm"];

function run([command, ...prefix], args, cwd, stdio = "inherit") {
  return execFileSync(command, [...prefix, ...args], {
    cwd,
    encoding: "utf8",
    stdio,
  });
}

try {
  const [{ filename }] = JSON.parse(
    run(
      npm,
      ["pack", "--ignore-scripts", "--json", "--pack-destination", work],
      repo,
      ["ignore", "pipe", "inherit"],
    ),
  );

  mkdirSync(consumer);
  writeFileSync(
    join(consumer, "package.json"),
    '{"name":"packed-export-consumer","private":true,"type":"module"}\n',
  );
  for (const fixture of FIXTURES) {
    copyFileSync(join(repo, "test/packed", fixture), join(consumer, fixture));
  }
  run(
    npm,
    [
      "install",
      "--ignore-scripts",
      "--no-save",
      "--no-package-lock",
      "--no-audit",
      "--no-fund",
      "--prefer-offline",
      join(work, filename),
    ],
    consumer,
  );
  // The testing helpers need Vitest, an optional peer; reuse the repo's install.
  symlinkSync(
    join(repo, "node_modules/vitest"),
    join(consumer, "node_modules/vitest"),
    "dir",
  );

  for (const fixture of FIXTURES) {
    run([process.execPath], [fixture], consumer);
  }
  rmSync(work, { recursive: true, force: true });
  process.stdout.write(`Packed ${filename} loads from a clean consumer.\n`);
} catch (error) {
  process.stderr.write(`Packed consumer check failed; evidence: ${work}\n`);
  throw error;
}
