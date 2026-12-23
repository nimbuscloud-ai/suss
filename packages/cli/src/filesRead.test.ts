/**
 * The files a run reports to whoever wants to watch them: the ones it read,
 * wherever they are, and the paths where an import looked and found nothing.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { extract } from "./extract.js";
import { KeptAdapters } from "./keptAdapters.js";
import { declaredReads, readProjectInto } from "./projectRead.js";

interface App {
  framework: string;
  files: Record<string, string>;
  /** What a run over `shop` reports, apart from what isn't there. */
  reads: string[];
  /** When the folder isn't there either, the run reports the folder, with a slash at the end. */
  missing: string[];
}

const APPS: Record<string, App> = {
  typescript: {
    framework: "express",
    files: {
      "shop/tsconfig.json": '{ "include": ["src"] }',
      "shop/src/app.ts": [
        'import express from "express";',
        'import { statusFor } from "../../shared/status";',
        'import { client } from "../../generated/client";',
        "const app = express();",
        'app.get("/orders", (req, res) => {',
        "  res.status(statusFor()).json(client());",
        "});",
      ].join("\n"),
      "shared/status.ts": "export const statusFor = () => 200;\n",
    },
    reads: ["shop/src/app.ts", "shared/status.ts"],
    missing: ["generated/"],
  },
  python: {
    framework: "fastapi",
    files: {
      "shop/app.py": [
        "from fastapi import FastAPI",
        "from status import status_for",
        "app = FastAPI()",
        '@app.get("/orders")',
        "def orders():",
        "    return status_for()",
      ].join("\n"),
      "shop/status.py": "def status_for():\n    return 200\n",
    },
    reads: ["shop/app.py", "shop/status.py"],
    missing: [],
  },
  ruby: {
    framework: "rails",
    files: {
      "shop/config/routes.rb":
        'Rails.application.routes.draw do\n  get "/orders", to: "orders#index"\nend\n',
      "shop/app/controllers/orders_controller.rb":
        "class OrdersController < ApplicationController\n  def index\n    head :ok\n  end\nend\n",
    },
    reads: [
      "shop/config/routes.rb",
      "shop/app/controllers/orders_controller.rb",
    ],
    missing: [],
  },
};

describe("the files a run reports", () => {
  let repo = "";
  const at = (name: string): string => path.join(repo, name);
  const write = (name: string, text: string): void => {
    fs.mkdirSync(path.dirname(at(name)), { recursive: true });
    fs.writeFileSync(at(name), text);
  };

  beforeEach(() => {
    repo = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "suss-files-read-")),
    );
  });

  afterEach(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it.each(Object.entries(APPS))(
    "are the same for %s when the cache serves the run",
    async (_language, app) => {
      for (const [name, text] of Object.entries(app.files)) {
        write(name, text);
      }
      const runs: string[][] = [];
      const run = () =>
        extract({
          dir: at("shop"),
          frameworks: [app.framework],
          output: at("out.json"),
          quiet: true,
          onFilesRead: (files) => runs.push([...files]),
        });
      await run();
      await run();

      expect(runs).toHaveLength(2);
      expect(runs[0]).toEqual(
        expect.arrayContaining([...app.reads, ...app.missing].map(at)),
      );
      expect(new Set(runs[1])).toEqual(new Set(runs[0]));
    },
    60_000,
  );

  it("include the spec of a contract, by the command that read it", async () => {
    write(
      "api.json",
      '{ "openapi": "3.0.0", "info": { "title": "Shop", "version": "1" }, "paths": {} }',
    );
    write(
      "shop/suss.json",
      JSON.stringify({
        version: 1,
        read: [{ kind: "contract", from: "openapi", file: "../api.json" }],
      }),
    );
    const kept = new KeptAdapters();
    const root = at("shop");
    await readProjectInto(root, at("out"), await declaredReads(root), { kept });

    expect(kept.filesRead.all()).toEqual([at("api.json")]);
  });
});
