/**
 * These tests run tsc on three made-up packages. `core` declares a type, `mid`
 * only passes it on, and `app` uses it through `mid`. Imports resolve to each
 * package's dist, as they do in this repository.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { reopenStaleTypechecks } from "./reopenStaleTypechecks.mjs";

const TSC = createRequire(import.meta.url).resolve("typescript/bin/tsc");
const PACKAGES = { core: [], mid: ["core"], app: ["mid"] };

const unit = (field) => `export interface Unit { ${field}: string }\n`;
const PASS_ON = `export * from "@x/core";\n`;

function repository(t) {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "stale-typechecks-")),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (file, contents) => {
    const text =
      typeof contents === "string" ? contents : JSON.stringify(contents);
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };

  const references = (names, from) =>
    names.map((name) => ({ path: `${from}${name}/tsconfig.typecheck.json` }));
  fs.mkdirSync(path.join(root, "node_modules/@x"), { recursive: true });
  for (const [name, uses] of Object.entries(PACKAGES)) {
    write(`${name}/package.json`, {
      name: `@x/${name}`,
      types: "./dist/index.d.ts",
    });
    write(`${name}/tsconfig.typecheck.json`, {
      compilerOptions: {
        strict: true,
        module: "node16",
        lib: ["es5"],
        types: [],
        skipLibCheck: true,
        declaration: true,
        emitDeclarationOnly: true,
        composite: true,
        rootDir: "./src",
        outDir: "./.tsbuild",
        tsBuildInfoFile: "./.tsbuild/tsconfig.tsbuildinfo",
      },
      include: ["src"],
      references: references(uses, "../"),
    });
    fs.symlinkSync(
      path.join(root, name),
      path.join(root, "node_modules/@x", name),
    );
  }
  write("tsconfig.typecheck.json", {
    files: [],
    references: references(Object.keys(PACKAGES), ""),
  });
  write("core/src/index.ts", unit("name"));
  write("core/dist/index.d.ts", unit("name"));
  write("mid/src/index.ts", PASS_ON);
  write("mid/dist/index.d.ts", PASS_ON);
  write(
    "app/src/index.ts",
    `import type { Unit } from "@x/mid";\nexport const label = (unit: Unit): string => unit.name;\n`,
  );

  const typecheck = () =>
    spawnSync(process.execPath, [TSC, "--build", "tsconfig.typecheck.json"], {
      cwd: root,
      encoding: "utf8",
    }).stdout.trim();
  assert.equal(typecheck(), "");
  return { root, write, typecheck };
}

test("a renamed field is found in a package that gets the type through another", (t) => {
  const { root, write, typecheck } = repository(t);
  const broken = /app\/src\/index\.ts.*Property 'name'/;
  write("core/src/index.ts", unit("title"));
  write("core/dist/index.d.ts", unit("title"));

  // The references alone don't lead tsc to `app`, which is why this exists.
  assert.equal(typecheck(), "");
  assert.deepEqual(reopenStaleTypechecks(root), ["app"]);
  assert.match(typecheck(), broken);

  // The state now has the new hashes, and tsc still has to report the error.
  assert.deepEqual(reopenStaleTypechecks(root), []);
  assert.match(typecheck(), broken);

  write("core/src/index.ts", unit("name"));
  write("core/dist/index.d.ts", unit("name"));
  assert.ok(reopenStaleTypechecks(root).includes("app"));
  assert.equal(typecheck(), "");
});

test("a project stays closed while the files it was checked against are the same", (t) => {
  const { root, write } = repository(t);
  write("core/dist/index.d.ts", unit("name"));

  assert.deepEqual(reopenStaleTypechecks(root), []);
});

test("a declaration file that is gone counts as changed", (t) => {
  const { root, typecheck } = repository(t);
  fs.rmSync(path.join(root, "mid/dist/index.d.ts"));

  assert.deepEqual(reopenStaleTypechecks(root), ["app"]);
  assert.match(typecheck(), /app\/src\/index\.ts.*'@x\/mid'/);
});

test("a state that can't be read is deleted, and tsc starts over", (t) => {
  const { root, write, typecheck } = repository(t);
  write("app/.tsbuild/tsconfig.tsbuildinfo", "{ half a st");
  write("mid/.tsbuild/tsconfig.tsbuildinfo", { version: "9.0.0" });

  assert.deepEqual(reopenStaleTypechecks(root), ["mid", "app"]);
  assert.equal(typecheck(), "");
  assert.deepEqual(reopenStaleTypechecks(root), []);
});
