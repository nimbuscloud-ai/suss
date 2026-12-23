// suss reads a project while somebody is typing in it, so an import whose
// path isn't written yet has to leave every route in the summaries, in a
// new process and in one that read the finished file before.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { expressFramework } from "@suss/framework-express";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const route = (path: string, body: string): string => `
import { Router } from "express";
${body}
export const router = Router();
router.get("${path}", (req, res) => {
  res.status(200).json({ ok: true });
});
`;

const PROJECT: Record<string, string> = {
  "package.json": JSON.stringify({ dependencies: { express: "^4.18.0" } }),
  "tsconfig.json": JSON.stringify({
    compilerOptions: { module: "ESNext", moduleResolution: "Bundler" },
    include: ["src"],
  }),
  "src/find.ts": "export function find() {\n  return 1;\n}\n",
  "src/health.ts": route("/health", ""),
};

function projectWith(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-unfinished-"));
  roots.push(root);
  fs.mkdirSync(path.join(root, "src"));
  for (const [name, text] of Object.entries({ ...PROJECT, ...files })) {
    fs.writeFileSync(path.join(root, name), text);
  }
  return root;
}

const adapterFor = (root: string) =>
  createTypeScriptAdapter({
    tsConfigFilePath: path.join(root, "tsconfig.json"),
    frameworks: [expressFramework()],
    cacheDir: null,
  });

const routesIn = (summaries: readonly BehavioralSummary[]): string[] =>
  summaries
    .flatMap(({ identity }) => {
      const semantics = identity.boundaryBinding?.semantics;
      return semantics?.name === "rest"
        ? [`${semantics.method} ${semantics.path}`]
        : [];
    })
    .sort();

const LOADS = [
  "import { find } from",
  "import find from",
  "import * as found from",
  "export { find } from",
  "export * from",
];

describe("a file with an unfinished import", () => {
  it.each(
    LOADS.flatMap((load) => ["", "find;", "42;"].map((to) => [load, to])),
  )("keeps every route while it says %s %s", async (load, to) => {
    const root = projectWith({
      "src/orders.ts": route("/orders", `${load} "./find";`),
    });
    const kept = adapterFor(root);
    await kept.extractAll();

    fs.writeFileSync(
      path.join(root, "src/orders.ts"),
      route("/orders", `${load} ${to}`),
    );

    const expected = ["GET /health", "GET /orders"];
    expect(routesIn(await kept.extractAll())).toEqual(expected);
    expect(routesIn(await adapterFor(root).extractAll())).toEqual(expected);
  });
});
