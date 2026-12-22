import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { hide, restoreHidden, runCommand } from "./stoppable.mjs";

const STOPPABLE = pathToFileURL(
  path.join(import.meta.dirname, "stoppable.mjs"),
).href;

/** A made-up app with an installed dependency to hide. */
function appFolder() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stoppable-"));
  fs.mkdirSync(path.join(dir, "node_modules"));
  return dir;
}

function hasModules(dir) {
  return fs.existsSync(path.join(dir, "node_modules"));
}

test("a hidden path is out of the way until it is put back", () => {
  const dir = appFolder();
  const restore = hide(dir, ["node_modules", "never-there"]);

  assert.equal(hasModules(dir), false);
  restore();
  assert.deepEqual(fs.readdirSync(dir), ["node_modules"]);
});

test("the next run puts back what a killed one left hidden", () => {
  const dir = appFolder();
  hide(dir, ["node_modules"]);

  restoreHidden(dir, ["node_modules"]);

  assert.deepEqual(fs.readdirSync(dir), ["node_modules"]);
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  test(`${signal} puts back every running app's paths and ends its commands`, async () => {
    const dirs = [appFolder(), appFolder()];
    const script = `
      import { hide, runCommand, undoWhenStopped } from ${JSON.stringify(STOPPABLE)};
      undoWhenStopped();
      for (const dir of ${JSON.stringify(dirs)}) {
        hide(dir, ["node_modules"]);
        runCommand(process.execPath, ["-e", "require('fs').writeFileSync('pid', String(process.pid)); setInterval(() => {}, 1000)"], { cwd: dir });
      }
    `;
    const child = spawn(process.execPath, [
      "--input-type=module",
      "-e",
      script,
    ]);
    const pidFiles = dirs.map((dir) => path.join(dir, "pid"));
    const pids = () =>
      pidFiles.map((file) =>
        fs.existsSync(file) ? Number(fs.readFileSync(file, "utf8")) : 0,
      );
    while (pids().includes(0)) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.deepEqual(dirs.map(hasModules), [false, false]);

    child.kill(signal);
    const [code] = await once(child, "exit");

    assert.equal(code, signal === "SIGTERM" ? 143 : 130);
    assert.deepEqual(dirs.map(hasModules), [true, true]);
    for (const pid of pids()) {
      await assertEnds(pid);
    }
  });
}

async function assertEnds(pid) {
  for (let tries = 0; tries < 100; tries++) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`process ${pid} is still running`);
}

test("a command's output, exit code and timeout come back", async () => {
  const run = await runCommand(process.execPath, [
    "-e",
    "console.log('out'); console.error('err'); process.exitCode = 3",
  ]);
  const slow = await runCommand(
    process.execPath,
    ["-e", "setInterval(() => {}, 1000)"],
    { timeoutMs: 200 },
  );
  const missing = await runCommand("no-such-command-here", []);

  assert.deepEqual(
    [run.status, run.stdout, run.stderr, run.timedOut],
    [3, "out\n", "err\n", false],
  );
  assert.equal(slow.timedOut, true);
  assert.equal(missing.status, null);
  assert.equal(missing.error.code, "ENOENT");
});
