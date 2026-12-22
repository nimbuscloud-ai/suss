/**
 * The sides of boundaries each pack states, against the ones its samples
 * come out with. A pack fails here when it states a side its samples
 * don't have, leaves out one they have, or doesn't state its sides.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { extractPythonProject, findPythonFiles } from "@suss/adapter-python";
import { extractRubyProject, findRubyFiles } from "@suss/adapter-ruby";
import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { BOUNDARY_ROLE } from "@suss/behavioral-ir";
import { ADAPTER_SIDES, EVERY_PACK_SIDE, packSides } from "@suss/ir-core";
import { createDecoratorFixtureProject } from "@suss/test-project";

import { ADAPTER_SAMPLES, PACK_SAMPLES } from "./__fixtures__/packSamples.js";
import {
  BUILTIN_FRAMEWORKS,
  builtinDeclarations,
  languageOfPack,
  resolveFramework,
  resolvePythonPack,
  resolveRubyPack,
} from "./extract.js";
import { parseLanguage } from "./language.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { PackDeclaration, PackSide, Semantics } from "@suss/ir-core";
import type { PackSample } from "./__fixtures__/packSamples.js";
import type { Language } from "./language.js";

const packs = Object.keys(BUILTIN_FRAMEWORKS);

/** Packs that don't state their sides yet. One that does has to come out of this list. */
const NOT_STATED_YET: ReadonlySet<string> = new Set([
  "activerecord",
  "drizzle",
  "fastapi",
  "mongoose",
  "nextjs",
  "prisma",
  "rails",
  "sqlalchemy",
  "sqlmodel",
  "typeorm",
]);

/** Packs that don't have patterns yet. A sample can't come out with a summary until they do, so the sides they state aren't checked against one. */
const WITHOUT_PATTERNS_YET: ReadonlySet<string> = new Set([
  "connect",
  "grpc-js",
  "grpc-ruby",
  "grpcio",
]);

/** The packs a sample can be read with, which leaves out one in a language the CLI doesn't run yet. */
const sampled = packs.filter(
  (pack) =>
    !WITHOUT_PATTERNS_YET.has(pack) &&
    parseLanguage(languageOfPack(pack)) !== null,
);

const FIXTURES = path.resolve(__dirname, "../../../fixtures");

const declared = new Map(
  (await builtinDeclarations()).map(({ name, declares }) => [name, declares]),
);

const declarationOf = (pack: string): PackDeclaration => {
  const declares = declared.get(pack);
  if (declares === undefined) {
    throw new Error(`${pack} does not export a declaration`);
  }
  return declares;
};

/** How to read a folder with some packs, per language. */
const READ: Record<
  Language,
  (specs: readonly string[], root: string) => Promise<BehavioralSummary[]>
> = {
  typescript: async (specs, root) =>
    createTypeScriptAdapter({
      project: createDecoratorFixtureProject(root, "**/*.ts", "**/*.tsx"),
      projectRoot: root,
      frameworks: await Promise.all(
        specs.map((spec) => resolveFramework(spec, undefined, root)),
      ),
      cacheDir: null,
    }).extractAll(),
  python: async (specs, root) =>
    (
      await extractPythonProject({
        files: findPythonFiles(root),
        packs: await Promise.all(
          specs.map((spec) => resolvePythonPack(spec, undefined, root)),
        ),
        projectRoot: root,
        cacheDir: null,
      })
    ).summaries,
  ruby: async (specs, root) =>
    (
      await extractRubyProject({
        files: findRubyFiles(root),
        packs: await Promise.all(
          specs.map((spec) => resolveRubyPack(spec, undefined, root)),
        ),
        projectRoot: root,
        cacheDir: null,
      })
    ).summaries,
};

/** Writes out a sample's files, with each library they import under `node_modules`. */
function writeSample(root: string, { files = {}, library = {} }: PackSample) {
  const packages = Object.entries(library).flatMap(([module, text]) => [
    [
      `node_modules/${module}/package.json`,
      JSON.stringify({ name: module, types: "index.d.ts" }),
    ],
    [`node_modules/${module}/index.d.ts`, text],
  ]);
  for (const [file, text] of [...packages, ...Object.entries(files)]) {
    const full = path.join(root, file as string);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text as string);
  }
}

function specOf(pack: string, sample: PackSample, root: string): string {
  if (sample.options === undefined) {
    return pack;
  }
  const options = Object.fromEntries(
    Object.entries(sample.options).map(([key, value]) => [
      key,
      key === "root" ? path.join(root, String(value)) : value,
    ]),
  );
  return `${pack}=${JSON.stringify(options)}`;
}

async function summariesAt(
  pack: string,
  sample: PackSample,
): Promise<BehavioralSummary[]> {
  const language = parseLanguage(languageOfPack(pack));
  if (language === null) {
    throw new Error(`The CLI doesn't run ${pack}, so it can't read a sample`);
  }

  const read = (root: string): Promise<BehavioralSummary[]> =>
    READ[language](
      [specOf(pack, sample, root), ...(sample.beside ?? [])],
      root,
    );
  const found: BehavioralSummary[] = [];
  for (const folder of sample.folders ?? []) {
    found.push(...(await read(path.join(FIXTURES, folder))));
  }
  if (sample.files === undefined) {
    return found;
  }

  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-pack-sample-")),
  );
  try {
    writeSample(root, sample);
    return [...found, ...(await read(root))];
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function summariesOf(pack: string): Promise<BehavioralSummary[]> {
  const sample = PACK_SAMPLES[pack];
  if (sample === undefined) {
    throw new Error(`${pack} has no sample`);
  }
  return summariesAt(pack, sample);
}

/** The role of a unit at its own boundary. A unit bound to a channel receives from it, whatever its kind. */
function ownRole(summary: BehavioralSummary): PackSide["role"] {
  return summary.identity.boundaryBinding?.semantics.name === "message-bus"
    ? "consumer"
    : BOUNDARY_ROLE[summary.kind];
}

function systemOf(semantics: Semantics): string | null {
  if (semantics.name === "storage") {
    return semantics.storageSystem;
  }
  return semantics.name === "message-bus" ? semantics.messageBus : null;
}

function sideAt(semantics: Semantics, role: PackSide["role"]): PackSide[] {
  if (semantics.name === "function-call" || semantics.name === "io") {
    return [];
  }
  const system = systemOf(semantics);
  return [
    { semantics: semantics.name, role, ...(system === null ? {} : { system }) },
  ];
}

/** Every side the summaries come out with, from each unit's own boundary and from its effects. */
function sidesIn(summaries: readonly BehavioralSummary[]): PackSide[] {
  const found = summaries.flatMap((summary) => [
    ...(summary.identity.boundaryBinding === null
      ? []
      : sideAt(summary.identity.boundaryBinding.semantics, ownRole(summary))),
    ...summary.transitions.flatMap((transition) =>
      transition.effects.flatMap((effect) =>
        effect.type === "interaction"
          ? sideAt(
              effect.binding.semantics,
              effect.interaction.class === "message-send"
                ? "provider"
                : "consumer",
            )
          : [],
      ),
    ),
  ]);
  return [
    ...new Map(found.map((side) => [JSON.stringify(side), side])).values(),
  ];
}

/** Whether a stated side covers one that came out. A side stated without a system covers every system. */
function covers(stated: PackSide, side: PackSide): boolean {
  return (
    stated.semantics === side.semantics &&
    stated.role === side.role &&
    (stated.system === undefined || stated.system === side.system)
  );
}

const readable = (side: PackSide): string =>
  [side.semantics, side.role, side.system].filter(Boolean).join(" ");

describe("the sides a pack states", () => {
  it("has a sample for every pack with patterns that the CLI runs", () => {
    expect(Object.keys(PACK_SAMPLES).sort()).toEqual([...sampled].sort());
  });

  it.each(packs)("%s states its sides", (pack) => {
    expect(declarationOf(pack).sides === undefined).toBe(
      NOT_STATED_YET.has(pack),
    );
  });

  it.each(sampled)("%s states the sides its samples have", async (pack) => {
    const summaries = await summariesOf(pack);
    expect(summaries.length).toBeGreaterThan(0);

    const stated = packSides(declarationOf(pack));
    const found = sidesIn(summaries);
    const mayHave = [
      ...stated,
      ...(PACK_SAMPLES[pack]?.beside ?? []).flatMap((other) =>
        packSides(declarationOf(other)),
      ),
      ...ADAPTER_SIDES[languageOfPack(pack)],
    ];
    const unstated = found.filter(
      (side) => !mayHave.some((one) => covers(one, side)),
    );
    expect(unstated.map(readable)).toEqual([]);

    // The sides of a pack's kind cover more than the pack reads, so only
    // sides the pack states itself all have to come out.
    const missing = (declarationOf(pack).sides ?? []).filter(
      (one) => !found.some((side) => covers(one, side)),
    );
    expect(missing.map(readable)).toEqual([]);
  });

  it.each(
    Object.entries(ADAPTER_SIDES).filter(([, sides]) => sides.length > 0),
  )(
    "the %s adapter reads its own sides whichever packs run",
    async (language, sides) => {
      const read = ADAPTER_SAMPLES[language];
      if (read === undefined) {
        throw new Error(`the ${language} adapter has no sample`);
      }
      const found = sidesIn(await summariesAt(read.pack, read.sample));
      expect(
        sides.filter((one) => !found.some((side) => covers(one, side))),
      ).toEqual([]);
    },
  );
});

describe("EVERY_PACK_SIDE", () => {
  it("has every side any pack or adapter states", () => {
    const stated = [
      ...packs.flatMap((pack) => packSides(declarationOf(pack))),
      ...Object.values(ADAPTER_SIDES).flat(),
    ];
    const unlisted = stated.filter(
      (side) => !EVERY_PACK_SIDE.some((one) => covers(one, side)),
    );
    expect(unlisted.map(readable)).toEqual([]);
  });
});
