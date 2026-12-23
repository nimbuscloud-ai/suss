/**
 * summaryRuns.mjs: run one suss command that writes summaries, and compare
 * the files two runs wrote. byteCheck.mjs and partialCheck.mjs share it.
 */

import fs from "node:fs";
import path from "node:path";

import { runCommand } from "./stoppable.mjs";
import { ROOT } from "./workspacePackages.mjs";

const PEAK_HOOK = path.join(ROOT, "scripts", "peakMemory.cjs");

// The largest field extract takes about two minutes. One that runs ten
// times longer has hung.
const RUN_TIMEOUT_MS = 20 * 60 * 1000;

// V8 prints this and aborts, and a long native trace comes after it.
const OUT_OF_HEAP = /^FATAL ERROR: .*JavaScript heap out of memory/m;

export function seconds(ms) {
  return `${(ms / 1000).toFixed(2)}s`;
}

export function megabytes(bytes) {
  return bytes === null ? "?" : `${Math.round(bytes / (1024 * 1024))}MB`;
}

function summaryCount(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (Array.isArray(parsed)) {
      return parsed.length;
    }
    return Array.isArray(parsed.summaries) ? parsed.summaries.length : null;
  } catch {
    return null;
  }
}

function readPeak(file) {
  try {
    return Number(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** Where suss lists what an extract couldn't read, beside its output. */
function noteBeside(outFile) {
  return outFile.replace(/\.json$/, ".incomplete.json");
}

/** Removes what a run wrote: its summaries and the note beside them. */
export function removeOutput(outFile) {
  fs.rmSync(outFile, { force: true });
  fs.rmSync(noteBeside(outFile), { force: true });
}

/** Runs the build's CLI in `cwd` with `args`, writing to `outFile`. */
export async function runSuss({ build, args, cwd, outFile, nodeFlags }) {
  const peakFile = `${outFile}.peak`;
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  removeOutput(outFile);
  fs.rmSync(peakFile, { force: true });

  const argv = [
    ...nodeFlags,
    "--require",
    PEAK_HOOK,
    build.bin,
    ...args,
    "-o",
    outFile,
  ];
  const started = performance.now();
  const res = await runCommand(process.execPath, argv, {
    cwd,
    env: { ...process.env, PEAK_MEMORY_FILE: peakFile },
    timeoutMs: RUN_TIMEOUT_MS,
  });
  const wallMs = performance.now() - started;
  const peakBytes = readPeak(peakFile);
  fs.rmSync(peakFile, { force: true });
  const stderr = res.stderr.trim();
  return {
    outFile,
    exit: res.status,
    signal: res.signal,
    outOfHeap: OUT_OF_HEAP.test(stderr),
    timedOut: res.timedOut,
    wallMs,
    peakBytes,
    summaries: fs.existsSync(outFile) ? summaryCount(outFile) : null,
    // `--timing` prints this line, and without the flag it is left out.
    cache: /^\s*cache: (.*)$/m.exec(stderr)?.[1],
    stderrTail: stderr.split("\n").slice(-6).join("\n"),
  };
}

export function runFailure(run) {
  if (run.timedOut) {
    return `timed out after ${seconds(RUN_TIMEOUT_MS)}`;
  }
  if (run.outOfHeap) {
    return "ran out of memory at V8's heap limit, which --heap raises";
  }

  if (run.exit !== 0) {
    const how =
      run.exit === null ? `ended by ${run.signal}` : `exit ${run.exit}`;
    return `${how}: ${run.stderrTail}`;
  }
  if (!fs.existsSync(run.outFile)) {
    return "wrote no output";
  }
  // Two runs can skip the same file and still write the same bytes.
  const [skipped] = filesSkippedIn(run.outFile);
  return skipped === undefined
    ? null
    : `skipped ${skipped.files.join(", ")}: ${skipped.message}`;
}

/** The files this extract skipped, from the note beside its output. */
function filesSkippedIn(outFile) {
  const note = noteBeside(outFile);
  return fs.existsSync(note)
    ? JSON.parse(fs.readFileSync(note, "utf8")).unread.filter(
        (part) => part.kind === "fileSkipped",
      )
    : [];
}

/** The first byte where two files part, with a little of each around it. */
export function compareOutputs(left, right) {
  const a = fs.readFileSync(left);
  const b = fs.readFileSync(right);
  if (a.equals(b)) {
    return null;
  }
  const limit = Math.min(a.length, b.length);
  let offset = 0;
  while (offset < limit && a[offset] === b[offset]) {
    offset++;
  }
  let line = 1;
  for (let i = 0; i < offset; i++) {
    if (a[i] === 0x0a) {
      line++;
    }
  }
  const around = (buf) =>
    buf
      .subarray(Math.max(0, offset - 60), offset + 60)
      .toString("utf8")
      .replace(/\s+/g, " ");
  return { offset, line, context: [around(a), around(b)] };
}
