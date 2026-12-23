import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { typecheckProblems } from "./typecheckProjects.mjs";

/** A repository with these workspaces, each with these files, and this typecheck list. */
function repository(t, { workspaces, listed }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "typecheck-projects-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (file, contents) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), JSON.stringify(contents));
  };

  const folders = Object.keys(workspaces);
  write("package-lock.json", {
    packages: Object.fromEntries(
      ["", ...folders, "node_modules/zod", "tools/a/node_modules/zod"].map(
        (folder) => [folder, {}],
      ),
    ),
  });
  write("tsconfig.typecheck.json", {
    references: listed.map((folder) => ({
      path: `${folder}/tsconfig.typecheck.json`,
    })),
  });
  for (const [folder, files] of Object.entries(workspaces)) {
    for (const file of files) {
      write(`${folder}/${file}`, {});
    }
  }
  return root;
}

const BOTH = ["tsconfig.json", "tsconfig.typecheck.json"];

test("a package or a tool that the root list leaves out is reported", (t) => {
  const root = repository(t, {
    workspaces: {
      "packages/a": BOTH,
      "packages/client/b": BOTH,
      "tools/c": BOTH,
    },
    listed: ["packages/a"],
  });

  const problems = typecheckProblems(root);

  assert.equal(problems.length, 2);
  assert.match(problems[0], /^packages\/client\/b isn't in the root/);
  assert.match(problems[1], /^tools\/c isn't in the root/);
});

test("a package with TypeScript and no project of its own is reported", (t) => {
  const root = repository(t, {
    workspaces: { "packages/a": ["tsconfig.json"] },
    listed: [],
  });

  assert.match(typecheckProblems(root)[0], /^packages\/a has no tsconfig/);
});

test("a complete list and a folder without TypeScript are fine", (t) => {
  const root = repository(t, {
    workspaces: { "packages/a": BOTH, "tools/data": ["package.json"] },
    listed: ["packages/a"],
  });

  assert.deepEqual(typecheckProblems(root), []);
});
