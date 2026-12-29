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

/**
 * Answers Git's credential requests from $GITHUB_TOKEN, so the token reaches
 * Git through a secret variable and never appears in arguments or config.
 */
const CREDENTIAL_HELPER =
  '!f() { test "$1" = get && echo username=x-access-token && echo "password=$GITHUB_TOKEN"; }; f';

const GIT_CLIFF = "node_modules/.bin/git-cliff";

/**
 * Create a GitHub Release from /release/request.json, attach /release/$ASSET,
 * and print the release URL. Runs with $REPO_SLUG, $ASSET and $GITHUB_TOKEN.
 */
const PUBLISH_RELEASE = `set -eu
auth="Authorization: Bearer $GITHUB_TOKEN"
curl --fail-with-body -sS -X POST -H "$auth" \\
  -H "Accept: application/vnd.github+json" \\
  --data @/release/request.json -o /release/response.json \\
  "https://api.github.com/repos/$REPO_SLUG/releases" \\
  || { cat /release/response.json >&2; exit 1; }
id=$(node -p 'require("/release/response.json").id')
curl --fail-with-body -sS -X POST -H "$auth" \\
  -H "Content-Type: application/gzip" \\
  --data-binary "@/release/$ASSET" -o /dev/null \\
  "https://uploads.github.com/repos/$REPO_SLUG/releases/$id/assets?name=$ASSET"
node -p 'require("/release/response.json").html_url'
`;

/** The fixtures in test/packed, each run by node from the packed consumer. */
const PACKED_FIXTURES = [
  "root.mjs",
  "root.cjs",
  "testing.mjs",
  "testing-require.cjs",
];

/**
 * CI and continuous delivery for @forge-ahead/errors. Checks run the
 * package.json scripts, so the scripts stay the single definition of how the
 * library is verified; packaging and releasing exist only here.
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
    return this.packTarball(this.container().withExec(["npm", "run", "build"]));
  }

  /** Biome lint and the prelint ast-grep library rules. */
  @func()
  @check()
  async lint(): Promise<void> {
    await this.npmRun(this.container(), "lint:check");
  }

  /** Biome formatting, without writing changes. */
  @func()
  @check()
  async format(): Promise<void> {
    await this.npmRun(this.container(), "format:check");
  }

  /** TypeScript typechecking of src and test. */
  @func()
  @check()
  async typecheck(): Promise<void> {
    await this.npmRun(this.container(), "typecheck");
  }

  /** The Vitest suite. */
  @func()
  @check()
  async test(): Promise<void> {
    await this.npmRun(this.container(), "test");
  }

  /**
   * Build, type-test the public exports, and load the packed tarball from a
   * clean consumer: the root entry through ESM and CommonJS, the testing
   * subpath through ESM, and a rejected CommonJS require of the testing subpath.
   */
  @func()
  @check()
  async pack(): Promise<void> {
    await this.verifyPackage(this.container());
  }

  /**
   * Release everything on the remote main branch that is not released yet.
   * git-cliff derives the version from the Conventional Commits since the last
   * tag; package.json and CHANGELOG.md are bumped, every check runs against
   * the result, and only then is the release committed, tagged, pushed to main
   * together with the tag, and published as a GitHub Release with the npm
   * tarball attached. Local, unpushed commits are never released.
   *
   * Safe to run on every push: when main has nothing releasable, or moves on
   * while a release is being prepared, it changes nothing and says so.
   */
  @func({ cache: "never" })
  async release(
    /** Token that can read the repository, push to main and tags, and create releases. */
    githubToken: Secret,
    /** Name recorded as the release commit's author and committer. */
    authorName = "github-actions[bot]",
    /** Email recorded as the release commit's author and committer. */
    authorEmail = "41898282+github-actions[bot]@users.noreply.github.com",
    /** Prepare and verify the release, then show it instead of pushing. */
    dryRun = false,
  ): Promise<string> {
    const commit = await this.remote(githubToken)
      // Never pin main in dagger.lock: a release must see the remote as it is.
      .branch("main", { noLock: true })
      .commitSha();
    const installed = this.checkout(githubToken, commit);

    const version = (
      await installed
        .withExec([GIT_CLIFF, "--offline", "--bumped-version"])
        .stdout()
    )
      .trim()
      .replace(/^v/, "");
    const tag = `v${version}`;
    const tagged = await installed
      .withExec(["git", "tag", "--list", tag])
      .stdout();
    if (tagged.trim() !== "") {
      return `Nothing to release: main (${commit.slice(0, 7)}) has no releasable commits since ${tag}.`;
    }

    const prepared = installed
      .withExec(["npm", "version", version, "--no-git-tag-version"])
      .withExec([
        GIT_CLIFF,
        "--offline",
        "--tag",
        tag,
        "--unreleased",
        "--prepend",
        "CHANGELOG.md",
      ])
      // Locally the pre-commit hook formatted the release commit.
      .withExec(["npm", "run", "format"]);

    await this.verify(prepared);

    const committed = prepared
      .withEnvVariable("GIT_AUTHOR_NAME", authorName)
      .withEnvVariable("GIT_AUTHOR_EMAIL", authorEmail)
      .withEnvVariable("GIT_COMMITTER_NAME", authorName)
      .withEnvVariable("GIT_COMMITTER_EMAIL", authorEmail)
      .withExec([
        "git",
        "add",
        "package.json",
        "package-lock.json",
        "CHANGELOG.md",
      ])
      .withExec(["git", "commit", "-m", `chore(release): ${tag}`])
      .withExec(["git", "tag", tag]);

    const summary = await committed.withExec(["git", "show", "HEAD"]).stdout();
    if (dryRun) {
      return `Dry run: ${tag} was prepared and verified but not pushed.\n\n${summary}`;
    }

    try {
      await this.git(committed, githubToken, [
        "push",
        "--atomic",
        "origin",
        "HEAD:refs/heads/main",
        `refs/tags/${tag}`,
      ]).sync();
    } catch (error) {
      const head = (
        await this.git(this.base(), githubToken, [
          "ls-remote",
          this.repository,
          "refs/heads/main",
        ]).stdout()
      ).split(/\s/)[0];
      if (head !== undefined && head !== commit) {
        return `Not released: main moved to ${head.slice(0, 7)} while ${tag} was prepared from ${commit.slice(0, 7)}. The next release run includes both.`;
      }
      throw error;
    }

    try {
      const url = await this.publishRelease(committed, githubToken, tag);
      return `Released ${tag}: ${url}\n\n${summary}`;
    } catch (error) {
      throw new Error(
        `${tag} was pushed, but creating its GitHub Release failed. Retry with \`dagger api call ci publish --tag=${tag}\`. Cause: ${error}`,
      );
    }
  }

  /**
   * Create the GitHub Release for a tag that is already pushed: notes from
   * git-cliff and the npm tarball built from the tagged commit. release() does
   * this itself; use this only to recover when that step failed.
   */
  @func({ cache: "never" })
  async publish(
    /** Token that can read the repository and create releases. */
    githubToken: Secret,
    /** The pushed release tag, such as v1.2.3. */
    tag: string,
  ): Promise<string> {
    const commit = await this.remote(githubToken)
      .tag(tag, { noLock: true })
      .commitSha();
    return this.publishRelease(
      this.checkout(githubToken, commit),
      githubToken,
      tag,
    );
  }

  /** The release repository, read with the token so a private remote works too. */
  private remote(githubToken: Secret) {
    return core.git(this.repository, {
      httpAuthUsername: "x-access-token",
      httpAuthToken: githubToken,
    });
  }

  /** A clone of the repository at commit, with locked dependencies installed. */
  private checkout(githubToken: Secret, commit: string): Container {
    const clone = this.git(
      // Key the clone on the commit, so a moved branch is cloned again.
      this.base().withEnvVariable("RELEASE_COMMIT", commit),
      githubToken,
      ["clone", this.repository, SRC],
    )
      .withExec(["git", "checkout", "--detach", commit])
      .directory(SRC);
    return this.base().withDirectory(SRC, clone).withExec(NPM_CI);
  }

  /**
   * Run a Git command that talks to the remote. The token is exposed only to
   * this command, and the timestamp keeps a network call from being replayed
   * from the cache.
   */
  private git(ctr: Container, githubToken: Secret, args: string[]): Container {
    return ctr
      .withSecretVariable("GITHUB_TOKEN", githubToken)
      .withEnvVariable("GIT_REMOTE_AT", new Date().toISOString())
      .withExec([
        "git",
        "-c",
        `credential.helper=${CREDENTIAL_HELPER}`,
        ...args,
      ]);
  }

  /** Create the GitHub Release for the tag at HEAD and return its URL. */
  private async publishRelease(
    tagged: Container,
    githubToken: Secret,
    tag: string,
  ): Promise<string> {
    const tarball = await this.packTarball(
      tagged.withExec(["npm", "run", "build"]),
    );
    const asset = await tarball.name();
    const notes = await tagged
      .withExec([GIT_CLIFF, "--offline", "--current", "--strip", "header"])
      .stdout();
    const request = JSON.stringify({
      tag_name: tag,
      name: tag,
      body: notes.trim(),
    });
    const slug = new URL(this.repository).pathname.replace(/^\/|\.git$/g, "");
    const url = await tagged
      .withNewFile("/release/request.json", request)
      .withFile(`/release/${asset}`, tarball)
      .withEnvVariable("REPO_SLUG", slug)
      .withEnvVariable("ASSET", asset)
      .withEnvVariable("PUBLISHED_AT", new Date().toISOString())
      .withSecretVariable("GITHUB_TOKEN", githubToken)
      .withExec(["sh", "-c", PUBLISH_RELEASE])
      .stdout();
    return url.trim();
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

  /** Every check, against a container that has the repository installed. */
  private async verify(installed: Container): Promise<void> {
    await Promise.all([
      this.npmRun(installed, "lint:check"),
      this.npmRun(installed, "format:check"),
      this.npmRun(installed, "typecheck"),
      this.npmRun(installed, "test"),
      this.verifyPackage(installed),
    ]);
  }

  private async verifyPackage(installed: Container): Promise<void> {
    const built = installed.withExec(["npm", "run", "build"]);
    const tarball = await this.packTarball(built);
    let consumer = built
      .withDirectory("/consumer", built.directory(`${SRC}/test/packed`))
      .withNewFile(
        "/consumer/package.json",
        '{"name":"packed-export-consumer","private":true,"type":"module"}\n',
      )
      .withFile("/consumer/package.tgz", tarball)
      .withWorkdir("/consumer")
      .withExec([
        "npm",
        "install",
        "--ignore-scripts",
        "--no-save",
        "--no-package-lock",
        "--no-audit",
        "--no-fund",
        "--prefer-offline",
        "./package.tgz",
      ])
      // The testing helpers need Vitest, an optional peer; reuse the install.
      .withExec([
        "ln",
        "-s",
        `${SRC}/node_modules/vitest`,
        "node_modules/vitest",
      ]);
    for (const fixture of PACKED_FIXTURES) {
      consumer = consumer.withExec(["node", fixture]);
    }
    await Promise.all([this.npmRun(built, "test:types"), consumer.sync()]);
  }

  /** Pack a container whose dist/ is already built. */
  private async packTarball(built: Container): Promise<File> {
    const out = built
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

  private async npmRun(installed: Container, script: string): Promise<void> {
    await installed.withExec(["npm", "run", script]).sync();
  }
}
