import { type CattleDrive, cattleDrive } from "@dagger.io/cattle-drive";
import {
  type Container,
  dag as core,
  type Directory,
  type File,
  type Secret,
  type Workspace,
} from "@dagger.io/core";
import { check, func, object } from "@dagger.io/module";

/** Where the repository sits in every container, checks and releases alike. */
const SRC = "/src";

const NPM_CI = ["npm", "ci", "--no-audit", "--no-fund"];
const FORMAT = ["npm", "run", "format"];
const GIT_CLIFF = "node_modules/.bin/git-cliff";

/** The package.json scripts a release must pass, the same ones `dagger check` runs. */
const VERIFY = [
  "lint:check",
  "format:check",
  "typecheck",
  "test",
  "test:packed",
];

/**
 * CI and continuous delivery for the errors package. Checks run the
 * package.json scripts, so the scripts stay the single definition of how the
 * library is verified. Cattle Drive does every Git and GitHub step of a
 * release; this module supplies only the toolchain, the checks and the tarball.
 */
@object()
export class Ci {
  /** Node.js image everything runs on. Keep its major in step with .nvmrc. */
  @func()
  baseImageAddress: string;

  /** Git remote that releases are cut from and pushed to. */
  @func()
  repository: string;

  /** package.json, package-lock.json and .npmrc: all that `npm ci` reads. */
  manifest: Directory;

  /** The repository as Git sees it, without local-only state. */
  source: Directory;

  constructor(
    ws: Workspace,
    baseImageAddress = "node:22-bookworm",
    repository = "https://github.com/ibuchanan/forge-ahead-errors.git",
  ) {
    this.baseImageAddress = baseImageAddress;
    this.repository = repository;
    this.manifest = ws.directory("/", {
      include: ["package.json", "package-lock.json", ".npmrc"],
    });
    this.source = ws.directory("/", {
      gitignore: true,
      exclude: [".git", ".claude"],
    });
  }

  /** The workspace with locked dependencies installed, ready to run scripts. */
  @func()
  container(): Container {
    return (
      this.base()
        // Install from the manifest alone so source edits reuse this layer.
        .withDirectory(SRC, this.manifest)
        .withExec(NPM_CI)
        .withDirectory(SRC, this.source)
    );
  }

  /** The npm tarball built from the workspace, as `npm publish` would upload it. */
  @func()
  async tarball(): Promise<File> {
    return packTarball(this.container());
  }

  /** Biome lint and the prelint ast-grep library rules. */
  @func()
  @check()
  async lint(): Promise<void> {
    await npmRun(this.container(), "lint:check");
  }

  /** Biome formatting, without writing changes. */
  @func()
  @check()
  async format(): Promise<void> {
    await npmRun(this.container(), "format:check");
  }

  /** TypeScript typechecking of src and test. */
  @func()
  @check()
  async typecheck(): Promise<void> {
    await npmRun(this.container(), "typecheck");
  }

  /** The Vitest suite. */
  @func()
  @check()
  async test(): Promise<void> {
    await npmRun(this.container(), "test");
  }

  /** Build, type-test the public exports, and load the packed tarball from a clean consumer. */
  @func()
  @check()
  async pack(): Promise<void> {
    await npmRun(this.container(), "test:packed");
  }

  /**
   * Release everything on the remote main branch that is not released yet.
   * Cattle Drive prepares the version and changelog from the remote head;
   * every check runs on the prepared tree and the npm tarball is built from
   * it; only then does Cattle Drive commit, tag, push and publish the GitHub
   * Release with the tarball attached. Local, unpushed commits are never released.
   *
   * Safe to run on every push: when main has nothing releasable, or moves on
   * while a release is being prepared, it changes nothing and says so.
   */
  @func({ cache: "never" })
  async release(
    /** Token that can read the repository, push to main and tags, and create releases. */
    githubToken: Secret,
    /** Prepare and verify the release, then show it instead of pushing. */
    dryRun = false,
  ): Promise<string> {
    const drive = this.cattleDrive(githubToken).prepare(this.base(), NPM_CI, {
      format: FORMAT,
      gitCliff: GIT_CLIFF,
    });
    if (!(await drive.releasable())) return drive.reason();
    const prepared = drive.container();
    await Promise.all(VERIFY.map((script) => npmRun(prepared, script)));
    const tarball = await packTarball(prepared);
    return drive.ship({ assets: [tarball], dryRun });
  }

  /**
   * Create, or complete, the GitHub Release for a tag that was already
   * pushed, with the npm tarball built from the tagged commit. release() does
   * this itself; use this only to recover when that step failed.
   */
  @func({ cache: "never" })
  async publish(
    /** Token that can read the repository and create releases. */
    githubToken: Secret,
    /** The pushed release tag, such as v1.2.3. */
    tag: string,
    /** Release notes, only for lightweight tags (v0.6.1 and earlier), which carry no message. */
    notes = "",
  ): Promise<string> {
    const cattle = this.cattleDrive(githubToken);
    const tarball = await packTarball(
      cattle.checkout(tag, this.base(), NPM_CI),
    );
    return cattle.publish(tag, { assets: [tarball], notes });
  }

  /** Cattle Drive's defaults fit: main, npm metadata, github-actions[bot]. */
  private cattleDrive(githubToken: Secret): CattleDrive {
    return cattleDrive(this.repository, githubToken);
  }

  /** Node.js with Git configured for this repository's dependencies. */
  private base(): Container {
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
        .withWorkdir(SRC)
    );
  }
}

/** Build dist/ and pack it, as `npm publish` would. */
async function packTarball(installed: Container): Promise<File> {
  const out = installed
    .withExec(["npm", "run", "build"])
    .withExec(["mkdir", "-p", "/pack"])
    .withExec([
      "npm",
      "pack",
      "--ignore-scripts",
      "--pack-destination",
      "/pack",
    ])
    .directory("/pack");
  const [name] = await out.glob("*.tgz");
  if (name === undefined) {
    throw new Error("npm pack did not produce a tarball");
  }
  return out.file(name);
}

async function npmRun(installed: Container, script: string): Promise<void> {
  await installed.withExec(["npm", "run", script]).sync();
}
