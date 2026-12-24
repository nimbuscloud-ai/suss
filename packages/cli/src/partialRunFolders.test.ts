/**
 * One project has to give the same summaries, byte for byte, wherever its
 * folder is, whichever of its files is read first, and with or without a
 * cache another folder filled. `check --base`, `inspect --diff` and the
 * GitHub Action read the base in a folder of its own, and report every
 * difference as a change somebody made.
 *
 * Each file of the project is something that once came out differently.
 */

import fs from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { readServedBesideMetadata } from "@suss/behavioral-ir";

import {
  type Files,
  json,
  projectFor,
  type Run,
  removeProjects,
  runIn,
  secondWorktree,
  writeInto,
} from "./__fixtures__/partialRuns.js";

const LONGER = "a-folder-with-a-longer-name/and-another/store";
const PACKS = ["express", "fetch", "node", "nextjs"];

const SHOP: Files = {
  // This file and `orders.ts` each serve a folder. Every route's summary has a list of both.
  "src/app.ts": `import express from "express";
import { early } from "./early";
import { orders } from "./orders";
const app = express();
app.use("/pictures", express.static("pictures"));
app.use(early);
app.use(orders);
app.listen(3000);
`,
  // The first file to need `hole` and `text` on an object without them.
  "src/early.ts": `import { Router } from "express";
export const early = Router();
export const parts = (names: string[]) =>
  names.map((name) => (name === "" ? { hole: 1, at: 2 } : { text: 3, id: 4 }));
early.get("/early/:id", (req, res) => {
  res.status(200).json(parts([req.params.id]));
});
`,
  "src/pieces.ts": `export const pieces = (names: string[]) =>
  names.map((name) => (name === "" ? { text: name } : { hole: name }));
`,
  "src/loaded.ts": `import * as all from "./pieces";
export const load = () => import("./pieces");
export const everything = () => ({ all });
`,
  // What the cache writes in place of the checkout's folder.
  "src/marks.ts": String.raw`const CHECKOUT = "\u0000checkout";
const say = (mark: string) => console.log(mark);
export const mark = () => say(CHECKOUT);
`,
  // Both a server action and a client, so the id says which one it is.
  "src/actions.ts": `"use server";
export async function subscribe(email: string) {
  const url = "https://mail.example.com/readers";
  const res = await fetch(url, { method: "POST", body: email });
  return { ok: res.ok };
}
`,
  // Two files that each declare part of one type.
  "src/weight.d.ts": "interface Parcel { weight: number; around?: Parcel }\n",
  "src/size.d.ts": "interface Parcel { size: number }\n",
  "src/parcels.ts": `export const parcel = (size: number): Parcel => ({ size, weight: 1 });
`,
  "src/orders.ts": `import express, { Router } from "express";
import { subscribe } from "./actions";
import { everything, load } from "./loaded";
import { mark } from "./marks";
import { parcel } from "./parcels";
import { pieces } from "./pieces";
export const orders = Router();
orders.use("/invoices", express.static("invoices"));
orders.get("/orders/:id", async (req, res) => {
  mark();
  res.status(200).json({
    pieces: pieces([req.params.id]),
    loaded: await load(),
    all: everything(),
    parcel: parcel(1),
    subscribed: await subscribe(req.params.id),
  });
});
`,
};

let root: string;
let first: Run;
const others: Record<string, Run> = {};

beforeAll(async () => {
  root = projectFor({ files: SHOP, before: {}, after: {} });
  const store = path.join(root, LONGER);
  secondWorktree(root, LONGER);

  const longer = { checkout: LONGER };
  first = await runIn(root, "filled-first", PACKS);
  others.elsewhere = await runIn(root, "elsewhere", PACKS, longer);
  others.reused = await runIn(root, "filled-first", PACKS, longer);

  // Editing the end of a file leaves every line a summary refers to alone.
  const edited = ["src/pieces.ts", "src/marks.ts"];
  for (const file of edited) {
    fs.appendFileSync(path.join(root, "shop", file), "// edited\n");
  }
  others.partial = await runIn(root, "filled-first", PACKS);

  const config = path.join(store, "tsconfig.json");
  const { compilerOptions } = JSON.parse(fs.readFileSync(config, "utf8"));
  const files = Object.keys(SHOP).sort().reverse();
  writeInto(store, { "tsconfig.json": json({ compilerOptions, files }) });
  others.reversed = await runIn(root, "reversed", PACKS, longer);
});

afterAll(removeProjects);

describe("the summaries of one project", () => {
  it("come from runs with an empty cache, a filled one and a partly filled one", () => {
    expect(first.cache).toBe("miss");
    expect(others.elsewhere?.cache).toBe("miss");
    expect(others.reused?.cache).toBe("hit");
    expect(others.partial?.cache).toBe("partial");
    expect(others.partial?.readAgain).toBeGreaterThan(0);
    expect(others.partial?.readAgain).toBeLessThan(Object.keys(SHOP).length);
    expect(others.reversed?.cache).toBe("miss");
  });

  it.each([
    ["in a folder with another name", "elsewhere"],
    ["in another folder, from the cache of the first", "reused"],
    ["when an edit leaves part of the cache to reuse", "partial"],
    ["when the files are read in the opposite order", "reversed"],
  ])("are the same %s", (_where, run) => {
    expect(others[run]?.text).toBe(first.text);
  });

  it("list both folders of static files, by the file that serves them", () => {
    const served = first.summaries.flatMap(
      (one) => readServedBesideMetadata(one)?.entries ?? [],
    );
    const paths = new Set(served.map((entry) => entry.path));
    expect([...paths]).toEqual(["/pictures/{path*}", "/invoices/{path*}"]);
  });

  it("have no path from the root of the disk in them", () => {
    expect(first.text).not.toContain(root);
    expect(first.text).toContain('typeof import(\\"shop/src/pieces\\")');
    expect(first.text).toContain("#fn:src/actions.ts::subscribe");
    expect(first.text).toContain('"\\u0000checkout"');
  });
});
