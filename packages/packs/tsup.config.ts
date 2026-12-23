import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { inspect, isDeepStrictEqual } from "node:util";

import { defineConfig } from "tsup";

const PACKS = fs
  .readdirSync("src")
  .filter((file) => file.endsWith(".ts"))
  .map((file) => path.basename(file, ".ts"));

const importBuilt = (file: string): Promise<Record<string, unknown>> =>
  import(pathToFileURL(path.resolve("dist", file)).href);

function hasFunction(value: unknown): boolean {
  if (typeof value === "function") {
    return true;
  }
  return (
    typeof value === "object" &&
    value !== null &&
    Object.values(value).some(hasFunction)
  );
}

/**
 * Writes what every pack declares into one module, so a command that only
 * looks for the packs a project needs doesn't load all of them. A
 * declaration with a function in it can't be written out, so that one is
 * imported from its pack.
 */
async function writeDeclarations(): Promise<void> {
  const declared: Record<string, unknown> = {};
  const imports: string[] = [];
  const entries: string[] = [];
  for (const name of PACKS) {
    const { declares } = await importBuilt(`${name}.js`);
    const specifier = `@suss/packs/${name}`;
    declared[specifier] = declares;
    if (hasFunction(declares)) {
      const alias = `declares${imports.length}`;
      imports.push(`import { declares as ${alias} } from "./${name}.js";`);
      entries.push(`"${specifier}": ${alias},`);
      continue;
    }

    const written = inspect(declares, {
      depth: null,
      maxArrayLength: null,
      maxStringLength: null,
    });
    entries.push(`"${specifier}": ${written},`);
  }
  fs.writeFileSync(
    path.join("dist", "declarations.js"),
    `${imports.join("\n")}\nexport const DECLARATIONS = {\n${entries.join("\n")}\n};\n`,
  );

  const { DECLARATIONS } = await importBuilt("declarations.js");
  if (!isDeepStrictEqual(DECLARATIONS, declared)) {
    throw new Error(
      "dist/declarations.js doesn't match what the packs declare. One of them has a value in it that Node doesn't print as JavaScript.",
    );
  }
}

// One entry per pack, so `@suss/packs/mongoose` reaches only the pack
// somebody asked for. The pack implementations are bundled in: they
// are workspace packages that are not published on their own, which is
// what keeps this to one npm package and one trusted publisher.
export default defineConfig({
  entry: PACKS.map((name) => `src/${name}.ts`),
  format: ["esm"],
  dts: true,
  clean: true,
  noExternal: [/^@suss\/(framework|client)-/],
  onSuccess: writeDeclarations,
});
