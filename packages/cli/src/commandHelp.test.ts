import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { commandHelp } from "./commandHelp.js";
import { READ_LIMIT_OPTIONS } from "./readLimits.js";
import { USAGE } from "./run.js";

const here = path.dirname(fileURLToPath(import.meta.url));

/** The command each parsing function in run.ts reads flags for. */
const COMMAND_OF_FUNCTION: Record<string, string> = {
  runInit: "init",
  runExtract: "extract",
  runInspect: "inspect",
  runFlow: "inspect",
  runCheck: "check",
  runAsk: "ask",
  runCorroborate: "corroborate",
  runContract: "contract",
  runInferStub: "infer",
  runInferIntent: "infer",
  runInferPrd: "infer",
  runIntentCheck: "intent",
  runIntentKeep: "intent",
  runIntentOutcomes: "intent",
};

/** A flag that is parsed only to refuse it with a message, so help does not list it. */
const REFUSED_FLAG = "fail-on-empty";

const OPTION_NAME = /(?:"([a-z][a-z-]*)"|\b([a-z]\w*)): \{\s*type:/g;

/** Every flag a command's `parseArgs` calls take, read from the source that parses them. */
function parsedFlags(): Map<string, Set<string>> {
  const source = fs.readFileSync(path.join(here, "run.ts"), "utf8");
  const flags = new Map<string, Set<string>>();
  const add = (command: string, names: Iterable<string>) => {
    const set = flags.get(command) ?? new Set<string>();
    for (const name of names) {
      set.add(name);
    }
    flags.set(command, set);
  };

  for (const [name, command] of Object.entries(COMMAND_OF_FUNCTION)) {
    const start = source.search(new RegExp(`function ${name}\\(`));
    expect(start, name).toBeGreaterThan(-1);
    const rest = source.slice(start + 1);
    const end = rest.search(/\n(?:export )?(?:async )?function /);
    const body = rest.slice(0, end === -1 ? undefined : end);
    add(
      command,
      [...body.matchAll(OPTION_NAME)].map((m) => (m[1] ?? m[2]) as string),
    );
  }

  const map = fs.readFileSync(path.join(here, "map/mapCommand.ts"), "utf8");
  add(
    "map",
    [...map.matchAll(OPTION_NAME)].map((m) => (m[1] ?? m[2]) as string),
  );
  const feedback = fs.readFileSync(
    path.join(here, "feedback/feedbackCommand.ts"),
    "utf8",
  );
  add(
    "feedback",
    [...feedback.matchAll(OPTION_NAME)].map((m) => (m[1] ?? m[2]) as string),
  );
  // A bare check, map and the extract that writes a folder take the read limits.
  for (const command of ["check", "map", "extract"]) {
    add(command, Object.keys(READ_LIMIT_OPTIONS));
  }
  // The cache folder is taken before a command parses its own flags.
  for (const command of ["init", "extract", "inspect", "check", "ask", "map"]) {
    add(command, ["cache-dir"]);
  }
  return flags;
}

describe("suss <command> --help", () => {
  const flags = parsedFlags();

  it.each([...flags.keys()])("names every flag %s parses", (command) => {
    const help = commandHelp(USAGE, command);
    expect(help, command).not.toBeNull();
    const missing = [...(flags.get(command) ?? [])]
      .filter((flag) => flag !== REFUSED_FLAG)
      .filter(
        (flag) => !new RegExp(`--${flag}(?![a-z-])`).test(help as string),
      );
    expect(
      missing,
      `${command} parses these and its help leaves them out`,
    ).toEqual([]);
  });

  it("leaves out the other commands", () => {
    const help = commandHelp(USAGE, "inspect") as string;
    expect(help).toContain("suss inspect --diff");
    expect(help).toContain("Options (inspect --flow):");
    expect(help).not.toContain("suss check");
    expect(help).not.toContain("Options (extract):");
  });

  it("has nothing for a word that is not a command", () => {
    expect(commandHelp(USAGE, "nope")).toBeNull();
    expect(commandHelp(USAGE, "--help")).toBeNull();
  });
});
