/**
 * A variable that the program compares with a fixed value isn't needed
 * when the program works without it:
 *
 *   if (process.env.VERBOSE === "true") { trace(); }
 *
 * Each program has one function for each case. `X` is the variable. In
 * `works` the program runs on without it, and in `needed` it fails. A
 * program that sets the variable itself before the test is in `works`
 * too, whatever the test leads to, because it never finds it missing.
 * Rust has no programs here, because suss doesn't read its variables.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { LANGUAGES } from "./languages.js";
import { extractCopy, removeRunDirectory, runDirectory } from "./suss.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { Language } from "./languages.js";

/** The body of a function, or that and what the file has above its functions. */
type Case = string | { readonly top: string; readonly body: string };

type Cases = Readonly<Record<string, Case>>;

interface Written {
  readonly name: string;
  readonly top: string;
  readonly body: string;
}

interface Program {
  readonly works: Cases;
  readonly needed: Cases;
  /** The files of a program with one function for each case. */
  files(cases: readonly Written[]): Readonly<Record<string, string>>;
}

const topsOf = (cases: readonly Written[]): string =>
  cases.map(({ top }) => top).join("\n");

const indented = (body: string): string =>
  body
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n");

const typescript: Program = {
  files: (cases) => ({
    "src/app.ts": `${topsOf(cases)}

function optional(name: string) {
  return process.env[name];
}

function required(name: string) {
  const value = process.env[name];
  if (!value) { throw new Error(name); }
  return value;
}

${cases
  .map(({ name, body }) => `export function ${name}() {\n${body}\n}\n`)
  .join("\n")}`,
  }),
  works: {
    topGoesOn: {
      top: 'const KEPT = process.env.X === "true";',
      body: "return KEPT ? 1 : 2;",
    },
    topOnlyWrongValueThrows: {
      top: 'const KEPT = process.env.X === "old";\nif (KEPT) { throw new Error("no longer there"); }',
      body: "return 1;",
    },
    equal: 'return process.env.X === "true";',
    looselyEqual: 'if (process.env.X == "true") { console.log("on"); }',
    differs: 'if (process.env.X !== "true") { console.log("off"); }',
    listed: 'return ["a", "b"].includes(process.env.X as string);',
    inSet: 'return new Set(["a", "b"]).has(process.env.X as string);',
    switched:
      'switch (process.env.X) { case "a": return 1; default: return 2; }',
    lowered: 'return process.env.X?.toLowerCase() === "true";',
    named: 'const mode = process.env.X;\nreturn mode === "a" ? 1 : 2;',
    onlyWrongValueThrows:
      'if (process.env.X === "old") { throw new Error("no longer there"); }\nreturn 1;',
    onlyWrongValueExits:
      'if (process.env.X === "old") { process.exit(1); }\nreturn 1;',
    endsWithoutError:
      'if (process.env.X !== "true") { process.exit(0); }\nconsole.log("on");',
    throughHelper: 'return optional("X") === "true";',
    exitsEitherWay:
      'if (process.env.X === "true") { console.log("on"); }\nprocess.exit(1);',
    setFirst:
      'process.env.X ||= "true";\nif (process.env.X === "true") { throw new Error("no"); }\nreturn 1;',
    exitsOverSomethingElse:
      'if (process.env.X !== "true") {\n  if (Date.now() < 5) { process.exit(1); }\n}\nreturn 1;',
  },
  needed: {
    topThrows: {
      top: 'const KEPT = process.env.X === "true";\nif (!KEPT) { throw new Error("no"); }',
      body: "return 1;",
    },
    topExits: {
      top: 'const KEPT = process.env.X === "true";\nif (!KEPT) { process.exit(1); }',
      body: "return 1;",
    },
    topThrowsInFunction: {
      top: 'const KEPT = process.env.X === "true";',
      body: 'if (!KEPT) { throw new Error("no"); }\nreturn 1;',
    },
    exportedThrowsInFunction: {
      top: 'export const KEPT = process.env.X === "true";',
      body: 'if (!KEPT) { throw new Error("no"); }\nreturn 1;',
    },
    assignedThrows:
      'let fine = false;\nfine = process.env.X === "a";\nif (!fine) { throw new Error("no"); }',
    keptTwiceThrows: {
      top: 'const KEPT = process.env.X === "true";\nconst KEPTOff = !KEPT;',
      body: 'if (KEPTOff) { throw new Error("no"); }\nreturn 1;',
    },
    keptExits:
      'const fine = process.env.X === "a";\nif (!fine) { process.exit(1); }',
    exits: 'if (process.env.X !== "prod") { process.exit(1); }',
    exitsAfter: 'if (process.env.X === "a") { return 1; }\nprocess.exit(1);',
    helperThrows: 'return required("X") === "true";',
    thrown: 'if (process.env.X !== "prod") { throw new Error("no"); }',
    thrownAfter:
      'if (process.env.X === "a") { return 1; }\nthrow new Error("no");',
    loweredFirst: 'return process.env.X!.toLowerCase() === "true";',
    switchedThrows:
      'switch (process.env.X) { case "a": return 1; default: throw new Error("no"); }',
    listedThrows:
      'if (!["a", "b"].includes(process.env.X as string)) { throw new Error("no"); }',
    loweredThrows:
      'if (process.env.X?.toLowerCase() !== "a") { throw new Error("no"); }',
    keptThrows:
      'const fine = process.env.X === "a";\nif (!fine) { throw new Error("no"); }',
    alsoUsed:
      'if (process.env.X === "a") { return ""; }\nreturn process.env.X!.trim();',
    comparedWithUnknown:
      "return (given: string | undefined) => process.env.X === given;",
  },
};

const python: Program = {
  files: (cases) => ({
    "app.py": [
      "import os\nimport sys",
      "from fastapi import FastAPI",
      "app = FastAPI()",
      topsOf(cases),
      ...cases.map(
        ({ name, body }) =>
          `@app.get("/${name}")\ndef ${name}():\n${indented(body)}`,
      ),
    ].join("\n\n"),
  }),
  works: {
    top_goes_on: {
      top: 'KEPT = os.environ.get("X") == "true"',
      body: "return 1 if KEPT else 2",
    },
    top_only_wrong_value_raises: {
      top: 'KEPT = os.environ.get("X") == "old"\nif KEPT:\n    raise ValueError("no longer there")',
      body: "return 1",
    },
    equal: 'return os.environ.get("X") == "true"',
    differs: 'if os.getenv("X") != "true":\n    print("off")',
    listed: 'return os.environ.get("X") in ("a", "b")',
    not_listed: 'if os.environ.get("X") not in ["a", "b"]:\n    print("off")',
    switched:
      'match os.environ.get("X"):\n    case "a":\n        return 1\n    case _:\n        return 2',
    named: 'mode = os.environ.get("X")\nreturn 1 if mode == "a" else 2',
    only_wrong_value_raises:
      'if os.environ.get("X") == "old":\n    raise ValueError("no longer there")\nreturn 1',
    only_wrong_value_exits:
      'if os.environ.get("X") == "old":\n    sys.exit(1)\nreturn 1',
    ends_without_error:
      'if os.environ.get("X") != "true":\n    sys.exit(0)\nprint("on")',
    exits_either_way:
      'if os.environ.get("X") == "true":\n    print("on")\nsys.exit(1)',
    set_first:
      'os.environ.setdefault("X", "true")\nif os.environ.get("X") == "true":\n    raise ValueError("no")\nreturn 1',
    exits_over_something_else:
      'if os.environ.get("X") != "true":\n    if os.path.exists("lock"):\n        sys.exit(1)\nreturn 1',
  },
  needed: {
    top_raises: {
      top: 'KEPT = os.environ.get("X") == "true"\nif not KEPT:\n    raise ValueError("no")',
      body: "return 1",
    },
    top_exits: {
      top: 'KEPT = os.environ.get("X") == "true"\nif not KEPT:\n    sys.exit(1)',
      body: "return 1",
    },
    top_raises_in_function: {
      top: 'KEPT = os.environ.get("X") == "true"',
      body: 'if not KEPT:\n    raise ValueError("no")\nreturn 1',
    },
    kept_twice_raises: {
      top: 'KEPT = os.environ.get("X") == "true"\nKEPT_off = not KEPT',
      body: 'if KEPT_off:\n    raise ValueError("no")\nreturn 1',
    },
    kept_exits:
      'fine = os.environ.get("X") == "a"\nif not fine:\n    sys.exit(1)',
    exits: 'if os.environ.get("X") != "prod":\n    sys.exit("no")',
    exits_after: 'if os.environ.get("X") == "a":\n    return 1\nsys.exit(1)',
    thrown: 'if os.environ.get("X") != "prod":\n    raise ValueError("no")',
    asserted: 'assert os.environ.get("X") == "prod"',
    raises: 'return os.environ["X"] == "true"',
    lowered_first: 'return os.environ.get("X").lower() == "true"',
    switched_raises:
      'match os.environ.get("X"):\n    case "a":\n        return 1\n    case _:\n        raise ValueError("no")',
    listed_raises:
      'if os.environ.get("X") not in ("a", "b"):\n    raise ValueError("no")',
    kept_raises:
      'fine = os.environ.get("X") == "a"\nif not fine:\n    raise ValueError("no")',
    in_text: 'return os.environ.get("X") in "abc"',
    also_used:
      'if os.environ.get("X") == "a":\n    return ""\nreturn os.environ.get("X").strip()',
  },
};

const PROGRAMS: Partial<Record<Language, Program>> = {
  typescript,
  python,
};

/** Each variable has the name of its case, and so does a name in `top`, so that one run covers all of them. */
function casesOf({ works, needed }: Program): Written[] {
  return Object.entries({ ...works, ...needed }).map(([name, one]) => {
    const named = (text: string): string =>
      text
        .replaceAll("KEPT", `Kept_${name}`)
        .replaceAll(/\bX\b/g, name.toUpperCase());
    return typeof one === "string"
      ? { name, top: "", body: named(one) }
      : { name, top: named(one.top), body: named(one.body) };
  });
}

/** Whether every read of a variable has a way on without it, by name. */
function copesByName(
  summaries: readonly BehavioralSummary[],
): Map<string, boolean> {
  const copes = new Map<string, boolean>();
  for (const { transitions } of summaries) {
    for (const effect of transitions.flatMap(({ effects }) => effects)) {
      if (
        effect.type === "interaction" &&
        effect.interaction.class === "config-read"
      ) {
        const { name, defaulted } = effect.interaction;
        if (name !== null) {
          copes.set(name, defaulted && (copes.get(name) ?? true));
        }
      }
    }
  }
  return copes;
}

const RUNS_DIR = path.join(os.tmpdir(), "suss-conformance");
const runs: string[] = [];
afterAll(() => runs.forEach(removeRunDirectory));

describe.each(Object.entries(PROGRAMS) as [Language, Program][])(
  "a variable compared with a fixed value in %s",
  (language, program) => {
    const run = runDirectory(RUNS_DIR, `compared-flags-${language}`);
    runs.push(run);
    const copy = path.join(run, "program");
    for (const [file, text] of Object.entries(
      program.files(casesOf(program)),
    )) {
      const at = path.join(copy, file);
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.writeFileSync(at, text);
    }
    const copes = copesByName(extractCopy(copy, LANGUAGES[language], run));

    it.each(Object.keys(program.works))("isn't needed: %s", (name) => {
      expect(copes.get(name.toUpperCase())).toBe(true);
    });

    it.each(Object.keys(program.needed))("is needed: %s", (name) => {
      expect(copes.get(name.toUpperCase())).toBe(false);
    });
  },
);
