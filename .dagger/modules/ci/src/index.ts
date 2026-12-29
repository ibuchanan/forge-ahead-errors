import {
  type Container,
  dag as core,
  type Directory,
  type Workspace,
} from "@dagger.io/core";
import { check, func, object } from "@dagger.io/module";

/**
 * CI for @forge-ahead/errors. Each check runs one of the package.json scripts
 * that `npm run check` (Lefthook) runs locally, so the scripts stay the single
 * definition of how the library is verified.
 */
@object()
export class Ci {
  /** Node.js image the checks run on. Keep its major in step with .nvmrc. */
  @func()
  baseImageAddress: string;

  /** package.json, package-lock.json and .npmrc: all that `npm ci` reads. */
  manifest: Directory;

  /** The repository as Git sees it, without local-only state. */
  source: Directory;

  constructor(ws: Workspace, baseImageAddress = "node:22-bookworm") {
    this.baseImageAddress = baseImageAddress;
    this.manifest = ws.directory("/", {
      include: ["package.json", "package-lock.json", ".npmrc"],
    });
    this.source = ws.directory("/", {
      gitignore: true,
      exclude: [".git", ".claude"],
    });
  }

  /** A container with locked dependencies installed and the source mounted. */
  @func()
  container(): Container {
    return (
      core
        .container()
        .from(this.baseImageAddress)
        // CI=true also stops Lefthook's postinstall from installing Git hooks.
        .withEnvVariable("CI", "true")
        // package-lock.json resolves @forge-ahead/prelint over git+ssh; the
        // repository is public, so fetch it over HTTPS without an SSH key.
        .withExec([
          "git",
          "config",
          "--global",
          "url.https://github.com/.insteadOf",
          "ssh://git@github.com/",
        ])
        .withMountedCache("/root/.npm", core.cacheVolume("npm"))
        .withWorkdir("/src")
        // Install from the manifest alone so source edits reuse this layer.
        .withDirectory("/src", this.manifest)
        .withExec(["npm", "ci", "--no-audit", "--no-fund"])
        .withDirectory("/src", this.source)
    );
  }

  /** Biome lint and the prelint ast-grep library rules. */
  @func()
  @check()
  async lint(): Promise<void> {
    await this.npmRun("lint:check");
  }

  /** Biome formatting, without writing changes. */
  @func()
  @check()
  async format(): Promise<void> {
    await this.npmRun("format:check");
  }

  /** TypeScript typechecking of src and test. */
  @func()
  @check()
  async typecheck(): Promise<void> {
    await this.npmRun("typecheck");
  }

  /** The Vitest suite. */
  @func()
  @check()
  async test(): Promise<void> {
    await this.npmRun("test");
  }

  /** Build, consumer type tests, and loading the packed tarball as a consumer. */
  @func()
  @check()
  async pack(): Promise<void> {
    await this.npmRun("pack:check");
  }

  private async npmRun(script: string): Promise<void> {
    await this.container().withExec(["npm", "run", script]).sync();
  }
}
