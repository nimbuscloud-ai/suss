/**
 * stoppable.mjs: child processes and hidden paths that a script stopped
 * halfway ends and puts back.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const running = new Set();
/** The paths that are out of the way now, for every app that is running. */
const hidden = new Set();

/** Where a hidden path is kept. */
function hiddenAt(at) {
  return `${at}.hidden-by-byte-check`;
}

function putBack(at) {
  if (!fs.existsSync(at) && fs.existsSync(hiddenAt(at))) {
    fs.renameSync(hiddenAt(at), at);
  }
  hidden.delete(at);
}

/**
 * Moves each path out of the way, and gives back a function that puts them
 * back. A fixture read without its `node_modules` is read the way a clone
 * with no dependencies installed is, where nothing is typed.
 */
export function hide(base, relatives = []) {
  const moved = relatives
    .map((relative) => path.join(base, relative))
    .filter((at) => fs.existsSync(at));
  for (const at of moved) {
    hidden.add(at);
    fs.renameSync(at, hiddenAt(at));
  }
  return () => {
    for (const at of moved) {
      putBack(at);
    }
  };
}

/** Puts back the paths an earlier run hid and was killed before it could restore. */
export function restoreHidden(base, relatives = []) {
  for (const relative of relatives) {
    putBack(path.join(base, relative));
  }
}

/**
 * Ends every child and puts back every hidden path when the script exits or
 * is told to stop. A process that a child started may live a little longer.
 */
export function undoWhenStopped() {
  process.on("exit", () => {
    for (const child of running) {
      child.kill("SIGKILL");
    }
    for (const at of [...hidden]) {
      putBack(at);
    }
  });
  const codes = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };
  for (const [signal, code] of Object.entries(codes)) {
    process.on(signal, () => process.exit(code));
  }
}

/** Runs a command to its end, like `spawnSync`, while other work goes on. */
export function runCommand(command, args, { timeoutMs, ...options } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      ...options,
      stdio: ["ignore", "pipe", "pipe"],
    });
    running.add(child);
    const output = { stdout: [], stderr: [] };
    for (const name of ["stdout", "stderr"]) {
      child[name].on("data", (chunk) => output[name].push(chunk));
    }
    let timedOut = false;
    const timer =
      timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            timedOut = true;
            child.kill("SIGKILL");
          }, timeoutMs);
    const end = (status, signal, error) => {
      clearTimeout(timer);
      running.delete(child);
      resolve({
        status,
        signal,
        error,
        timedOut,
        stdout: Buffer.concat(output.stdout).toString("utf8"),
        stderr: Buffer.concat(output.stderr).toString("utf8"),
      });
    };
    child.on("error", (error) => end(null, null, error));
    child.on("close", (status, signal) => end(status, signal, undefined));
  });
}
