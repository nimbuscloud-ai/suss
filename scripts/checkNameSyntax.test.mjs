import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { findSecondAuthors, nameScopes } from "./checkNameSyntax.mjs";
import { ROOT } from "./workspacePackages.mjs";

test("every adapter folder is scanned", () => {
  const scopes = nameScopes(ROOT);
  const adapterDir = path.join(ROOT, "packages/adapter");
  const names = fs
    .readdirSync(adapterDir)
    .filter((name) =>
      fs.existsSync(path.join(adapterDir, name, "package.json")),
    );
  assert.ok(names.length > 0);
  for (const name of names) {
    assert.ok(
      scopes.some((scope) => scope.startsWith(`packages/adapter/${name}/src`)),
      `${name} is not scanned`,
    );
  }
});

test("a scope that does not exist is an error", () => {
  assert.deepEqual(
    findSecondAuthors({
      root: ROOT,
      scopes: ["packages/adapter/cobol/src"],
      exempt: new Map(),
    }),
    [
      "packages/adapter/cobol/src: scope directory is missing; update this script",
    ],
  );
});
