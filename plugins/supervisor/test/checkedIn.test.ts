/**
 * Which suss runs when the project is in a git repository: the copy
 * somebody installed, or the plugin's own when git has files of the
 * project's copy. Every case builds a repository with git itself.
 */

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runHook } from "../demo/play.mjs";
import { findSuss, runSuss } from "../scripts/suss.mjs";
import {
  fakeSussCalls,
  installFakeSuss,
  installPackage,
  scriptFakeSuss,
} from "./fakeSuss.js";

import type { GitAnswer } from "../scripts/types.js";

const SUSS = path.join("node_modules", "@suss", "cli");

let work: string;
let project: string;
let plugin: string;

beforeEach(() => {
  work = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-checked-in-")),
  );
  project = path.join(work, "project");
  plugin = path.join(work, "plugin");
  fs.mkdirSync(project);
  fs.mkdirSync(path.join(plugin, ".claude-plugin"), { recursive: true });
  fs.writeFileSync(
    path.join(plugin, ".claude-plugin", "plugin.json"),
    JSON.stringify({ name: "suss", version: "0.40.0" }),
  );
  install(plugin, "0.40.0");
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(work, { recursive: true, force: true });
});

function install(dir: string, version = "0.41.0"): void {
  installPackage(dir, { pkg: "@suss/cli", bin: "suss", version, source: "" });
}

function git(cwd: string, ...args: string[]): void {
  const settings = [
    "user.name=t",
    "user.email=t@example.com",
    "protocol.file.allow=always",
    "init.defaultBranch=main",
  ].flatMap((one) => ["-c", one]);
  execFileSync("git", [...settings, ...args], { cwd, stdio: "ignore" });
}

/** A repository that ignores `node_modules`, as most do. */
function repository(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, "init");
  fs.writeFileSync(path.join(dir, ".gitignore"), "node_modules\n");
  commitAll(dir);
}

function commitAll(dir: string): void {
  git(dir, "add", "--force", "--all");
  git(dir, "commit", "--message", "all");
}

function chosen(from = project): string {
  return findSuss(from, plugin).from;
}

describe("a copy somebody installed", () => {
  it("runs when git ignores node_modules", () => {
    repository(project);
    install(project);

    const suss = findSuss(project, plugin);

    expect(suss.from).toBe("project");
    expect(suss.leftOut).toBeUndefined();
  });

  it("runs when it is behind a link into a store, as with pnpm", () => {
    repository(project);
    const store = path.join(project, "node_modules", ".pnpm", "suss@0.41.0");
    install(store);
    fs.mkdirSync(path.join(project, "node_modules", "@suss"));
    fs.symlinkSync(path.join(store, SUSS), path.join(project, SUSS));

    expect(chosen()).toBe("project");
  });

  it("runs in a workspace when it is installed at the root", () => {
    const app = path.join(project, "apps", "web");
    repository(project);
    fs.mkdirSync(app, { recursive: true });
    install(project);

    expect(chosen(app)).toBe("project");
  });

  it("runs in a linked worktree that finds the main checkout's copy", () => {
    repository(project);
    install(project);
    const worktree = path.join(project, "worktrees", "one");
    git(project, "worktree", "add", worktree);

    expect(chosen(worktree)).toBe("project");
  });

  it("runs outside a repository, with git or without it", () => {
    install(project);
    expect(chosen()).toBe("project");

    vi.stubEnv("PATH", "");
    expect(chosen()).toBe("project");
  });
});

describe("a copy that is checked into git", () => {
  it("stays out, and the line says which file git has", () => {
    install(project, "0.41.0");
    git(project, "init");
    commitAll(project);

    const suss = findSuss(project, plugin);

    expect(suss.from).toBe("plugin");
    expect(suss.leftOut).toBe(
      "The suss plugin runs its own @suss/cli 0.40.0 here instead of the project's @suss/cli 0.41.0, because git tracks files the project's copy loads, such as node_modules/@suss/cli/dist/bin.js.",
    );
  });

  it("stays out when it is in a folder above the project", () => {
    const app = path.join(project, "apps", "web");
    fs.mkdirSync(app, { recursive: true });
    install(project);
    git(project, "init");
    commitAll(project);

    expect(chosen(app)).toBe("plugin");
  });

  it("stays out behind a link, whether git has the folder or the link", () => {
    repository(project);
    const vendored = path.join(project, "vendored");
    install(vendored);
    fs.mkdirSync(path.join(project, "node_modules", "@suss"), {
      recursive: true,
    });
    fs.symlinkSync(path.join(vendored, SUSS), path.join(project, SUSS));
    expect(chosen()).toBe("project");

    git(project, "add", "--force", "vendored");
    expect(chosen()).toBe("plugin");

    git(project, "rm", "--cached", "-r", "vendored");
    git(project, "add", "--force", SUSS);
    expect(chosen()).toBe("plugin");
  });

  it("stays out in a submodule", () => {
    const library = path.join(work, "library");
    install(library);
    git(library, "init");
    commitAll(library);
    repository(project);
    git(project, "submodule", "add", library, "library");

    expect(chosen(path.join(project, "library"))).toBe("plugin");
  });

  it("stays out in a linked worktree", () => {
    install(project);
    git(project, "init");
    commitAll(project);
    const worktree = path.join(work, "worktree");
    git(project, "worktree", "add", worktree);

    expect(chosen(worktree)).toBe("plugin");
  });

  it("stays out when git has only a package it loads", () => {
    repository(project);
    install(project);
    const loaded = path.join(project, "node_modules", "yaml", "index.js");
    fs.mkdirSync(path.dirname(loaded));
    fs.writeFileSync(loaded, "");
    git(project, "add", "--force", loaded);

    expect(chosen()).toBe("plugin");
  });

  it("stays out when the folder's name has other letters on the disk than in git", () => {
    const app = path.join(project, "caf\u0065\u0301");
    install(app);
    git(project, "init");
    git(project, "config", "core.precomposeunicode", "false");
    commitAll(project);
    git(project, "config", "core.precomposeunicode", "true");

    expect(chosen(app)).toBe("plugin");
  });

  it("stays out when a hook from another repository sets GIT_DIR", () => {
    const other = path.join(work, "other");
    repository(other);
    install(project);
    git(project, "init");
    commitAll(project);
    vi.stubEnv("GIT_DIR", path.join(other, ".git"));

    expect(chosen()).toBe("plugin");
  });

  it("runs without a line when it is the plugin's own copy too", () => {
    const inProject = path.join(project, "plugins", "supervisor");
    fs.mkdirSync(path.dirname(inProject), { recursive: true });
    fs.renameSync(plugin, inProject);
    fs.rmSync(path.join(inProject, "node_modules"), { recursive: true });
    install(project);
    git(project, "init");
    commitAll(project);

    const suss = findSuss(project, inProject);

    expect(suss.prefix).toEqual([path.join(project, SUSS, "dist", "bin.js")]);
    expect(suss.leftOut).toBeUndefined();
  });

  it("stays out in a repository when git isn't on the machine", () => {
    repository(project);
    install(project);
    vi.stubEnv("PATH", "");

    const suss = findSuss(project, plugin);

    expect(suss.from).toBe("plugin");
    expect(suss.leftOut).toMatch(
      /because git wasn't found, and only git can say whether the project's copy is checked in\.$/,
    );
  });

  it("stays out, with git's own words, when git can't say", () => {
    repository(project);
    install(project);
    fs.writeFileSync(path.join(project, ".git", "index"), "not an index");

    const suss = findSuss(project, plugin);

    expect(suss.from).toBe("plugin");
    expect(suss.leftOut).toMatch(
      /because git couldn't say whether the project's copy is checked in: \w.*\.$/,
    );
  });
});

describe("asking git once", () => {
  it("keeps the answer until git's index has changed", () => {
    repository(project);
    const inCopy = path.join(project, SUSS, "dist", "chunk.js");
    fs.mkdirSync(path.dirname(inCopy), { recursive: true });
    fs.writeFileSync(inCopy, "");
    git(project, "switch", "--create", "other");
    commitAll(project);
    git(project, "switch", "main");
    install(project);
    const asked: GitAnswer[] = [];
    const session = {
      gitAnswer: () => asked.at(-1) ?? null,
      setGitAnswer: (answer: GitAnswer) => {
        asked.push(answer);
      },
      setLeftOut: () => undefined,
    };
    const from = () => findSuss(project, plugin, session).from;

    expect([from(), from()]).toEqual(["project", "project"]);
    expect(asked).toHaveLength(1);

    git(project, "switch", "other");
    expect([from(), from()]).toEqual(["plugin", "plugin"]);
    expect(asked).toHaveLength(2);
  });
});

describe("telling the developer", () => {
  const SCRIPTS = path.resolve(__dirname, "../scripts");
  const NEVER = 'throw new Error("the project\'s copy should not run");';

  function hook(name: string, extra: Record<string, unknown> = {}) {
    const input = { session_id: "checked-in-test", cwd: project, ...extra };
    return runHook({ hook: name, input }, project, {
      CLAUDE_PLUGIN_ROOT: plugin,
    });
  }

  it("says it once in a session, and the hooks run the plugin's copy", () => {
    fs.symlinkSync(SCRIPTS, path.join(plugin, "scripts"));
    installFakeSuss(plugin, {});
    scriptFakeSuss(project, {});
    installPackage(project, {
      pkg: "@suss/cli",
      bin: "suss",
      version: "0.41.0",
      source: NEVER,
    });
    git(project, "init");
    commitAll(project);

    const ran = [
      hook("session-start"),
      hook("prompt", { prompt: "add a route" }),
      hook("stop"),
      hook("session-start"),
      hook("session-end", { reason: "other" }),
    ];

    expect(ran[0]?.output?.systemMessage).toMatch(
      /^The suss plugin runs its own @suss\/cli 99\.0\.0 here instead of the project's @suss\/cli 0\.41\.0, because .*\.$/,
    );
    expect(ran.map((one) => one.stdout.includes("runs its own"))).toEqual([
      true,
      false,
      false,
      false,
      false,
    ]);
    expect(fakeSussCalls(project).map(([command]) => command)).toContain(
      "extract",
    );
  });

  it("starts the plugin's MCP server, and says why on stderr", () => {
    const mcp = { pkg: "@suss/mcp", bin: "suss-mcp" };
    installPackage(plugin, {
      ...mcp,
      version: "0.40.0",
      source:
        "process.stdout.write(JSON.stringify([process.cwd(), ...process.argv.slice(2)]));",
    });
    installPackage(project, { ...mcp, version: "0.41.0", source: NEVER });
    git(project, "init");
    commitAll(project);

    const run = spawnSync(process.execPath, [path.join(SCRIPTS, "mcp.mjs")], {
      cwd: project,
      encoding: "utf8",
      env: { ...process.env, CLAUDE_PLUGIN_ROOT: plugin },
    });

    expect(run.stdout).toBe(JSON.stringify([project, project]));
    expect(run.stderr).toMatch(
      /^\[suss\] The suss plugin runs its own @suss\/mcp 0\.40\.0 here .*\.\n$/,
    );
  });
});

describe("the release npx fetches", () => {
  /** Does what npx does with these arguments, for a package that is already fetched. */
  const NPX = `#!/bin/sh
echo "$PWD" > "$NPX_LOG"
while [ "\${1#--}" != "$1" ]; do shift; done
PATH="$FETCHED/node_modules/.bin:$PATH" exec "$@"
`;

  it("starts npx beside the plugin's scripts, and runs in the project", async () => {
    const fetched = path.join(work, "fetched");
    installPackage(fetched, {
      pkg: "@suss/cli",
      bin: "suss",
      version: "0.40.0",
      source:
        "process.stdout.write(JSON.stringify([process.cwd(), process.argv.slice(1)])); process.exitCode = 3;",
    });
    const programs = path.join(work, "programs");
    fs.mkdirSync(programs);
    fs.writeFileSync(path.join(programs, "npx"), NPX, { mode: 0o755 });
    fs.symlinkSync(process.execPath, path.join(programs, "node"));
    const log = path.join(work, "npx.log");
    vi.stubEnv("PATH", `${programs}${path.delimiter}/usr/bin:/bin`);
    vi.stubEnv("FETCHED", fetched);
    vi.stubEnv("NPX_LOG", log);
    fs.rmSync(path.join(plugin, "node_modules"), { recursive: true });

    const suss = findSuss(project, plugin);
    const run = await runSuss(suss, ["ask", "what reads a b"], {
      cwd: project,
      timeoutMs: 30_000,
    });

    expect(suss.from).toBe("npx");
    expect(run).toEqual({
      code: 3,
      stderr: "",
      stdout: JSON.stringify([
        project,
        [path.join(fetched, SUSS, "dist/bin.js"), "ask", "what reads a b"],
      ]),
    });
    expect(fs.readFileSync(log, "utf8").trim()).toBe(
      path.resolve(__dirname, "../scripts"),
    );
  });
});
