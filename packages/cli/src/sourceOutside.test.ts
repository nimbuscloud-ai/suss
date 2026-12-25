/**
 * A project whose only manifest is in a folder of its own, such as
 * `install/package.json` with the app in `src`, in each language. The
 * folder above is read as the project when its own files use a library
 * that manifest lists. Otherwise the source outside is listed as not read.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { checkDir } from "./check.js";
import { extract } from "./extract.js";
import { initJson } from "./initReports.js";
import { findInitTargets } from "./initTargets.js";
import { declaredReads, readProjectInto } from "./projectRead.js";
import { readSummaries } from "./summaryFile.js";
import { summaryFilesAmong, unreadRecordIn } from "./summaryFolder.js";

import type { UnreadPart } from "@suss/behavioral-ir";

let repo: string;
let previousExitCode: typeof process.exitCode;

beforeEach(() => {
  repo = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-source-outside-")),
  );
  previousExitCode = process.exitCode;
  process.exitCode = undefined;
  vi.spyOn(process.stderr, "write").mockReturnValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = previousExitCode;
  fs.rmSync(repo, { recursive: true, force: true });
});

/** What the reads wrote to stderr. */
const said = (): string =>
  vi
    .mocked(process.stderr.write)
    .mock.calls.map(([text]) => String(text))
    .join("");

function write(files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(repo, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}

interface Read {
  /** Each route as `GET /orders src/server.js`, once for every time a read found it. */
  routes: string[];
  /** The operations a check calls unimplemented. */
  unimplemented: string[];
  /** The calls it reports as going to a route that isn't there. */
  missingRoutes: string[];
  /** The calls it lists as not judged, each with the reason. */
  uncheckedCalls: string[];
  contracts: unknown[];
  notes: string[];
  unread: UnreadPart[];
}

const NOTHING_REPORTED = {
  unimplemented: [],
  missingRoutes: [],
  uncheckedCalls: [],
  contracts: [],
  notes: [],
  unread: [],
};

interface ReportedFinding {
  kind: string;
  boundary: { semantics: { method: string; path: string } };
}

/** What a bare `suss check` reads and says. */
async function checked(): Promise<Read> {
  const out = path.join(repo, ".suss");
  fs.mkdirSync(out, { recursive: true });
  await readProjectInto(repo, out, await declaredReads(repo), { quiet: true });

  const summaries = summaryFilesAmong(fs.readdirSync(out)).flatMap((file) =>
    readSummaries(path.join(out, file)),
  );
  const report = path.join(repo, "report.json");
  checkDir({ dir: out, allowEmpty: true, json: true, output: report });
  const { findings, unchecked, run } = JSON.parse(
    fs.readFileSync(report, "utf8"),
  );
  const reported = (kind: string): string[] =>
    (findings as ReportedFinding[])
      .filter((finding) => finding.kind === kind)
      .map(({ boundary: { semantics } }) =>
        [semantics.method, semantics.path].join(" "),
      );
  return {
    routes: summaries
      .filter((summary) => summary.kind === "handler")
      .filter((summary) => /\.(js|ts|py|rb)$/.test(summary.location.file))
      .flatMap((summary) => {
        const semantics = summary.identity.boundaryBinding?.semantics;
        return semantics?.name === "rest"
          ? [`${semantics.method} ${semantics.path} ${summary.location.file}`]
          : [];
      })
      .sort(),
    unimplemented: reported("contractOperationUnimplemented"),
    missingRoutes: reported("restMethodOnUnknownPath"),
    uncheckedCalls: (
      (unchecked?.routes ?? []) as Array<{ call: string; reason: string }>
    ).map(({ call, reason }) => `${call}: ${reason}`),
    contracts: unchecked?.contracts ?? [],
    notes: ((run ?? []) as Array<{ kind: string; description: string }>)
      .filter((note) => note.kind === "contractUnpaired")
      .map((note) => note.description),
    unread: unreadRecordIn(out).filter(
      (part) => part.kind === "sourceOutsideProjects",
    ),
  };
}

const spec = (...paths: string[]): string =>
  JSON.stringify({
    openapi: "3.0.0",
    info: { title: "Shop", version: "1" },
    paths: Object.fromEntries(
      paths.map((one) => [
        one,
        { get: { responses: { "200": { description: "ok" } } } },
      ]),
    ),
  });

const expressRoutes = (...paths: string[]): string =>
  [
    'const express = require("express");',
    "const app = express();",
    ...paths.map(
      (one) =>
        `app.get("${one}", (req, res) => res.status(200).json({ ok: true }));`,
    ),
    "app.listen(3000);",
    "",
  ].join("\n");

const fastapiRoutes = (...paths: string[]): string =>
  [
    "from fastapi import FastAPI",
    "",
    "app = FastAPI()",
    ...paths.flatMap((one) => [
      "",
      "",
      `@app.get("${one}")`,
      `def ${one.slice(1)}():`,
      "    return []",
    ]),
    "",
  ].join("\n");

const controller = (name: string): string =>
  `class ${name}Controller < ApplicationController\n  def index\n    render json: [], status: :ok\n  end\nend\n`;
const APPLICATION_CONTROLLER =
  "class ApplicationController < ActionController::API\nend\n";
const RAILS_ROUTES = `Rails.application.routes.draw do
  get "/orders", to: "orders#index"
  get "/customers", to: "customers#index"
end
`;

const EXPRESS_MANIFEST = JSON.stringify({
  name: "shop",
  dependencies: { express: "^4.18.0" },
});

/** The app outside the folder with the manifest, and a second server inside it. */
const EXPRESS_PROJECT = {
  "openapi.json": spec("/orders", "/customers", "/install"),
  "install/package.json": EXPRESS_MANIFEST,
  "install/web.js": expressRoutes("/install"),
  "src/server.js": expressRoutes("/orders", "/customers"),
  "src/stock.js":
    'const fs = require("node:fs");\n\nexports.stock = () => JSON.parse(fs.readFileSync("stock.json", "utf8"));\n',
};

describe("a project whose manifest is in a folder below its source", () => {
  it("reads the source of both once in TypeScript and JavaScript", async () => {
    write(EXPRESS_PROJECT);

    const read = await checked();

    expect(read).toEqual({
      routes: [
        "GET /customers src/server.js",
        "GET /install install/web.js",
        "GET /orders src/server.js",
      ],
      ...NOTHING_REPORTED,
    });
  }, 120_000);

  it("reads the source of both once in Python", async () => {
    write({
      "openapi.json": spec("/orders", "/customers", "/install"),
      "install/requirements.txt": "fastapi==0.115.0\n",
      "install/web.py": fastapiRoutes("/install"),
      "shop/server.py": fastapiRoutes("/orders", "/customers"),
      "shop/stock.py": "def stock():\n    return 3\n",
    });

    const read = await checked();

    expect(read).toEqual({
      routes: [
        "GET /customers shop/server.py",
        "GET /install install/web.py",
        "GET /orders shop/server.py",
      ],
      ...NOTHING_REPORTED,
    });
    expect(said()).not.toContain("did not read as one");
  }, 120_000);

  it("reads the source of both once in Ruby", async () => {
    write({
      "openapi.json": spec("/orders", "/customers"),
      "install/Gemfile":
        'source "https://rubygems.org"\ngem "rails", "~> 7.1"\n',
      "install/Gemfile.lock":
        "GEM\n  remote: https://rubygems.org/\n  specs:\n    rails (7.1.3)\n\nPLATFORMS\n  ruby\n\nDEPENDENCIES\n  rails (~> 7.1)\n",
      "install/ready.rb": "def ready\n  true\nend\n",
      "config/application.rb":
        'require "rails/all"\n\nmodule Shop\n  class Application < Rails::Application\n  end\nend\n',
      "config/routes.rb": RAILS_ROUTES,
      "app/controllers/application_controller.rb": APPLICATION_CONTROLLER,
      "app/controllers/orders_controller.rb": controller("Orders"),
      "app/controllers/customers_controller.rb": controller("Customers"),
    });

    const read = await checked();

    expect(read).toEqual({
      routes: [
        "GET /customers app/controllers/customers_controller.rb",
        "GET /orders app/controllers/orders_controller.rb",
      ],
      ...NOTHING_REPORTED,
    });
    expect(said()).not.toContain("did not read as one");
  }, 120_000);

  it("still warns about two Python services that `suss extract` reads as one", async () => {
    write({
      "orders/requirements.txt": "fastapi==0.115.0\n",
      "orders/server.py": fastapiRoutes("/orders"),
      "refunds/requirements.txt": "fastapi==0.115.0\n",
      "refunds/server.py": fastapiRoutes("/refunds"),
    });

    await extract({
      dir: repo,
      frameworks: ["fastapi"],
      noCache: true,
      output: path.join(repo, "code.json"),
    });

    expect(said()).toContain(
      "did not read as one: orders/requirements.txt, refunds/requirements.txt",
    );
  }, 120_000);

  it("says which manifest led to each pack, and lists the project once", async () => {
    write(EXPRESS_PROJECT);

    const targets = await findInitTargets(repo);

    expect(targets.map((target) => target.directory)).toEqual(["."]);
    expect(
      targets[0]?.report.suggestions.map(({ name, because }) => ({
        name,
        because,
      })),
    ).toContainEqual({
      name: "express",
      because: expect.stringContaining("install/package.json"),
    });
  });

  it("still reports an operation nothing implements once the whole project is read", async () => {
    write({ ...EXPRESS_PROJECT, "openapi.json": spec("/orders", "/refunds") });

    const read = await checked();

    expect(read.unimplemented).toEqual(["GET /refunds"]);
    expect(read.contracts).toEqual([]);
  }, 120_000);
});

/** Two services with a manifest each, and less code beside them than in them. */
const TWO_SERVICES = {
  "openapi.json": spec("/orders", "/customers"),
  "orders/package.json": EXPRESS_MANIFEST,
  "orders/server.js": expressRoutes("/orders"),
  "orders/stock.js": "exports.stock = () => 3;\n",
  "refunds/package.json": EXPRESS_MANIFEST,
  "refunds/server.js": expressRoutes("/refunds"),
  "refunds/stock.js": "exports.stock = () => 3;\n",
};

describe("source beside folders that are projects of their own", () => {
  it("leaves each service its own read, and lists the operations the code beside them may serve", async () => {
    write({ ...TWO_SERVICES, "shared/server.js": expressRoutes("/customers") });

    const read = await checked();

    expect(read.routes).toEqual([
      "GET /orders server.js",
      "GET /refunds server.js",
    ]);
    expect(read.unimplemented).toEqual([]);
    expect(read.contracts).toEqual([
      expect.objectContaining({
        operations: 1,
        reason: "serverNotRead",
        notRead: ["shared/server.js, which the express pack would read"],
      }),
    ]);
    expect(read.notes).toEqual([
      "openapi.json declares 1 operation that suss didn't find any code for, and suss didn't read shared/server.js, which the express pack would read. It may be served there, so it isn't reported as unimplemented.",
    ]);
    expect(read.unread).toEqual([
      expect.objectContaining({
        directory: ".",
        projects: ["orders", "refunds"],
        count: 1,
        example: "shared/server.js",
        serves: { pack: "express", file: "shared/server.js" },
      }),
    ]);
  }, 120_000);

  it("isn't the project because it has more files than the one small folder that lists its library", async () => {
    write({
      "hooks/package.json": EXPRESS_MANIFEST,
      "hooks/server.js": expressRoutes("/hooks"),
      "web/package.json": "{}",
      "web/one.js": "exports.one = 1;\n",
      "web/two.js": "exports.two = 2;\n",
      "jobs/server.js": expressRoutes("/orders"),
      "jobs/seed.js": "console.log('seeded');\n",
    });

    const [atRoot, ...others] = await findInitTargets(repo);

    expect(others.map((target) => target.directory)).toEqual(["hooks"]);
    expect(atRoot?.report.suggestions).toEqual([]);
    expect(atRoot?.report.sourceOutside).toEqual([
      expect.objectContaining({
        projects: ["hooks", "web"],
        count: 2,
        example: "jobs/server.js",
      }),
    ]);
  });

  it("is in the JSON of `suss init` only when no command reads it", async () => {
    const outsideIn = async (files: Record<string, string>) => {
      write(files);
      const { projects } = initJson(repo, await findInitTargets(repo), []);
      return (projects as Array<Record<string, unknown>>).flatMap(
        (project) => project.sourceOutside ?? [],
      );
    };

    const asTheProject = await outsideIn(EXPRESS_PROJECT);
    const besideMoreSource = await outsideIn(TWO_SERVICES);

    expect(asTheProject).toEqual([]);
    expect(besideMoreSource).toEqual([
      expect.objectContaining({
        projects: ["install", "orders", "refunds"],
        example: "src/server.js",
      }),
    ]);
  });

  const browserFiles = Object.fromEntries(
    Array.from({ length: 41 }, (_, at) => [
      `themes/page${at}.js`,
      "document.title = 'Shop';\n",
    ]),
  );

  it.each([
    [
      "a script for the docs",
      { "docs/docs.js": "window.search = () => {};\n" },
    ],
    ["files for the browser", browserFiles],
  ])(
    "still reports an unimplemented operation beside %s",
    async (_, files) => {
      write({ ...TWO_SERVICES, ...files });

      const read = await checked();

      expect(read.unimplemented).toEqual(["GET /customers"]);
      expect(read.contracts).toEqual([]);
    },
    120_000,
  );

  it("lists the source left out by a suss.json that reads the subfolder alone", async () => {
    write({
      ...EXPRESS_PROJECT,
      "install/web.js": expressRoutes("/orders"),
      "suss.json": JSON.stringify({
        version: 1,
        read: [
          {
            kind: "extract",
            language: "typescript",
            dir: "install",
            packs: ["express"],
          },
          { kind: "contract", from: "openapi", file: "openapi.json" },
        ],
      }),
    });

    const read = await checked();

    expect(read.routes).toEqual(["GET /orders web.js"]);
    expect(read.unimplemented).toEqual([]);
    expect(read.contracts).toEqual([
      expect.objectContaining({ operations: 2, reason: "serverNotRead" }),
    ]);
  }, 120_000);
});

describe("an app that goes into a call suss can't follow", () => {
  const spec3 = spec("/orders", "/admin/users", "/refunds");

  it("has its missing operations listed with the call in JavaScript", async () => {
    write({
      "openapi.json": spec3,
      "package.json": EXPRESS_MANIFEST,
      "src/server.js": `${expressRoutes("/orders")}
const setups = { pages: require("./pages") };
setups[process.env.SETUP](app);
setups[process.env.EXTRA](app);
require(process.env.PLUGIN)(app);
`,
      "src/pages.js":
        'module.exports = (app) => app.get("/refunds", (req, res) => res.status(200).json([]));\n',
    });

    const read = await checked();

    expect(read.unimplemented).toEqual([]);
    expect(read.notes).toEqual([
      "openapi.json declares 2 operations that suss didn't find any code for, and suss couldn't follow `setups[process.env.SETUP]` at src/server.js:7, which may add routes. There are 2 others like it. They may be served there, so they aren't reported as unimplemented.",
    ]);
  }, 120_000);

  it("has only the operations under the path it's mounted at listed in Python", async () => {
    write({
      "openapi.json": spec3,
      "requirements.txt": "fastapi==0.115.0\n",
      "shop/server.py": `${fastapiRoutes("/orders")}
import plugins

for plugin in plugins.enabled():
    app.include_router(plugin.router, prefix="/admin")
`,
      "shop/plugins.py":
        "from registry import load\n\n\ndef enabled():\n    return load()\n",
    });

    const read = await checked();

    expect(read.unimplemented).toEqual(["GET /refunds"]);
    expect(read.contracts).toEqual([
      expect.objectContaining({
        operations: 1,
        reason: "routerNotFollowed",
        notRead: [
          "`include_router` at shop/server.py, which may add routes under /admin",
        ],
      }),
    ]);
  }, 120_000);
});

describe("a server a tsconfig leaves out", () => {
  const LEFT_OUT = {
    "openapi.json": spec("/orders", "/customers"),
    "package.json": EXPRESS_MANIFEST,
    "tsconfig.json": "{}",
    "src/orders.ts":
      'import express from "express";\n\nconst app = express();\napp.get("/orders", (_req, res) => { res.status(200).json([]); });\n',
  };

  it("doesn't have its operations called unimplemented", async () => {
    write({ ...LEFT_OUT, "legacy/server.js": expressRoutes("/customers") });

    const read = await checked();

    expect(read.routes).toEqual(["GET /orders src/orders.ts"]);
    expect(read.unimplemented).toEqual([]);
    expect(read.contracts).toEqual([
      expect.objectContaining({
        operations: 1,
        reason: "serverNotRead",
        notRead: ["legacy/server.js, which the express pack would read"],
      }),
    ]);
  }, 120_000);

  it("leaves a finding alone when the files left out don't serve requests", async () => {
    write({ ...LEFT_OUT, "scripts/build.js": "exports.build = () => {};\n" });

    const read = await checked();

    expect(read.unimplemented).toEqual(["GET /customers"]);
    expect(read.contracts).toEqual([]);
  }, 120_000);

  // A call to an operation in the document pairs with the document, so it leaves that one out.
  const MENU = {
    "openapi.json": spec("/orders"),
    "src/menu.ts":
      'export async function menu() {\n  const res = await fetch("/customers");\n  return res.ok ? res.json() : null;\n}\n',
  };

  it("doesn't have a call to one of its routes reported as going nowhere", async () => {
    write({
      ...LEFT_OUT,
      ...MENU,
      "legacy/server.js": expressRoutes("/customers"),
    });

    const read = await checked();

    expect(read.missingRoutes).toEqual([]);
    expect(read.uncheckedCalls).toEqual([
      "GET /customers: none of the routes suss read takes it, and suss didn't read legacy/server.js, which the express pack would read, so the route may be there",
    ]);
  }, 120_000);

  it("doesn't hide a call to a route that's missing when no other server was left out", async () => {
    write({
      ...LEFT_OUT,
      ...MENU,
      "scripts/build.js": "exports.build = () => {};\n",
    });

    const read = await checked();

    expect(read.missingRoutes).toEqual(["GET /customers"]);
    expect(read.uncheckedCalls).toEqual([]);
  }, 120_000);

  it("is in the record of a run of `suss extract` too", async () => {
    write({ ...LEFT_OUT, "legacy/server.js": expressRoutes("/customers") });
    const out = path.join(repo, "summaries");
    fs.mkdirSync(out);

    await extract({
      dir: repo,
      frameworks: ["express"],
      noCache: true,
      output: path.join(out, "code.json"),
    });

    expect(
      unreadRecordIn(out).filter((part) => part.kind === "javascriptLeftOut"),
    ).toEqual([
      expect.objectContaining({
        serves: { pack: "express", file: "legacy/server.js" },
      }),
    ]);
  }, 120_000);
});
