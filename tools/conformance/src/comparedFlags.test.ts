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

const ruby: Program = {
  files: (cases) => ({
    "app/controllers/flags_controller.rb": `${topsOf(cases)}\nclass FlagsController < ApplicationController\n${cases
      .map(({ name, body }) => `  def ${name}\n${indented(body)}\n  end`)
      .join("\n")}\nend\n`,
    "config/routes.rb": `Rails.application.routes.draw do\n${cases
      .map(({ name }) => `  get "/${name}", to: "flags#${name}"`)
      .join("\n")}\nend\n`,
  }),
  works: {
    constant_goes_on: {
      top: 'KEPT = ENV["X"] == "true"',
      body: "KEPT ? 1 : 2",
    },
    top_goes_on: {
      top: 'on = ENV["X"] == "true"\nputs "on" if on',
      body: "1",
    },
    field_goes_on: {
      top: 'class KEPT\n  def initialize\n    @on = ENV["X"] == "true"\n  end\n\n  def run\n    @on ? 1 : 2\n  end\nend',
      body: "KEPT.new.run",
    },
    equal: 'ENV["X"] == "true"',
    differs: 'puts "off" if ENV["X"] != "true"',
    listed: '["a", "b"].include?(ENV["X"])',
    listed_words: '%w[a b].include?(ENV["X"])',
    switched: 'case ENV["X"]\nwhen "a" then 1\nelse 2\nend',
    lowered: 'ENV["X"]&.downcase == "true"',
    as_text: 'ENV["X"].to_s.downcase == "true"',
    named: 'mode = ENV["X"]\nmode == "a" ? 1 : 2',
    only_wrong_value_raises: 'raise "no longer there" if ENV["X"] == "old"\n1',
    only_wrong_value_exits: 'exit 1 if ENV["X"] == "old"\n1',
    ends_without_error: 'exit unless ENV["X"] == "true"\nputs "on"',
    exits_either_way: 'puts "on" if ENV["X"] == "true"\nabort "done"',
    set_first: 'ENV["X"] ||= "true"\nraise "no" if ENV["X"] == "true"\n1',
    exits_over_something_else:
      'if ENV["X"] != "true"\n  exit 1 if File.exist?("lock")\nend\n1',
  },
  needed: {
    constant_raises: {
      top: 'KEPT = ENV["X"] == "true"\nraise "no" unless KEPT',
      body: "1",
    },
    constant_raises_in_method: {
      top: 'KEPT = ENV["X"] == "true"',
      body: 'raise "no" unless KEPT\n1',
    },
    top_raises: {
      top: 'fine = ENV["X"] == "true"\nraise "no" unless fine',
      body: "1",
    },
    field_raises: {
      top: 'class KEPT\n  def initialize\n    @on = ENV["X"] == "true"\n  end\n\n  def run\n    raise "no" unless @on\n  end\nend',
      body: "KEPT.new.run",
    },
    kept_twice_raises: {
      top: 'KEPT = ENV["X"] == "true"\nKEPT_OFF = !KEPT',
      body: 'raise "no" if KEPT_OFF\n1',
    },
    kept_exits: 'fine = ENV["X"] == "a"\nexit 1 unless fine',
    exits: 'unless ENV["X"] == "prod"\n  warn "no"\n  exit 1\nend',
    exits_after: 'return 1 if ENV["X"] == "a"\nabort "no"',
    thrown: 'raise "no" if ENV["X"] != "prod"',
    raises: 'ENV.fetch("X") == "true"',
    lowered_first: 'ENV["X"].downcase == "true"',
    lowered_twice: 'ENV["X"]&.strip.downcase == "true"',
    switched_raises: 'case ENV["X"]\nwhen "a" then 1\nelse raise "no"\nend',
    listed_raises: 'raise "no" unless ["a", "b"].include?(ENV["X"])',
    as_text_raises: 'raise "no" if ENV["X"].to_s.empty?',
    kept_raises: 'fine = ENV["X"] == "a"\nraise "no" unless fine',
    also_used: 'return "" if ENV["X"] == "a"\nENV["X"].strip',
  },
};

const go: Program = {
  files: (cases) => ({
    "go.mod": "module example.com/flags\n\ngo 1.22\n",
    "main.go": `package main

import (
	"fmt"
	"net/http"
	"os"
	"strings"
)

${topsOf(cases)}

${cases
  .map(
    ({ name, body }) =>
      `func ${name}(w http.ResponseWriter, r *http.Request) {\n${body}\n}`,
  )
  .join("\n\n")}

func main() {
	_ = strings.ToLower("")
${cases.map(({ name }) => `	http.HandleFunc("/${name}", ${name})`).join("\n")}
	http.ListenAndServe(":8080", nil)
}
`,
  }),
  works: {
    topGoesOn: {
      top: 'var KEPT bool\n\nfunc init() {\n\tKEPT = os.Getenv("X") == "true"\n}',
      body: 'if KEPT {\n\tfmt.Fprint(w, "on")\n}',
    },
    setFirst:
      'if os.Getenv("X") == "" {\n\tos.Setenv("X", "true")\n}\nif os.Getenv("X") == "true" {\n\tpanic("no")\n}',
    equal: 'fmt.Fprint(w, os.Getenv("X") == "true")',
    differs: 'if os.Getenv("X") != "true" {\n\tfmt.Fprint(w, "off")\n}',
    switched:
      'switch os.Getenv("X") {\ncase "a":\n\tfmt.Fprint(w, 1)\ndefault:\n\tfmt.Fprint(w, 2)\n}',
    lowered: 'fmt.Fprint(w, strings.ToLower(os.Getenv("X")) == "true")',
    trimmed:
      'if strings.TrimSpace(os.Getenv("X")) == "true" {\n\tfmt.Fprint(w, "on")\n}',
    folded: 'fmt.Fprint(w, strings.EqualFold(os.Getenv("X"), "true"))',
    named: 'mode := os.Getenv("X")\nif mode == "a" {\n\tfmt.Fprint(w, 1)\n}',
    onlyAskedWhetherSet:
      '_, found := os.LookupEnv("X")\nif found {\n\tfmt.Fprint(w, 1)\n}',
    usedBehindAFlag:
      'name := os.Getenv("X")\nisSet := false\nif name != "" {\n\tisSet = true\n}\nif isSet {\n\tfmt.Fprint(w, name)\n}',
  },
  needed: {
    topPanics: {
      top: 'var KEPT bool\n\nfunc init() {\n\tKEPT = os.Getenv("X") == "true"\n}',
      body: 'if !KEPT {\n\tpanic("no")\n}',
    },
    topExits: {
      top: 'var KEPT bool\n\nfunc init() {\n\tKEPT = os.Getenv("X") == "true"\n}',
      body: "if !KEPT {\n\tos.Exit(1)\n}",
    },
    topPanicsInInit: {
      top: 'var KEPT bool\n\nfunc init() {\n\tKEPT = os.Getenv("X") == "true"\n\tif !KEPT {\n\t\tpanic("no")\n\t}\n}',
      body: "fmt.Fprint(w, 1)",
    },
    exits: 'if os.Getenv("X") != "prod" {\n\tos.Exit(1)\n}',
    keptPanics:
      'mode := os.Getenv("X")\non := mode == "a"\nif !on {\n\tpanic("no")\n}',
    alsoUsed:
      'mode := os.Getenv("X")\nif mode == "a" {\n\tfmt.Fprint(w, 1)\n}\nfmt.Fprint(w, mode)',
    usedAfterASecondRead:
      'if os.Getenv("X") == "a" {\n\tfmt.Fprint(w, 1)\n}\nfmt.Fprint(w, os.Getenv("X"))',
    thrown: 'if os.Getenv("X") != "prod" {\n\tpanic("no")\n}',
    lowered_panics:
      'if strings.ToLower(os.Getenv("X")) != "prod" {\n\tpanic("no")\n}',
    folded_panics:
      'if !strings.EqualFold(os.Getenv("X"), "prod") {\n\tpanic("no")\n}',
    switched_panics:
      'switch os.Getenv("X") {\ncase "a":\n\tfmt.Fprint(w, 1)\ndefault:\n\tpanic("no")\n}',
  },
};

const PROGRAMS: Partial<Record<Language, Program>> = {
  typescript,
  python,
  ruby,
  go,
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
