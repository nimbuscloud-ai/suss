/**
 * Which suss the hooks run, and running it.
 *
 * The project's own suss comes first, the one `node_modules/.bin/suss`
 * runs, provided somebody installed it and it is the release this plugin
 * was built against or a newer one, because the hooks use flags older
 * releases lack. Then the plugin's own copy: a `@suss/cli` installed
 * beside the plugin, or else the pinned release fetched once through
 * npx. The pin is the plugin's version, which moves in step with suss.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { whyNotInstalled } from "./checkedIn.mjs";
import { askLiveServer } from "./live.mjs";
import { foldersUp, readJson } from "./session.mjs";

/** @typedef {import("./types.js").GitMemory} GitMemory */
/** @typedef {import("./types.js").SussCommand} SussCommand */
/** @typedef {import("./types.js").SussRun} SussRun */

const SCRIPTS = path.dirname(fileURLToPath(import.meta.url));

/** The variable that tells a fetched suss which project to run in. */
export const PROJECT_VARIABLE = "SUSS_PLUGIN_PROJECT";

/**
 * The suss release this plugin was built against.
 *
 * @param {string} pluginRoot
 * @returns {string | null}
 */
export function pinnedVersion(pluginRoot) {
  const manifest = readJson(
    path.join(pluginRoot, ".claude-plugin", "plugin.json"),
    { version: null },
  );
  return typeof manifest.version === "string" ? manifest.version : null;
}

/**
 * How to run one of suss's executables: the copy installed in the
 * project, the plugin's, or the pinned release through npx.
 *
 * @param {{ pkg: string, bin: string, projectDir: string, pluginRoot: string, memory?: GitMemory | undefined }} where
 * @returns {SussCommand}
 */
export function findExecutable(where) {
  const { pkg, bin, projectDir, pluginRoot, memory } = where;
  const own = pluginsOwn(where);
  const project = findPackage(pkg, bin, projectDir);
  const pinned = pinnedVersion(pluginRoot);
  if (project === null || !atLeast(project.version, pinned)) {
    return own;
  }

  // Both are the same file when somebody works on the plugin itself.
  if (own.prefix[0] === project.file) {
    return own;
  }

  const why = whyNotInstalled(project.dir, SCRIPTS, memory);
  if (why === null) {
    return runWithNode(project, "project");
  }
  return {
    ...own,
    leftOut: `The suss plugin runs its own ${named(pkg, own.version)} here instead of the project's ${named(pkg, project.version)}, because ${why}.`,
  };
}

/**
 * The package with as much of its version as looks like one, because a
 * manifest can have any text there.
 *
 * @param {string} pkg
 * @param {string | null} version
 */
function named(pkg, version) {
  const [shown] = /^\d+\.\d+\.\d+[\w.+-]*/.exec(version ?? "") ?? [];
  return shown === undefined ? pkg : `${pkg} ${shown}`;
}

/**
 * npm takes a package, settings and programs from the folder it starts
 * in, and this has to be the plugin's own suss. So npx starts beside
 * this script, and the script it runs there goes back to the project.
 *
 * @param {{ pkg: string, bin: string, projectDir: string, pluginRoot: string }} where
 * @returns {SussCommand}
 */
function pluginsOwn({ pkg, bin, projectDir, pluginRoot }) {
  const beside = findPackage(pkg, bin, pluginRoot);
  if (beside !== null) {
    return runWithNode(beside, "plugin");
  }
  const pinned = pinnedVersion(pluginRoot);
  return {
    command: process.platform === "win32" ? "npx.cmd" : "npx",
    prefix: [
      "--yes",
      `--package=${pkg}@${pinned ?? "latest"}`,
      "node",
      "runFetched.mjs",
      pkg,
      bin,
    ],
    from: "npx",
    version: pinned,
    shell: process.platform === "win32",
    cwd: SCRIPTS,
    env: { [PROJECT_VARIABLE]: projectDir },
  };
}

/**
 * The suss the hooks run in this project. With a session, git's answer
 * and the line about a copy that is left out go into its record.
 *
 * @param {string} projectDir
 * @param {string} pluginRoot
 * @param {import("./types.js").SussMemory} [session]
 */
export function findSuss(projectDir, pluginRoot, session) {
  const suss = findExecutable({
    pkg: "@suss/cli",
    bin: "suss",
    projectDir,
    pluginRoot,
    memory: session,
  });
  if (suss.leftOut !== undefined) {
    session?.setLeftOut(suss.leftOut);
  }
  return suss;
}

/**
 * Starts an executable `findExecutable` found, so that it works in the
 * project wherever it has to start.
 *
 * @param {SussCommand} found
 * @param {string[]} args
 * @param {import("node:child_process").SpawnOptions & { cwd: string }} options
 */
export function startExecutable(found, args, options) {
  return spawn(found.command, [...found.prefix, ...args], {
    ...options,
    cwd: found.cwd ?? options.cwd,
    env: { ...(options.env ?? process.env), ...found.env },
    shell: found.shell,
  });
}

/** @typedef {{ dir: string, file: string, version: string | null }} FoundPackage */

/**
 * @param {FoundPackage} found
 * @param {SussCommand["from"]} from
 * @returns {SussCommand}
 */
function runWithNode({ file, version }, from) {
  return {
    command: process.execPath,
    prefix: [file],
    from,
    version,
    shell: false,
  };
}

/**
 * The package and its executable, looked up the way node looks up a
 * package: in `node_modules` here and in every directory above.
 *
 * @param {string} pkg
 * @param {string} bin
 * @param {string} fromDir
 * @returns {FoundPackage | null}
 */
export function findPackage(pkg, bin, fromDir) {
  for (const above of foldersUp(path.resolve(fromDir))) {
    const dir = path.join(above, "node_modules", pkg);
    const manifest =
      /** @type {{ bin?: Record<string, string>, version?: string } | null} */ (
        readJson(path.join(dir, "package.json"), null)
      );
    const relative = manifest?.bin?.[bin];
    const file = typeof relative === "string" ? path.join(dir, relative) : null;
    // A workspace checkout that was never built has the manifest and no
    // executable, so keep looking.
    if (file === null || !fs.existsSync(file)) {
      continue;
    }

    const version = manifest?.version;
    return {
      dir,
      file,
      version: typeof version === "string" ? version : null,
    };
  }
  return null;
}

/**
 * Whether `version` is `wanted` or newer, comparing the three numbers.
 *
 * @param {string | null} version
 * @param {string | null} wanted
 */
export function atLeast(version, wanted) {
  if (wanted === null) {
    return true;
  }
  const have = numbersOf(version);
  const need = numbersOf(wanted);
  if (have === null || need === null) {
    return false;
  }
  for (const [index, part] of need.entries()) {
    const own = have[index] ?? 0;
    if (own !== part) {
      return own > part;
    }
  }
  return true;
}

/** @param {string | null} version */
function numbersOf(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version ?? "");
  return match === null ? null : match.slice(1).map(Number);
}

/**
 * `limitMs` is the limit the caller set, which a timeout reports. The CLI
 * runs with `timeoutMs`, what is left of it after the live server was
 * asked first.
 *
 * @typedef {{ cwd: string, timeoutMs: number, limitMs?: number, notBefore?: number, onSpawn?: (child: import("node:child_process").ChildProcess) => void }} RunOptions
 */

/**
 * Runs suss and collects what it printed. The MCP server for this
 * project runs the command when it is up and serves it, and the CLI runs
 * it otherwise. Never rejects: a run that could not start, or ran past
 * its deadline, comes back with `failure`.
 *
 * @param {SussCommand} suss
 * @param {string[]} args
 * @param {RunOptions} options
 * @returns {Promise<SussRun>}
 */
export async function runSuss(suss, args, options) {
  const deadline = Date.now() + options.timeoutMs;
  const served = await askLiveServer(
    options.cwd,
    args,
    options.timeoutMs,
    options.notBefore,
  );
  if (served !== null) {
    return served;
  }
  // A server that held the request until the deadline has used the
  // budget, so the CLI gets only what is left of it.
  return await runCli(suss, args, {
    ...options,
    timeoutMs: deadline - Date.now(),
    limitMs: options.timeoutMs,
  });
}

/**
 * @param {SussCommand} suss
 * @param {string[]} args
 * @param {RunOptions} options
 * @returns {Promise<SussRun>}
 */
function runCli(suss, args, options) {
  if (options.timeoutMs <= 0) {
    return Promise.resolve({
      code: null,
      stdout: "",
      stderr: "",
      failure: "suss had no time left to run",
      late: true,
    });
  }
  return new Promise((resolve) => {
    const child = startExecutable(suss, args, {
      cwd: options.cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, SUSS_NO_UPDATE_NOTICE: "1" },
    });
    options.onSpawn?.(child);

    let stdout = "";
    let stderr = "";
    let late = false;
    let settled = false;
    child.stdout?.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk;
    });
    const deadline = setTimeout(() => {
      late = true;
      child.kill("SIGTERM");
    }, options.timeoutMs);

    /** @param {SussRun} run */
    const finish = (run) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(deadline);
      resolve(run);
    };
    child.on("error", (error) => {
      finish({
        code: null,
        stdout,
        stderr,
        failure: `suss could not start: ${error.message}`,
      });
    });
    child.on("close", (code) => {
      finish({
        code,
        stdout,
        stderr,
        ...(late
          ? {
              failure: `suss did not finish within ${spokenLimit(options.limitMs ?? options.timeoutMs)}`,
              late,
            }
          : {}),
      });
    });
  });
}

/**
 * A time limit as the developer would say it. A limit under a second
 * stays in milliseconds, so it never reads as "0s".
 *
 * @param {number} ms
 */
function spokenLimit(ms) {
  if (ms < 1000) {
    return `${Math.round(ms)}ms`;
  }
  return `${Math.round(ms / 1000)}s`;
}

/**
 * The first lines of what a failed run printed, for a note the agent or
 * the developer reads.
 *
 * @param {SussRun} run
 */
export function whyItFailed(run) {
  const printed = run.stderr
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, 3)
    .join(" ");
  return (
    run.failure ?? (printed.length > 0 ? printed : `suss exited ${run.code}`)
  );
}
