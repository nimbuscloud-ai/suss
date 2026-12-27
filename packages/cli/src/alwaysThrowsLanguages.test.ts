/**
 * Routes that call a helper which always throws, in TypeScript, Python and
 * Ruby.
 *
 *   if (req.query.refused) {
 *     fail();
 *   }
 *   res.json({ id: 1 });
 *
 * A path that gets to the call ends there, so the 200 needs `refused` to be
 * false. Each route below has another statement in the `if`. In the second
 * list the call may come back, or may not run, and the route can send the
 * 200 either way.
 */

import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { RUN_IN_LANGUAGE } from "./__fixtures__/languageRuns.js";
import { packagesSettled } from "./__fixtures__/packagesSettled.js";
import { inTemporaryDirectory } from "./__fixtures__/writtenSample.js";

import type { BehavioralSummary, Predicate } from "@suss/behavioral-ir";
import type { CacheDiagnostic } from "@suss/extractor";
import type { CachedLanguage } from "./__fixtures__/languageRuns.js";

type Files = Readonly<Record<string, string>>;

interface Written {
  readonly specs: readonly string[];
  /** What every project in the language has, and the first of its helpers. */
  readonly files: Files;
  /** One route for each of these statements, at `/0`, `/1` and so on. */
  readonly routes: (statements: readonly string[]) => Files;
}

const indented = (text: string, by: number): string =>
  text.replaceAll(/^(?=.)/gm, " ".repeat(by));

const LANGUAGES: Record<CachedLanguage, Written> = {
  typescript: {
    specs: ["express"],
    files: {
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "ES2022",
          moduleResolution: "bundler",
          strict: true,
          types: [],
        },
        include: ["**/*"],
      }),
      // A file that nothing imports never runs, so it can't replace anything.
      "main.ts": 'import "./other";\nimport "./routes";\n',
      "other.ts": "export {};\n",
    },
    routes: (statements) => ({
      "routes.ts": `
import express from "express";
import * as all from "./errors";
import { Base, errors, fail, Guard, Late, log, rows, table } from "./errors";
import { failDeep, failEither, failLater, failRecursive } from "./errors";
import { failSometimes, outer, replaced, ringOne } from "./errors";
import { fail as deny } from "./errors";

const app = express();
${statements
  .map(
    (statement, at) => `
app.get("/${at}", async (req, res) => {
  const other = req.query.other;
  if (req.query.refused) {
${indented(statement, 4)}
  }
  res.json({ id: 1 });
});`,
  )
  .join("\n")}
`,
    }),
  },
  python: {
    specs: ["fastapi"],
    files: {},
    routes: (statements) => ({
      "routes.py": `
import errors
from contextlib import suppress
from errors import fail, fail_deep, fail_either, fail_generator, fail_later
from errors import fail_recursive, fail_sometimes, outer, rewritten, ring_one
from errors import Guard, Late, Loud, Quiet, TABLE, logs, swallows
from errors import fail as deny
from fastapi import FastAPI, HTTPException

app = FastAPI()
${statements
  .map(
    (statement, at) => `
@app.get("/${at}")
async def route_${at}(refused: bool = False, other: str = ""):
    if refused:
${indented(statement, 8)}
    return {"id": 1}
`,
  )
  .join("\n")}
`,
    }),
  },
  ruby: {
    specs: ["rails"],
    files: {},
    routes: (statements) => ({
      "config/routes.rb": [
        "Rails.application.routes.draw do",
        ...statements.map((_, at) => `  get "/${at}", to: "things#at_${at}"`),
        "end",
      ].join("\n"),
      "app/controllers/things_controller.rb": `
class ThingsController < ApplicationController
${statements
  .map(
    (statement, at) => `
  def at_${at}
    if params[:refused]
${indented(statement, 6)}
    end
    render json: { id: 1 }
  end`,
  )
  .join("\n")}

  def declared_here
    note
  end
end
`,
    }),
  },
};

/** The routes that can send a 200 although `refused` is true, by their place in the list. */
function goingOn(summaries: readonly BehavioralSummary[]): number[] {
  return summaries
    .flatMap(({ identity, transitions }) => {
      const served = identity.boundaryBinding?.semantics;
      return served?.name === "rest" && served.path !== null
        ? [{ at: Number(served.path.slice(1)), transitions }]
        : [];
    })
    .filter(({ transitions }) =>
      transitions.some(
        ({ output, conditions }) =>
          output.type === "response" &&
          output.statusCode?.type === "literal" &&
          output.statusCode.value === 200 &&
          !conditions.some(saysNotRefused),
      ),
    )
    .map(({ at }) => at)
    .sort((a, b) => a - b);
}

function saysNotRefused(condition: Predicate): boolean {
  const isNegative =
    condition.type === "negation" ||
    (condition.type === "truthinessCheck" && condition.negated);
  return isNegative && JSON.stringify(condition).includes("refused");
}

function writeInto(root: string, files: Files): void {
  for (const [file, text] of Object.entries(files)) {
    const full = path.join(root, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text);
  }
}

/** The statements after which a route goes on, of a project with one route for each. */
async function statementsThatGoOn(
  language: CachedLanguage,
  helpers: Files,
  statements: readonly string[],
): Promise<string[]> {
  const { files, routes, specs } = LANGUAGES[language];
  return inTemporaryDirectory(async (root) => {
    writeInto(root, { ...files, ...helpers, ...routes(statements) });
    const summaries = await RUN_IN_LANGUAGE[language]({
      root,
      specs,
      cacheDir: null,
    });
    return goingOn(summaries).map((at) => statements[at] ?? "");
  });
}

// ---------------------------------------------------------------------------
// The helpers and the calls
// ---------------------------------------------------------------------------

interface Calls {
  readonly helpers: Files;
  readonly ends: readonly string[];
  readonly goesOn: readonly string[];
}

const CALLS: Record<CachedLanguage, Calls> = {
  typescript: {
    helpers: {
      "errors.ts": `
export const rows = [1, 2];
export function log(_text: unknown) {}
export function fail(): never { throw new Error("no"); }
export function failDeep(): never { log("x"); return fail(); }
export function failEither(which: unknown): never {
  if (which) { throw new Error("a"); }
  throw new Error("b");
}
export function failRecursive(n: number): never {
  if (n > 0) { return failRecursive(n - 1); }
  throw new Error("no");
}
export function failSometimes(which: unknown) {
  if (which) { throw new Error("a"); }
  return 1;
}
export async function failLater(): Promise<never> { throw new Error("no"); }

export function ringOne(n: number): number { return ringTwo(n); }
function ringTwo(n: number): number {
  if (n) { return ringOne(n - 1); }
  throw new Error("no");
}
export function outer(n: number): number {
  try { ringOne(n); } catch { return 1; }
  throw new Error("no");
}

export class Guard { refuse(): number { throw new Error("no"); } }
export class Base { handle(): number { throw new Error("no"); } }
export class Good extends Base { handle() { return 1; } }
export class Late { handle(): number { throw new Error("no"); } }

export let replaced = (): number => { throw new Error("no"); };
export function replace() { replaced = () => 1; }
export const errors = {
  refuse(): number { throw new Error("no"); },
  kept(): number { throw new Error("no"); },
};
export const table = { a: fail, b: log };
`,
      "other.ts": `
import { errors, Late } from "./errors";
errors.refuse = () => 1;
export class Later extends Late { handle() { return 1; } }
`,
    },
    ends: [
      "fail();",
      "return fail();",
      'log("x");\nfail();',
      "failDeep();",
      "failEither(other);",
      "failRecursive(3);",
      "ringOne(3);",
      "await failLater();",
      "deny();",
      "all.fail();",
      "new Guard().refuse();",
      "errors.kept();",
      "if (other) { fail(); } else { failDeep(); }",
      'try { fail(); } finally { log("x"); }',
      "try { fail(); } catch { failDeep(); }",
    ],
    goesOn: [
      "failSometimes(other);",
      "failLater();",
      'await failLater().catch(() => log("x"));',
      'try { fail(); } catch { log("x"); }',
      "fail?.();",
      "new Guard()?.refuse();",
      "other || fail();",
      "log(other ?? fail());",
      "log(other ? 1 : fail());",
      "(other ? fail : log)(1);",
      'table[other as "a"](1);',
      "rows.forEach(() => fail());",
      "for (const _row of rows) { fail(); }",
      "const later = () => fail();\nlog(later);",
      "outer(3);",
      "(rows as unknown as Base).handle();",
      "(rows as unknown as Late).handle();",
      "errors.refuse();",
      'errors[other as "kept"]();',
      "replaced();",
    ],
  },
  python: {
    helpers: {
      "errors.py": `
import contextlib

from fastapi import HTTPException


def fail():
    raise HTTPException(status_code=404)


def fail_deep():
    print("x")
    return fail()


def fail_either(which):
    if which:
        raise HTTPException(status_code=404)
    raise HTTPException(status_code=409)


def fail_recursive(n):
    if n > 0:
        return fail_recursive(n - 1)
    raise HTTPException(status_code=404)


def fail_sometimes(which):
    if which:
        raise HTTPException(status_code=404)
    return 1


async def fail_later():
    raise HTTPException(status_code=404)


def fail_generator():
    raise HTTPException(status_code=404)
    yield 1


def ring_one(n):
    return ring_two(n)


def ring_two(n):
    if n:
        return ring_one(n)
    raise HTTPException(status_code=404)


def outer(n):
    try:
        ring_one(n)
    except HTTPException:
        return 1
    raise HTTPException(status_code=409)


@contextlib.contextmanager
def swallows():
    try:
        yield
    except HTTPException:
        pass


@contextlib.contextmanager
def logs():
    try:
        yield
    except HTTPException:
        print("x")
        raise


class Quiet:
    def __enter__(self):
        return self

    def __exit__(self, kind, error, trace):
        return True


class Loud:
    def __enter__(self):
        return self

    def __exit__(self, kind, error, trace):
        print("done")
        return False


def fail_quietly():
    with Quiet():
        raise HTTPException(status_code=404)


def fail_loudly():
    with Loud():
        raise HTTPException(status_code=404)


class Guard:
    def refuse(self):
        raise HTTPException(status_code=404)

    def replaced(self):
        raise HTTPException(status_code=404)


class Late:
    def handle(self):
        raise HTTPException(status_code=404)

    def run(self):
        raise NotImplementedError


def rewritten():
    raise HTTPException(status_code=404)


rewritten = print
TABLE = {"a": fail, "b": print}
`,
      "other.py": `
from errors import Guard, Late

Guard.replaced = lambda self: 1


class Later(Late):
    def handle(self):
        return 1
`,
    },
    ends: [
      "fail()",
      "return fail()",
      'print("x")\nfail()',
      "fail_deep()",
      "fail_either(other)",
      "fail_recursive(3)",
      "ring_one(3)",
      "await fail_later()",
      "deny()",
      "errors.fail()",
      "Guard().refuse()",
      "if other:\n    fail()\nelse:\n    fail_deep()",
      'try:\n    fail()\nfinally:\n    print("x")',
      "try:\n    fail()\nexcept HTTPException:\n    fail_deep()",
      "with logs():\n    fail()",
      "with Loud():\n    fail()",
      "errors.fail_loudly()",
    ],
    goesOn: [
      "fail_sometimes(other)",
      "fail_later()",
      "fail_generator()",
      'try:\n    fail()\nexcept HTTPException:\n    print("x")',
      "with suppress(HTTPException):\n    fail()",
      "with swallows():\n    fail()",
      "with Quiet():\n    fail()",
      "with Loud(), Quiet():\n    fail()",
      "errors.fail_quietly()",
      "other or fail()",
      "print(1 if other else fail())",
      "(fail if other else print)()",
      "TABLE[other]()",
      "for row in other:\n    fail()",
      "print([fail() for row in other])",
      "later = lambda: fail()\nprint(later)",
      "outer(3)",
      "Late().handle()",
      "Late().run()",
      "Guard().replaced()",
      "rewritten()",
    ],
  },
  ruby: {
    helpers: {
      "app/controllers/application_controller.rb": `
class NotThere < StandardError; end

class ApplicationController < ActionController::API
  rescue_from NotThere do
    render json: {}, status: 404
  end

  def note(text = nil)
  end

  def fail_now
    raise NotThere
  end

  def fail_deep
    note("x")
    fail_now
  end

  def fail_either(which)
    raise NotThere, "a" if which
    raise NotThere, "b"
  end

  def fail_recursive(n)
    return fail_recursive(n - 1) if n > 0
    raise NotThere
  end

  def fail_sometimes(which)
    raise NotThere if which
    1
  end

  def declared_here
    raise NotThere
  end

  def quiet
    yield
  rescue NotThere
    nil
  end

  def ring_one(n)
    ring_two(n)
  end

  def ring_two(n)
    return ring_one(n) if n
    raise NotThere
  end

  def outer(n)
    begin
      ring_one(n)
    rescue NotThere
      return 1
    end
    raise NotThere
  end

  def given(which)
    which ? Guard.new : nil
  end
end
`,
      "lib/guard.rb": `
class Guard
  def refuse
    raise NotThere
  end

  def left
    raise NotImplementedError
  end
end

class Twice
  def handle
    raise NotThere
  end

  def handle
    1
  end
end

class Opened
  def handle
    raise NotThere
  end
end

module Errors
  def self.refuse!(reason)
    raise NotThere, reason
  end
end
`,
      "lib/later.rb": `
class Opened
  def handle
    1
  end
end
`,
    },
    ends: [
      "fail_now",
      "return fail_now",
      "fail_now and return",
      'note("x")\nfail_now',
      "fail_deep",
      "fail_either(params[:other])",
      "fail_recursive(3)",
      "ring_one(3)",
      'Errors.refuse!("no")',
      "Guard.new.refuse",
      "if params[:other]\n  fail_now\nelse\n  fail_deep\nend",
      "begin\n  fail_now\nensure\n  note\nend",
      "begin\n  fail_now\nrescue NotThere\n  fail_deep\nend",
    ],
    goesOn: [
      "fail_sometimes(params[:other])",
      "begin\n  fail_now\nrescue NotThere\n  note\nend",
      "begin\n  fail_now\nrescue NotThere\n  retry if params[:other]\n  note\nend",
      "fail_now rescue nil",
      "params[:other] || fail_now",
      "note(params[:other] ? 1 : fail_now)",
      "quiet { fail_now }",
      "suppress(NotThere) { fail_now }",
      "params[:other].each { fail_now }",
      "while params[:other]\n  fail_now\nend",
      "note(proc { fail_now })",
      "given(params[:other])&.refuse",
      "send(params[:other] ? :fail_now : :note)",
      "outer(3)",
      "declared_here",
      "Guard.new.left",
      "Twice.new.handle",
      "Opened.new.handle",
    ],
  },
};

describe.each(Object.keys(CALLS) as CachedLanguage[])("%s", (language) => {
  const { helpers, ends, goesOn } = CALLS[language];

  it("ends a path at the calls that never come back, and only there", async () => {
    const found = await statementsThatGoOn(language, helpers, [
      ...ends,
      ...goesOn,
    ]);

    expect(found).toEqual(goesOn);
  });
});

// ---------------------------------------------------------------------------
// Edits in another file, with a cache
// ---------------------------------------------------------------------------

interface Edit {
  readonly what: string;
  readonly statement: string;
  /** The files besides the route, with its path ending at the call. */
  readonly ending: Files;
  /** The ones that differ or join where the call may come back. */
  readonly goingOn: Files;
}

const RAISES_IN_RUBY = `
class NotThere < StandardError; end

class ApplicationController < ActionController::API
  rescue_from NotThere do
    render json: {}, status: 404
  end
end
`;

const EDITS: Record<CachedLanguage, readonly Edit[]> = {
  typescript: [
    {
      what: "the helper",
      statement: "fail();",
      ending: {
        "errors.ts": 'export function fail() { throw new Error("no"); }',
      },
      goingOn: { "errors.ts": "export function fail() { return 1; }" },
    },
    {
      what: "what the helper calls",
      statement: "fail();",
      ending: {
        "errors.ts":
          'import { deep } from "./deep";\nexport function fail() { deep(); }',
        "deep.ts": 'export function deep() { throw new Error("no"); }',
      },
      goingOn: { "deep.ts": "export function deep() { return 1; }" },
    },
    {
      what: "a subclass",
      statement: "new Guard().refuse();",
      ending: {
        "errors.ts":
          'export class Guard { refuse() { throw new Error("no"); } }',
      },
      goingOn: {
        "main.ts": 'import "./late";\nimport "./routes";\n',
        "late.ts":
          'import { Guard } from "./errors";\nexport class Late extends Guard { refuse() { return 1 as never; } }',
      },
    },
    {
      what: "a write into a member",
      statement: "errors.kept();",
      ending: {
        "errors.ts":
          'export const errors = { kept(): number { throw new Error("no"); } };',
      },
      goingOn: {
        "other.ts":
          'import { errors } from "./errors";\nerrors.kept = () => 1;',
      },
    },
  ],
  python: [
    {
      what: "the helper",
      statement: "fail()",
      ending: { "errors.py": "def fail():\n    raise ValueError()\n" },
      goingOn: { "errors.py": "def fail():\n    return 1\n" },
    },
    {
      what: "what the helper calls",
      statement: "fail()",
      ending: {
        "errors.py": "from deep import deep\n\n\ndef fail():\n    deep()\n",
        "deep.py": "def deep():\n    raise ValueError()\n",
      },
      goingOn: { "deep.py": "def deep():\n    return 1\n" },
    },
    {
      what: "a subclass",
      statement: "Guard().refuse()",
      ending: {
        "errors.py":
          "class Guard:\n    def refuse(self):\n        raise ValueError()\n",
      },
      goingOn: {
        "late.py":
          "from errors import Guard\n\n\nclass Late(Guard):\n    def refuse(self):\n        return 1\n",
      },
    },
    {
      what: "a write into a member",
      statement: "Guard().refuse()",
      ending: {
        "errors.py":
          "class Guard:\n    def refuse(self):\n        raise ValueError()\n",
      },
      goingOn: {
        "late.py":
          "from errors import Guard\n\nGuard.refuse = lambda self: 1\n",
      },
    },
  ],
  ruby: [
    {
      what: "the helper",
      statement: "Errors.refuse!",
      ending: {
        "lib/errors.rb":
          "module Errors\n  def self.refuse!\n    raise NotThere\n  end\nend\n",
      },
      goingOn: {
        "lib/errors.rb":
          "module Errors\n  def self.refuse!\n    1\n  end\nend\n",
      },
    },
    {
      what: "what the helper calls",
      statement: "Errors.refuse!",
      ending: {
        "lib/errors.rb":
          "module Errors\n  def self.refuse!\n    Deep.refuse!\n  end\nend\n",
        "lib/deep.rb":
          "module Deep\n  def self.refuse!\n    raise NotThere\n  end\nend\n",
      },
      goingOn: {
        "lib/deep.rb": "module Deep\n  def self.refuse!\n    1\n  end\nend\n",
      },
    },
    {
      what: "a subclass",
      statement: "Guard.new.refuse",
      ending: {
        "lib/guard.rb":
          "class Guard\n  def refuse\n    raise NotThere\n  end\nend\n",
      },
      goingOn: {
        "lib/late.rb": "class Late < Guard\n  def refuse\n    1\n  end\nend\n",
      },
    },
    {
      what: "a class that's opened again",
      statement: "Guard.new.refuse",
      ending: {
        "lib/guard.rb":
          "class Guard\n  def refuse\n    raise NotThere\n  end\nend\n",
      },
      goingOn: {
        "lib/late.rb": "class Guard\n  def refuse\n    1\n  end\nend\n",
      },
    },
  ],
};

const UNRELATED: Record<CachedLanguage, Files> = {
  typescript: { "unrelated.ts": "export const unrelated = 1;\n" },
  python: { "unrelated.py": "UNRELATED = 1\n" },
  ruby: {
    "lib/unrelated.rb": "UNRELATED = 1\n",
    "app/controllers/application_controller.rb": RAISES_IN_RUBY,
  },
};

const edits = (Object.keys(EDITS) as CachedLanguage[]).flatMap((language) =>
  EDITS[language].map((edit) => ({ language, ...edit })),
);

describe("a cached run after an edit in another file", () => {
  it.each(edits)(
    "$language: $what",
    async ({ language, statement, ...edit }) => {
      const { files, routes, specs } = LANGUAGES[language];
      const diagnostics: CacheDiagnostic[] = [];
      await inTemporaryDirectory(async (root) => {
        const run = async (cacheDir: string | null) =>
          goingOn(
            await RUN_IN_LANGUAGE[language]({
              root,
              specs,
              cacheDir,
              onCacheDiagnostic: (one) => diagnostics.push(one),
            }),
          );
        const cached = () => run(path.join(root, ".suss", "cache"));

        writeInto(root, {
          ...files,
          ...UNRELATED[language],
          ...routes([statement]),
          ...edit.ending,
        });
        await packagesSettled();
        expect(await cached()).toEqual([]);

        writeInto(root, edit.goingOn);
        expect(await cached()).toEqual([0]);
        expect(diagnostics.at(-1)?.kind).toBe("partial");

        for (const file of Object.keys(edit.goingOn)) {
          const before = edit.ending[file] ?? files[file];
          if (before === undefined) {
            fs.rmSync(path.join(root, file));
          } else {
            fs.writeFileSync(path.join(root, file), before);
          }
        }
        expect(await cached()).toEqual([]);
        expect(diagnostics.at(-1)?.kind).toBe("partial");
      });
    },
  );
});
