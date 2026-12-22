import assert from "node:assert/strict";
import { test } from "node:test";

import { packNames, runnablePackNames } from "./packInventory.mjs";

const EXTRACT = `
export const BUILTIN_FRAMEWORKS: Record<string, string> = {
  express: "@suss/packs/express",
  fastapi: "@suss/packs/fastapi",
  "acme-router": "@suss/packs/acme-router",
};

export const PACK_LANGUAGE: Record<string, PackLanguage> = {
  fastapi: "python",
  "acme-router": "go",
};
`;

const languagesRun = (...names) =>
  `export const LANGUAGES: readonly Language[] = [${names.map((name) => `"${name}"`).join(", ")}];\n`;

test("a pack in a language the CLI doesn't run is listed and left out of the runnable ones", () => {
  assert.deepEqual(packNames(EXTRACT), ["express", "fastapi", "acme-router"]);
  assert.deepEqual(
    runnablePackNames(EXTRACT, languagesRun("typescript", "python", "ruby")),
    ["express", "fastapi"],
  );
});

test("it joins them once the CLI runs the language", () => {
  assert.deepEqual(
    runnablePackNames(EXTRACT, languagesRun("typescript", "python", "go")),
    ["express", "fastapi", "acme-router"],
  );
});

test("a table that moved is an error, since every pack would pass for TypeScript", () => {
  assert.throws(
    () => runnablePackNames("", languagesRun("typescript")),
    /has no `const PACK_LANGUAGE` any more/,
  );
});

test("the CLI's own source lists at least one pack per language it runs", () => {
  const names = runnablePackNames();
  for (const name of ["express", "fastapi", "rails"]) {
    assert.ok(names.includes(name), name);
  }
});
