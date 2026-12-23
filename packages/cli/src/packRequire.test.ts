/**
 * Every TypeScript pack over code that loads its library with `require`.
 *
 * A file reaches a pack through two gates, one that reads the file's text
 * and one that reads its parsed imports. The first test here asks both
 * about each library a pack lists. The second rewrites the pack's sample
 * to load its packages with `require` and wants the same boundaries out,
 * so a pack added later is covered by the sample it needs anyway.
 */

import fs from "node:fs";
import path from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";

import { PACK_SAMPLES } from "./__fixtures__/packSamples.js";
import {
  inTemporaryDirectory,
  specOf,
  writeSample,
} from "./__fixtures__/writtenSample.js";
import {
  BUILTIN_FRAMEWORKS,
  languageOfPack,
  resolveFramework,
} from "./extract.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { ExtractionReport, PatternPack } from "@suss/extractor";

const FIXTURES = path.resolve(__dirname, "../../../fixtures");

const packs = Object.keys(BUILTIN_FRAMEWORKS).filter(
  (pack) => languageOfPack(pack) === "typescript",
);

const TSCONFIG = JSON.stringify({
  compilerOptions: {
    target: "ES2022",
    module: "ESNext",
    moduleResolution: "Bundler",
    allowJs: true,
    esModuleInterop: true,
    experimentalDecorators: true,
    emitDecoratorMetadata: true,
    jsx: "react-jsx",
    types: [],
  },
  include: ["**/*"],
});

/** Runs packs over a directory through a tsconfig, which puts every file to both gates. */
async function extracted(
  root: string,
  frameworks: PatternPack[],
): Promise<{
  summaries: BehavioralSummary[];
  packs: ExtractionReport["packs"];
}> {
  fs.writeFileSync(path.join(root, "tsconfig.json"), TSCONFIG);
  const reports: ExtractionReport["packs"] = [];
  const summaries = await createTypeScriptAdapter({
    tsConfigFilePath: path.join(root, "tsconfig.json"),
    projectRoot: root,
    frameworks,
    cacheDir: null,
    onExtractionReport: (report) => {
      reports.push(...report.packs);
    },
  }).extractAll();
  return { summaries, packs: reports };
}

/** Every library a pack's gates list. */
function librariesOf(pack: PatternPack): string[] {
  return [
    ...new Set([
      ...(pack.requiresImport ?? []),
      ...pack.discovery.flatMap((one) => one.requiresImport ?? []),
    ]),
  ];
}

/** The names an expression uses, leaving out the ones only a type is written with. */
function namesUsedAsValues(file: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isImportDeclaration(node) ||
      (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node))
    ) {
      return;
    }
    if (ts.isIdentifier(node)) {
      names.add(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return names;
}

/** An import of a package as the `require` a CommonJS file writes, with the names only types use left as a type import. */
function asRequire(statement: ts.ImportDeclaration, used: Set<string>): string {
  const from = statement.moduleSpecifier.getText();
  const clause = statement.importClause;
  if (clause === undefined) {
    return `require(${from});`;
  }
  const bindings = clause.namedBindings;
  const whole =
    bindings !== undefined && ts.isNamespaceImport(bindings)
      ? [bindings.name.text]
      : [];
  const named =
    bindings !== undefined && ts.isNamedImports(bindings)
      ? bindings.elements
      : [];
  const values = named.filter((one) => used.has(one.name.text));
  const types = named.filter((one) => !used.has(one.name.text));
  const spelled = (one: ts.ImportSpecifier, as: string): string =>
    one.propertyName === undefined
      ? one.name.text
      : `${one.propertyName.text}${as}${one.name.text}`;
  return [
    ...[clause.name?.text ?? [], whole]
      .flat()
      .map((name) => `const ${name} = require(${from});`),
    ...(values.length === 0
      ? []
      : [
          `const { ${values.map((one) => spelled(one, ": ")).join(", ")} } = require(${from});`,
        ]),
    ...(types.length === 0
      ? []
      : [
          `import type { ${types.map((one) => spelled(one, " as ")).join(", ")} } from ${from};`,
        ]),
  ].join(" ");
}

/** A file's source with each package it imports loaded by `require`, on the same lines. */
function withRequires(fileName: string, text: string): string {
  const file = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  const used = namesUsedAsValues(file);
  let rewritten = "";
  let end = 0;
  for (const statement of file.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      statement.importClause?.isTypeOnly === true ||
      statement.moduleSpecifier.getText().slice(1).startsWith(".")
    ) {
      continue;
    }
    const lines = statement.getText().split("\n").length - 1;
    rewritten += `${text.slice(end, statement.getStart())}${asRequire(statement, used)}${"\n".repeat(lines)}`;
    end = statement.end;
  }
  return rewritten + text.slice(end);
}

/** A file's source with each default import of a package under a name no pack could expect. */
function withRenamedDefaults(fileName: string, text: string): string {
  const file = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  const defaults = new Set(
    file.statements.flatMap((statement) =>
      ts.isImportDeclaration(statement) &&
      !statement.moduleSpecifier.getText().slice(1).startsWith(".")
        ? (statement.importClause?.name?.text ?? [])
        : [],
    ),
  );
  const ends: number[] = [];
  const visit = (node: ts.Node): void => {
    const isMember =
      ts.isPropertyAccessExpression(node.parent) && node.parent.name === node;
    if (ts.isIdentifier(node) && defaults.has(node.text) && !isMember) {
      ends.push(node.end);
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(file, visit);
  return ends.reduceRight(
    (rewritten, end) =>
      `${rewritten.slice(0, end)}Renamed${rewritten.slice(end)}`,
    text,
  );
}

/**
 * Packs that find some of their calls by the types the library declares.
 * TypeScript gives a `require` those types only in a JavaScript file, so
 * these samples are rewritten into one.
 */
const READS_LIBRARY_TYPES: ReadonlySet<string> = new Set(["drizzle", "gcs"]);

/** Writes a file's source another way. */
type Spelling = (fileName: string, text: string) => string;

/** Rewrites every source file below a directory that the spelling changes, and returns whether there was one. Installed packages stay as they are. */
function rewriteBelow(
  directory: string,
  spelling: Spelling,
  asJavaScript: boolean,
): boolean {
  let changed = false;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory() && entry.name !== "node_modules") {
      changed = rewriteBelow(full, spelling, asJavaScript) || changed;
    }
    if (entry.isFile() && /(?<!\.d)\.[jt]sx?$/.test(entry.name)) {
      const written = fs.readFileSync(full, "utf8");
      const text = spelling(full, written);
      if (text === written) {
        continue;
      }
      fs.rmSync(full);
      fs.writeFileSync(
        asJavaScript ? full.replace(/\.ts(x?)$/, ".js$1") : full,
        asJavaScript ? withoutTypes(text) : text,
      );
      changed = true;
    }
  }
  return changed;
}

function withoutTypes(text: string): string {
  return ts.transpileModule(text, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
    },
  }).outputText;
}

/** Each boundary the summaries have, a unit's own and the ones it reaches, with how many there are. */
function boundariesIn(
  summaries: readonly BehavioralSummary[],
  root: string,
): Record<string, number> {
  const counts: Record<string, number> = {};
  const add = (at: string): void => {
    const key = at.replaceAll(root, "").replace(/\.[jt](sx?) /, ".$1 ");
    counts[key] = (counts[key] ?? 0) + 1;
  };
  for (const { kind, identity, location, transitions } of summaries) {
    const own = identity.boundaryBinding;
    if (own !== null) {
      add(`${kind} ${location.file} ${JSON.stringify(own.semantics)}`);
    }
    for (const effect of transitions.flatMap((one) => one.effects)) {
      if (effect.type === "interaction") {
        add(`effect ${location.file} ${JSON.stringify(effect.binding)}`);
      }
    }
  }
  return counts;
}

/** The boundaries of a pack's sample, or null when the spelling leaves every file as it was written. */
async function boundariesOf(
  pack: string,
  folder: string | null,
  spelling?: Spelling,
): Promise<Record<string, number> | null> {
  const sample = PACK_SAMPLES[pack] ?? {};
  return inTemporaryDirectory(async (root) => {
    if (folder === null) {
      writeSample(root, sample);
    } else {
      fs.cpSync(path.join(FIXTURES, folder), root, { recursive: true });
    }
    if (spelling !== undefined) {
      const asJavaScript =
        spelling === withRequires && READS_LIBRARY_TYPES.has(pack);
      if (!rewriteBelow(root, spelling, asJavaScript)) {
        return null;
      }
    }
    const specs = [specOf(pack, sample, root), ...(sample.beside ?? [])];
    const frameworks = await Promise.all(
      specs.map((spec) => resolveFramework(spec, undefined, root)),
    );
    return boundariesIn((await extracted(root, frameworks)).summaries, root);
  });
}

describe("a file that loads a pack's library with require", () => {
  it.each(packs)("gets past both gates of %s", async (name) => {
    const pack = await resolveFramework(name, undefined, process.cwd());
    const libraries = librariesOf(pack);
    const reports = await inTemporaryDirectory(async (root) => {
      libraries.forEach((library, at) => {
        fs.writeFileSync(
          path.join(root, `loads${at}.js`),
          `const lib = require(${JSON.stringify(library)});\nmodule.exports = lib;\n`,
        );
      });
      return (await extracted(root, [pack])).packs;
    });
    expect(reports[0]?.candidateFiles ?? 0).toBe(libraries.length);
  });
});

describe("a pack's sample with its packages loaded another way", () => {
  const samples = packs.flatMap((pack) => {
    const { folders = [], files } = PACK_SAMPLES[pack] ?? {};
    return [
      ...folders.map((folder) => ({ pack, folder })),
      ...(files === undefined ? [] : [{ pack, folder: null }]),
    ];
  });

  it.each(samples)(
    "gives $pack the same boundaries, from $folder",
    async ({ pack, folder }) => {
      const written = await boundariesOf(pack, folder);
      const required = await boundariesOf(pack, folder, withRequires);
      expect(required ?? written, "loaded by require").toEqual(written);
      const renamed = await boundariesOf(pack, folder, withRenamedDefaults);
      expect(renamed ?? written, "under another default import name").toEqual(
        written,
      );
    },
  );
});
