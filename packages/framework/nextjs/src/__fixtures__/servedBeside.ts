/** Writes a small Next.js app to disk and says what suss lists beside its one route. */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { readServedBesideMetadata } from "@suss/behavioral-ir";

import { nextjsFramework } from "../index.js";

import type { ServedBesideEntry } from "@suss/behavioral-ir";

const APP = {
  "app/api/orders/route.ts":
    "export async function GET() { return Response.json({}); }\n",
  "tsconfig.json": `{ "include": ["app", "proxy.ts", "lib"] }`,
};

export async function servedBeside(
  files: Record<string, string>,
): Promise<ServedBesideEntry[]> {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-next-app-")),
  );
  try {
    for (const [name, text] of Object.entries({ ...APP, ...files })) {
      const file = path.join(root, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    }
    const summaries = await createTypeScriptAdapter({
      tsConfigFilePath: path.join(root, "tsconfig.json"),
      frameworks: [nextjsFramework()],
      projectRoot: root,
    }).extractAll();
    const route = summaries.find(({ kind }) => kind === "handler");
    return route === undefined
      ? []
      : (readServedBesideMetadata(route)?.entries ?? []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
