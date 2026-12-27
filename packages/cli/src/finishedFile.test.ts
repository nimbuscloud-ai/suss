/**
 * A run keeps the summaries file it wrote, and the next run over an
 * unchanged project copies it. These tests write `COPIED` into the kept
 * file, so an output that says it came from there and any other output was
 * made again.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { processCodeHasher } from "@suss/extractor";

import {
  commitShop,
  compilerOptions,
  type Files,
  gitIn,
  json,
  projectFor,
  type Run,
  removeProjects,
  runIn,
  secondWorktree,
  writeInto,
} from "./__fixtures__/partialRuns.js";
import { setCacheDir } from "./cacheDirFlag.js";
import { FinishedFile } from "./finishedFile.js";
import { KeptAdapters } from "./keptAdapters.js";
import { declaredReads, readProjectInto } from "./projectRead.js";

import type { StoredRun } from "@suss/extractor";

const COPIED = "[]\n";
const CACHE = "cache";
const FIXTURES = path.resolve(__dirname, "../../../fixtures");

afterEach(removeProjects);

/** Every file under the run's cache that a run kept, or left behind when it was stopped. */
function keptIn(root: string): string[] {
  const folder = path.join(root, CACHE);
  return fs
    .readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((name) => path.basename(name).includes("finished-"))
    .map((name) => path.join(folder, name));
}

function onlyKept(root: string): string {
  const [kept, ...more] = keptIn(root);
  if (kept === undefined || more.length > 0) {
    throw new Error(`Expected one kept file, not ${more.length + 1}`);
  }
  return kept;
}

interface Start {
  readonly files?: Files;
  readonly packs?: readonly string[];
  /** A folder beside the shop that has only these files, for an app that isn't in TypeScript. */
  readonly checkout?: string;
  readonly setUp?: (shop: string) => void;
}

/** A shop that has been read once, with the kept file marked. */
async function readOnce({
  files = {},
  packs,
  checkout = "shop",
  setUp,
}: Start = {}): Promise<{ root: string; shop: string; first: Run }> {
  const root = projectFor({ before: {}, after: {} });
  const shop = path.join(root, checkout);
  writeInto(shop, files);
  setUp?.(shop);
  const first = await runIn(root, CACHE, packs, { checkout });
  fs.writeFileSync(onlyKept(root), COPIED);
  return { root, shop, first };
}

describe("an unchanged project", () => {
  it("gets the file of the last run", async () => {
    const { root, first } = await readOnce();
    const again = await runIn(root, CACHE);
    expect(first.summaries.length).toBeGreaterThan(0);
    expect(again.text).toBe(COPIED);
    expect(again.cache).toBe("hit");
  });

  it("gets the same bytes that a run makes over an empty cache", async () => {
    const root = projectFor({ before: {}, after: {} });
    const first = await runIn(root, CACHE);
    const again = await runIn(root, CACHE);
    const empty = await runIn(root, "empty");
    expect(again.text).toBe(first.text);
    expect(again.text).toBe(empty.text);
  });

  it.each<[string, (output: string) => void]>([
    ["edited", (output) => fs.writeFileSync(output, "[1]\n")],
    ["deleted", (output) => fs.rmSync(output)],
  ])("gets it back after somebody %s the output", async (_, change) => {
    const { root } = await readOnce();
    change(path.join(root, `${CACHE}.json`));
    expect((await runIn(root, CACHE)).text).toBe(COPIED);
  });

  it("gets it from an adapter that stays loaded between runs", async () => {
    const root = projectFor({ before: {}, after: {} });
    const kept = new KeptAdapters();
    await runIn(root, CACHE, undefined, { kept });
    fs.writeFileSync(onlyKept(root), COPIED);
    expect((await runIn(root, CACHE, undefined, { kept })).text).toBe(COPIED);
  });

  it.each([
    ["fastapi", "python-fastapi"],
    ["rails", "ruby-rails"],
  ])("gets it with the %s pack too", async (pack, fixture) => {
    const root = projectFor({ before: {}, after: {} });
    const checkout = "app";
    fs.cpSync(path.join(FIXTURES, fixture), path.join(root, checkout), {
      recursive: true,
    });
    const first = await runIn(root, CACHE, [pack], { checkout });
    const again = await runIn(root, CACHE, [pack], { checkout });
    fs.writeFileSync(onlyKept(root), COPIED);
    const marked = await runIn(root, CACHE, [pack], { checkout });
    expect(first.summaries.length).toBeGreaterThan(0);
    expect(again.text).toBe(first.text);
    expect(marked.text).toBe(COPIED);
  });
});

interface Edit extends Start {
  readonly name: string;
  readonly edit: (shop: string) => void;
}

const writes =
  (files: Files) =>
  (shop: string): void =>
    writeInto(shop, files);

const ROUTE = `import { Router } from "express";
export const extra = Router();
extra.get("/extra", (req, res) => {
  res.status(200).json({ ok: true });
});
`;

const ROUTER = `from fastapi import APIRouter
router = APIRouter()
@router.get("/first")
def show():
    return {"ok": True}
`;

const EDITS: readonly Edit[] = [
  {
    name: "a source file changes",
    edit: writes({ "src/orders.ts": ROUTE.replace("extra =", "orders =") }),
  },
  { name: "a source file is added", edit: writes({ "src/extra.ts": ROUTE }) },
  {
    name: "a source file is removed",
    files: { "src/extra.ts": ROUTE },
    edit: writes({ "src/extra.ts": null }),
  },
  {
    name: "a file appears that the last run looked for",
    files: { "src/app.ts": 'import { extra } from "./late";\nextra();\n' },
    edit: writes({ "src/late.ts": "export const extra = () => fetch('/x');" }),
  },
  {
    name: "a file appears in a folder whose files the app loads",
    files: {
      "tsconfig.json": json({ compilerOptions, include: ["src/app.ts"] }),
      "src/app.ts": `import fs from "node:fs";
import express from "express";
const app = express();
for (const file of fs.readdirSync(\`\${import.meta.dirname}/routes\`)) {
  app.use((await import(\`./routes/\${file}\`)).extra);
}
`,
      "src/routes/first.ts": ROUTE,
    },
    edit: writes({ "src/routes/second.ts": ROUTE.replace("/extra", "/late") }),
  },
  {
    name: "a module appears in a package whose modules a FastAPI app loads",
    packs: ["fastapi"],
    checkout: "app",
    files: {
      "src/routers/__init__.py": "",
      "src/routers/first.py": ROUTER,
      "src/main.py": `import importlib
import pkgutil
from fastapi import FastAPI
from . import routers
app = FastAPI()
for found in pkgutil.iter_modules(routers.__path__):
    module = importlib.import_module(f"src.routers.{found.name}")
    app.include_router(module.router)
`,
    },
    edit: writes({ "src/routers/second.py": ROUTER.replace("first", "late") }),
  },
  {
    name: "a file appears in a folder whose routes a Rails app loads",
    packs: ["rails"],
    checkout: "app",
    files: {
      "app/controllers/application_controller.rb":
        "class ApplicationController < ActionController::API\nend\n",
      "app/controllers/orders_controller.rb":
        "class OrdersController < ApplicationController\n  def index\n    render json: []\n  end\nend\n",
      "config/routes.rb": `Rails.application.routes.draw do
  Dir[Rails.root.join("config/routes/*.rb")].each { |file| instance_eval(File.read(file)) }
end
`,
      "config/routes/first.rb": 'get "/first", to: "orders#index"\n',
    },
    edit: writes({
      "config/routes/second.rb": 'get "/late", to: "orders#index"\n',
    }),
  },
  {
    name: "a file appears in public/, which is sent before the route of that path",
    files: {
      "package.json": json({ name: "shop", dependencies: { next: "^14.0.0" } }),
      "tsconfig.json": json({ compilerOptions, include: ["app"] }),
      "app/orders.json/route.ts":
        'export async function GET() {\n  return Response.json({ id: "a" });\n}\n',
      "public/robots.txt": "",
    },
    packs: ["nextjs"],
    edit: writes({ "public/orders.json": "{}" }),
  },
  {
    name: "the project gets another name",
    edit: writes({
      "package.json": json({
        name: "store",
        dependencies: { express: "^4.18.2" },
      }),
    }),
  },
  {
    name: "suss.json lists a host as the project's own",
    files: {
      "src/client.ts":
        'export const load = () => fetch("https://api.shop.example/orders");\n',
    },
    edit: writes({ "suss.json": json({ hosts: ["api.shop.example"] }) }),
  },
  {
    name: "somebody commits",
    setUp: commitShop,
    edit: (shop) =>
      gitIn(shop, "commit", "-q", "--allow-empty", "-m", "second"),
  },
  {
    name: "the repository gets a remote",
    setUp: commitShop,
    edit: (shop) =>
      gitIn(shop, "remote", "add", "origin", "https://git.example/shop.git"),
  },
  {
    name: "a folder becomes a package, so its test folder has test code",
    files: { "src/kit/test/server.ts": ROUTE },
    edit: writes({ "src/kit/package.json": json({ name: "kit" }) }),
  },
];

describe("a new file is written when", () => {
  it.each(EDITS)("$name", async ({ edit, ...start }) => {
    const { root, shop, first } = await readOnce(start);
    const { packs, checkout = "shop" } = start;
    edit(shop);
    const after = await runIn(root, CACHE, packs, { checkout });
    const empty = await runIn(root, "empty", packs, { checkout });
    expect(after.text).toBe(empty.text);
    expect(after.text).not.toBe(first.text);
    const again = await runIn(root, CACHE, packs, { checkout });
    expect(again.text).toBe(empty.text);
  });

  it("the run uses another pack", async () => {
    const { root } = await readOnce();
    const packs = ["express", "node"];
    const after = await runIn(root, CACHE, packs);
    expect(after.text).toBe((await runIn(root, "empty", packs)).text);
    expect(after.text).not.toBe(COPIED);
  });

  it("a pack gets another option", async () => {
    const { root } = await readOnce();
    const packs = ["express", "fetch", 'node={"instanceName":"orders"}'];
    expect((await runIn(root, CACHE, packs)).text).not.toBe(COPIED);
  });

  it("the run treats gaps in another way", async () => {
    const { root } = await readOnce();
    const silent = await runIn(root, CACHE, undefined, { gaps: "silent" });
    expect(silent.text).not.toBe(COPIED);
  });

  it("the kept file is gone", async () => {
    const { root, first } = await readOnce();
    fs.rmSync(onlyKept(root));
    expect((await runIn(root, CACHE)).text).toBe(first.text);
    expect(fs.readFileSync(onlyKept(root), "utf8")).toBe(first.text);
  });
});

describe("what stays in the cache", () => {
  it("is one file for each list of packs, whatever else changed", async () => {
    const { root, shop } = await readOnce();
    const [first] = keptIn(root);
    const read = (instanceName: string): Promise<Run> =>
      runIn(root, CACHE, [
        "express",
        `node={"instanceName":"${instanceName}"}`,
      ]);
    await read("orders");
    await read("carts");
    expect(keptIn(root)).toHaveLength(3);

    writeInto(shop, { "src/extra.ts": ROUTE });
    await runIn(root, CACHE);
    await read("orders");
    await read("carts");
    expect(keptIn(root)).toHaveLength(3);
    expect(keptIn(root)).not.toContain(first);
  });
});

describe("a read of the whole project", () => {
  it("reads a spec again and takes the code's summaries from the last read", async () => {
    const code = {
      kind: "extract",
      language: "typescript",
      project: "tsconfig.json",
      packs: ["express"],
    };
    const spec = { kind: "contract", from: "openapi", file: "orders.yaml" };
    const files = {
      "suss.json": json({ version: 1, read: [code, spec] }),
      "orders.yaml": specWith("/orders/{id}"),
    };
    const root = projectFor({ before: files, after: {} });
    const shop = path.join(root, "shop");
    setCacheDir(path.join(root, CACHE));
    const read = async (): Promise<string[]> => {
      const out = path.join(root, "summaries");
      const reads = await declaredReads(shop);
      const { failed } = await readProjectInto(shop, out, reads, {
        quiet: true,
      });
      expect(failed).toEqual([]);
      return fs
        .readdirSync(out)
        .filter((name) => !name.endsWith(".incomplete.json"))
        .map((name) => fs.readFileSync(path.join(out, name), "utf8"));
    };

    await read();
    fs.writeFileSync(onlyKept(root), COPIED);
    writeInto(shop, { "orders.yaml": specWith("/carts/{id}") });
    const [fromCode, fromSpec] = await read();
    expect(fromCode).toBe(COPIED);
    expect(fromSpec).toContain("/carts/");
  });
});

const specWith = (route: string): string => `openapi: 3.0.0
info: { title: shop, version: "1" }
paths:
  ${route}:
    get:
      responses:
        "200": { description: ok }
`;

describe("two runs that share a cache", () => {
  it("each get their own file when they read two folders", async () => {
    const root = projectFor({
      before: { "src/one/a.ts": ROUTE, "src/two/b.ts": ROUTE },
      after: {},
    });
    const read = (folder: string): Promise<Run> =>
      runIn(root, CACHE, undefined, { folder });
    const one = await read("src/one");
    const two = await read("src/two");
    expect(one.text).not.toBe(two.text);
    expect((await read("src/one")).text).toBe(one.text);
    expect((await read("src/two")).text).toBe(two.text);
  });

  it("each get their own file when they read two checkouts", async () => {
    const root = projectFor({ before: {}, after: {} });
    const second = secondWorktree(root, "second");
    const shop = await runIn(root, CACHE);
    gitIn(second, "commit", "-q", "--allow-empty", "-m", "second");
    const other = await runIn(root, CACHE, undefined, { checkout: "second" });
    expect(other.text).not.toBe(shop.text);
    expect((await runIn(root, CACHE)).text).toBe(shop.text);
  });
});

describe("a run that was stopped while it wrote", () => {
  it("leaves a part of a file that no run gives back", async () => {
    const { root, first } = await readOnce();
    const kept = onlyKept(root);
    const part = path.join(
      path.dirname(kept),
      `.${path.basename(kept)}.1.00000000.tmp`,
    );
    fs.renameSync(kept, part);
    fs.writeFileSync(part, "[\n");
    expect((await runIn(root, CACHE)).text).toBe(first.text);
    expect(keptIn(root)).toEqual([kept]);
  });
});

describe("another release of the command", () => {
  afterEach(() => {
    vi.doUnmock("./packageCode.js");
    vi.resetModules();
  });

  it("makes the file again", async () => {
    const root = projectFor({ before: {}, after: {} });
    const folder = path.join(root, CACHE);
    fs.mkdirSync(folder);
    const run: StoredRun = { id: "1", files: [], unitFiles: [], folder };
    const output = path.join(root, "out.json");

    const first = new FinishedFile(output);
    first.listener(root).written(run);
    first.write([]);
    const same = new FinishedFile(output);
    expect(same.listener(root).unchanged(run)).toBe(true);
    expect(same.givenBack).toBe(0);

    vi.resetModules();
    vi.doMock("./packageCode.js", () => ({
      packageCodeHash: () => "another release",
    }));
    const other = await import("./finishedFile.js");
    const later = new other.FinishedFile(output);
    expect(later.listener(root).unchanged(run)).toBe(false);
  });

  // The folder of the kept file has a hash of these files in its name.
  it.each(["typescript", "python", "ruby"])(
    "makes the file again with the %s adapter when it hides other values",
    (language) => {
      const adapter = import.meta.resolve(`@suss/adapter-${language}`);
      const rules = processCodeHasher
        .codeFiles(fileURLToPath(adapter))
        .map((file) => fs.readFileSync(file, "utf8"))
        .filter((code) => /function (?:isSecretName|hideSecrets)\(/.test(code));
      expect(rules.join("\n")).toContain("function isSecretName(");
      expect(rules.join("\n")).toContain("function hideSecrets(");
    },
  );
});
