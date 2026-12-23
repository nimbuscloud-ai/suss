/**
 * A stand-in for suss, installed in a test project's node_modules so the
 * hooks pick it up the way they pick up a project's own suss. It reads
 * what to do from `.fake-suss.json` in the project, which a test
 * rewrites between hooks.
 */

import fs from "node:fs";
import path from "node:path";

import type { IntentCheck, SinceReport } from "../scripts/types.js";

export interface FakeScript {
  /** How long each extract takes. */
  extractMs?: number;
  /** Extract writes nothing and says no pack matched. */
  extractFails?: boolean;
  /** Extract writes only a note, as when every read fails. */
  everyReadFails?: boolean;
  /** Extract writes a note of what it missed beside its summaries. */
  missedSomething?: boolean;
  /** What `check --since --json` prints. */
  check?: SinceReport;
  /** What `intent check --json` prints. */
  intent?: IntentCheck;
  /** `intent check` refuses the change list with this sentence. */
  intentRefuses?: string;
  /** How long `intent check` takes. */
  intentMs?: number;
  /** `intent check` crashes, or is missing as in a release without it. */
  intentFails?: "crash" | "missing";
  /** What `inspect --diff` prints, when something moved. */
  diff?: string;
  /** The JSON diff reports a module line and no boundary, as when only the modules a call crosses changed. */
  onlyModulesMoved?: boolean;
  /** `feedback` is missing, as in a release from before it. */
  feedbackMissing?: boolean;
}

/** What the stand-in's `feedback --json` prints, a report per kind as the CLI shapes them. */
export const FAKE_REPORTS = {
  crash: {
    link: "https://github.com/nimbuscloud-ai/suss/issues/new?template=crash.yml",
    search: null,
    offer:
      "This looks like a bug in suss. Report it: https://github.com/nimbuscloud-ai/suss/issues/new?template=crash.yml",
  },
  "support-request": {
    link: "https://github.com/nimbuscloud-ai/suss/discussions/new?category=ideas",
    search:
      "https://github.com/nimbuscloud-ai/suss/discussions/categories/ideas",
    offer: "Search the Ideas category first.",
  },
  slow: {
    link: "https://github.com/nimbuscloud-ai/suss/issues/new?template=slow_run.yml",
    search: null,
    offer:
      "If suss takes too long here, report it: https://github.com/nimbuscloud-ai/suss/issues/new?template=slow_run.yml",
  },
};

const BIN = `import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const script = JSON.parse(fs.readFileSync(path.join(process.cwd(), ".fake-suss.json"), "utf8"));
const empty = { since: "", findings: [], resolved: [], changedBoundaries: [], run: [] };
fs.appendFileSync(path.join(process.cwd(), ".fake-suss-calls.jsonl"), JSON.stringify(args) + "\\n");

const commands = {
  extract: async () => {
    await new Promise((resolve) => setTimeout(resolve, script.extractMs ?? 0));
    if (script.extractFails === true) {
      process.stderr.write("suss didn't find anything in this project that matches a pack. There is nothing to read.\\n");
      return 1;
    }
    const dir = args[args.indexOf("--out-dir") + 1];
    fs.mkdirSync(dir, { recursive: true });
    if (script.missedSomething === true || script.everyReadFails === true) {
      fs.writeFileSync(path.join(dir, "0-extract.incomplete.json"), JSON.stringify({ unread: [] }));
    }
    if (script.everyReadFails === true) {
      process.stderr.write("0 summaries\\n");
      return 1;
    }
    fs.writeFileSync(path.join(dir, "0-extract.json"), "[]");
    return 0;
  },
  check: async () => {
    process.stdout.write(JSON.stringify(script.check ?? empty));
    return 0;
  },
  inspect: async () => {
    const moved = script.diff === undefined || script.onlyModulesMoved === true ? [] : [{ boundary: "POST /orders" }];
    const modules = script.onlyModulesMoved === true ? { modules: { writers: [], crossings: { gained: [{ from: "catalog", to: "billing" }], lost: [] } } } : {};
    process.stdout.write(args.includes("--json") ? JSON.stringify({ version: 1, changed: 0, summaries: [], boundaries: moved, ...modules }) : (script.diff ?? "No behavioral changes.\\n"));
    return 0;
  },
  intent: async () => {
    if (args[1] === "keep") {
      process.stdout.write("Kept 1 intent document.\\n");
      return 0;
    }
    await new Promise((resolve) => setTimeout(resolve, script.intentMs ?? 0));
    if (script.intentFails === "missing") {
      process.stderr.write('There is no "intent check". intent has outcomes.\\n');
      return 1;
    }
    if (script.intentFails === "crash") {
      process.stderr.write("TypeError: Cannot read properties of undefined (reading 'transitions')\\n    at checkIntent (intentCheck.js:1:1)\\n");
      return 1;
    }
    if (script.intentRefuses !== undefined) {
      const file = args[2];
      process.stdout.write(JSON.stringify({ version: 1, error: script.intentRefuses, rejected: { file, problems: [{ path: "changes.0", message: script.intentRefuses }] } }));
      process.stderr.write(script.intentRefuses + "\\n");
      return 1;
    }
    process.stdout.write(JSON.stringify(script.intent));
    return 0;
  },
  feedback: async () => {
    if (script.feedbackMissing === true) {
      process.stderr.write('There is no "feedback" command.\\n');
      return 1;
    }
    process.stdout.write(${JSON.stringify(JSON.stringify(FAKE_REPORTS))});
    return 0;
  },
};

process.exitCode = await commands[args[0]]();
`;

export interface FakePackage {
  pkg: string;
  bin: string;
  version: string;
  /** What the executable does. Without it the package has none, like a checkout nobody built. */
  source?: string;
}

/** Puts a package into the folder's `node_modules`, and returns the path of its executable. */
export function installPackage(dir: string, fake: FakePackage): string {
  const folder = path.join(dir, "node_modules", fake.pkg);
  const file = path.join(folder, "dist", "bin.js");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    path.join(folder, "package.json"),
    JSON.stringify({
      name: fake.pkg,
      version: fake.version,
      type: "module",
      bin: { [fake.bin]: "./dist/bin.js" },
    }),
  );
  if (fake.source !== undefined) {
    fs.writeFileSync(file, fake.source);
  }
  return file;
}

export function installFakeSuss(project: string, script: FakeScript): void {
  installPackage(project, {
    pkg: "@suss/cli",
    bin: "suss",
    version: "99.0.0",
    source: BIN,
  });
  scriptFakeSuss(project, script);
}

/** Every command line the stand-in ran, oldest first. */
export function fakeSussCalls(project: string): string[][] {
  const file = path.join(project, ".fake-suss-calls.jsonl");
  if (!fs.existsSync(file)) {
    return [];
  }
  return fs
    .readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as string[]);
}

export function scriptFakeSuss(project: string, script: FakeScript): void {
  fs.writeFileSync(
    path.join(project, ".fake-suss.json"),
    JSON.stringify(script),
  );
}
