/**
 * finishedRuns.ts: whether a run that can give back the summaries file of
 * the last run writes what it would write without that file.
 *
 * After each change, the command reads the project twice, over a cache of
 * its own each time. Before the second run, the files that earlier runs
 * kept are removed from its cache. A mistake of the cache itself is in
 * both, so they can only differ when a file was given back too late.
 */

import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

import fc from "fast-check";

import { extractToOutput, setCacheDir } from "@suss/cli";

import {
  arbEdit,
  type EditDraw,
  editPicked,
  type Files,
} from "./statementEdits.js";

import type { ExtractOptions } from "@suss/cli";
import type { EditProgram } from "./editPrograms.js";

export type LanguageName = "typescript" | "python" | "ruby";

/** What happens to the project before a run. The numbers wrap around what they pick from. */
export type Step =
  /** A small edit to the program as it was written, in place of the one before. */
  | { readonly kind: "edit"; readonly draw: EditDraw }
  | { readonly kind: "undo the edit" }
  /** A file that no source imports appears, or goes away when it's there. */
  | { readonly kind: "a file beside"; readonly pick: number }
  /** The run gets another list of packs, or another option for one. */
  | { readonly kind: "other packs"; readonly pick: number };

const arbPick = fc.nat({ max: 9_999 });

export const arbStep: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({ kind: fc.constant("edit" as const), draw: arbEdit }),
  },
  { weight: 1, arbitrary: fc.constant({ kind: "undo the edit" as const }) },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant("a file beside" as const),
      pick: arbPick,
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant("other packs" as const),
      pick: arbPick,
    }),
  },
);

/** What one run reads. */
interface State {
  readonly source: Files;
  readonly beside: Files;
  readonly packs: readonly string[];
}

interface Setting {
  readonly packs: readonly (readonly string[])[];
  readonly beside: Files;
}

const EXPRESS = path.dirname(
  createRequire(import.meta.url).resolve("express/package.json"),
);

const TYPESCRIPT_PACKS = [
  "express",
  "fetch",
  "nestjs-rest",
  "react",
  "cloudflare-workers",
];

const SETTINGS: Record<LanguageName, Setting> = {
  typescript: {
    packs: [
      [...TYPESCRIPT_PACKS, "node"],
      [...TYPESCRIPT_PACKS, 'node={"instanceName":"shop"}'],
      ["express", "node"],
    ],
    beside: {
      "public/orders.json": "{}\n",
      "src/alone.ts":
        'export const alone = () => fetch("https://alone.test/a");\n',
    },
  },
  python: {
    packs: [
      ["fastapi", "requests", 'sqlalchemy={"storageSystem":"postgresql"}'],
      ["fastapi", "requests", 'sqlalchemy={"storageSystem":"mysql"}'],
      ["fastapi"],
    ],
    beside: {
      "static/orders.json": "{}\n",
      "alone.py":
        'import requests\n\n\ndef alone():\n    return requests.get("https://alone.test/a")\n',
    },
  },
  ruby: {
    packs: [
      ["rails", "net-http", 'activerecord={"storageSystem":"postgresql"}'],
      ["rails", "net-http", 'activerecord={"storageSystem":"mysql"}'],
      ["rails"],
    ],
    beside: {
      // Rails sends these before it looks at its routes.
      "public/orders": "[]\n",
      "public/items.html": "<p>items</p>\n",
      "app/lib/alone.rb":
        'module Alone\n  def self.call\n    Net::HTTP.get(URI("https://alone.test/a"))\n  end\nend\n',
    },
  },
};

export interface WrongFile {
  readonly program: string;
  /** Every step up to the one after which the output was wrong. */
  readonly steps: readonly Step[];
  readonly found: string;
  readonly expected: string;
}

export interface FinishedRuns {
  readonly runs: number;
  /** The steps after which the output was another one. */
  readonly changed: number;
  /** The runs that gave a file back. */
  readonly givenBack: number;
  readonly wrong: readonly WrongFile[];
}

/** Takes the steps one after the other in each program, with two runs after each, so that the second one finds nothing changed. */
export async function finishedRuns(
  language: LanguageName,
  programs: readonly EditProgram[],
  steps: readonly Step[],
): Promise<FinishedRuns> {
  const total = { runs: 0, changed: 0, givenBack: 0 };
  const wrong: WrongFile[] = [];
  for (const [at, program] of programs.entries()) {
    const its = steps.filter((_, i) => i % programs.length === at);
    const project = new Project(language, program);
    try {
      let before = await project.withoutKept();
      await project.withKept();
      for (const [i, step] of its.entries()) {
        project.take(step);
        const expected = await project.withoutKept();
        const found = [await project.withKept(), await project.withKept()];
        total.runs += found.length;
        total.changed += expected === before ? 0 : 1;
        before = expected;
        const differs = found.find((one) => one !== expected);
        if (differs !== undefined) {
          const upTo = its.slice(0, i + 1);
          wrong.push({
            program: program.name,
            steps: upTo,
            found: differs,
            expected,
          });
        }
      }
      total.givenBack += project.givenBack;
    } finally {
      project.remove();
    }
  }
  return { ...total, wrong };
}

type Next = {
  readonly [K in Step["kind"]]: (
    state: State,
    step: Extract<Step, { kind: K }>,
    program: EditProgram,
    setting: Setting,
  ) => State;
};

const NEXT: Next = {
  edit: (state, { draw }, { language, files }) => ({
    ...state,
    source: editPicked(language, files, draw)?.after ?? files,
  }),
  "undo the edit": (state, _step, { files }) => ({ ...state, source: files }),
  "a file beside": (state, { pick }, _program, { beside }) => {
    const names = Object.keys(beside);
    const name = names[pick % names.length] ?? "";
    const isThere = (state.beside[name] ?? null) !== null;
    return {
      ...state,
      beside: {
        ...state.beside,
        [name]: isThere ? null : (beside[name] ?? null),
      },
    };
  },
  "other packs": (state, { pick }, _program, { packs }) => ({
    ...state,
    packs: packs[pick % packs.length] ?? state.packs,
  }),
};

class Project {
  givenBack = 0;
  private readonly root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-finished-")),
  );
  private readonly shop = path.join(this.root, "shop");
  private readonly setting: Setting;
  private state: State;

  constructor(
    private readonly language: LanguageName,
    private readonly program: EditProgram,
  ) {
    this.setting = SETTINGS[language];
    this.state = {
      source: program.files,
      beside: {},
      packs: this.setting.packs[0] ?? [],
    };
    this.write();
    if (language === "typescript") {
      fs.mkdirSync(path.join(this.shop, "node_modules"));
      fs.symlinkSync(EXPRESS, path.join(this.shop, "node_modules", "express"));
    }
  }

  take(step: Step): void {
    // Each entry of the table takes its own kind of step, which the type
    // of a lookup can't say.
    const next = NEXT[step.kind] as (
      state: State,
      step: Step,
      program: EditProgram,
      setting: Setting,
    ) => State;
    this.state = next(this.state, step, this.program, this.setting);
    this.write();
  }

  /** What the command writes when it may give back the last run's file. */
  async withKept(): Promise<string> {
    const cache = path.join(this.root, "kept");
    const before = keptFiles(cache);
    const text = await this.run(cache);
    // A run that writes the file again leaves another one there.
    const after = keptFiles(cache);
    this.givenBack += after.size > 0 && sameFiles(before, after) ? 1 : 0;
    return text;
  }

  async withoutKept(): Promise<string> {
    const cache = path.join(this.root, "plain");
    for (const file of keptFiles(cache).keys()) {
      fs.rmSync(file);
    }
    return this.run(cache);
  }

  remove(): void {
    fs.rmSync(this.root, { recursive: true, force: true });
  }

  private write(): void {
    const all = { ...this.state.source, ...this.state.beside };
    for (const [name, text] of Object.entries(all)) {
      writeOne(path.join(this.shop, name), text);
    }
  }

  private async run(cache: string): Promise<string> {
    const output = path.join(this.root, "summaries.json");
    fs.rmSync(output, { force: true });
    const before = process.env.SUSS_CACHE_DIR;
    setCacheDir(cache);
    try {
      await extractToOutput(this.options(output));
      return fs.readFileSync(output, "utf8");
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    } finally {
      restore(before);
    }
  }

  private options(output: string): ExtractOptions {
    const tsconfig = path.join(this.shop, "tsconfig.json");
    return {
      dir: this.shop,
      lang: this.language,
      ...(this.language === "typescript" ? { tsconfig } : {}),
      frameworks: [...this.state.packs],
      output,
      quiet: true,
      allowEmpty: true,
    };
  }
}

function writeOne(file: string, text: string | null): void {
  if (text === null) {
    fs.rmSync(file, { force: true });
    return;
  }
  if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === text) {
    return;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/** The files that runs kept in a cache, each with its inode, which another file in its place doesn't have. */
function keptFiles(cache: string): Map<string, number> {
  if (!fs.existsSync(cache)) {
    return new Map();
  }
  const names = fs.readdirSync(cache, { recursive: true, encoding: "utf8" });
  return new Map(
    names
      .filter((name) => path.basename(name).startsWith("finished-"))
      .map((name) => path.join(cache, name))
      .map((file) => [file, fs.statSync(file).ino]),
  );
}

const sameFiles = (
  before: ReadonlyMap<string, number>,
  after: ReadonlyMap<string, number>,
): boolean =>
  before.size === after.size &&
  [...after].every(([file, inode]) => before.get(file) === inode);

function restore(before: string | undefined): void {
  if (before === undefined) {
    delete process.env.SUSS_CACHE_DIR;
    return;
  }
  process.env.SUSS_CACHE_DIR = before;
}
