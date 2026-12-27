/**
 * A check of a service that has a file suss throws an error on, in each
 * language. The file serves a route a client calls, so the summaries have
 * a call that no route serves. The adapters are wrapped to throw on that
 * file, as a bug in suss would, and otherwise run as they are.
 */

import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

const bug = vi.hoisted(() => ({
  on: false,
  /** The functions the TypeScript adapter says it threw an error on, with their paths under the project. */
  functions: [] as UnreadFunction[],
}));

vi.mock("@suss/adapter-typescript", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@suss/adapter-typescript")>();
  type Options = Parameters<typeof actual.createTypeScriptAdapter>[0];
  type Pack = Options["frameworks"][number];
  const throwsOnLegacy = (pack: Pack): Pack => ({
    ...pack,
    name: "legacy",
    requiresImport: ["acme-legacy"],
    discovery: pack.discovery.map((pattern) => ({
      ...pattern,
      requiresImport: [],
    })),
    get terminals(): Pack["terminals"] {
      const readingAFile = new Error().stack?.includes("extractFromSourceFile");
      if (bug.on && readingAFile === true) {
        throw new TypeError("cannot read this file");
      }
      return pack.terminals;
    },
  });
  return {
    ...actual,
    createTypeScriptAdapter: (options: Options) =>
      actual.createTypeScriptAdapter({
        ...options,
        frameworks: options.frameworks.flatMap((pack) =>
          pack.name === "express" ? [pack, throwsOnLegacy(pack)] : [pack],
        ),
        onRunUnread: (unread) =>
          options.onRunUnread?.({ ...unread, functionsUnread: bug.functions }),
      }),
  };
});

/** The parses a run keeps, which throw on a file with `legacy` in its name. */
const throwingOnLegacy = vi.hoisted(
  () =>
    <T extends { parse: (file: string, ...rest: never[]) => unknown }>(
      kept: T,
    ): T => {
      const parse = kept.parse.bind(kept);
      kept.parse = (file, ...rest) => {
        if (bug.on && file.includes("legacy")) {
          throw new TypeError("cannot read this file");
        }
        return parse(file, ...rest);
      };
      return kept;
    },
);

vi.mock("@suss/adapter-python", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@suss/adapter-python")>();
  type Options = Parameters<typeof actual.extractPythonProject>[0];
  return {
    ...actual,
    extractPythonProject: (options: Options) =>
      actual.extractPythonProject({
        ...options,
        keptParses: throwingOnLegacy(actual.keptPythonParses()),
      }),
  };
});

vi.mock("@suss/adapter-ruby", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@suss/adapter-ruby")>();
  type Options = Parameters<typeof actual.extractRubyProject>[0];
  return {
    ...actual,
    extractRubyProject: (options: Options) =>
      actual.extractRubyProject({
        ...options,
        keptParses: throwingOnLegacy(actual.keptRubyParses()),
      }),
  };
});

import {
  checkReport,
  edit,
  exitCodeOf,
  fastapiAndLambda,
  fixtureCopier,
  missingRouteReport,
  railsAndWorker,
  type SummaryCommand,
  typescript,
} from "./__fixtures__/missingRoute.js";

import type { UnreadFunction } from "@suss/extractor";

const copyOf = fixtureCopier("suss-skipped-file-");

/** A service whose client calls `/orders/{id}/summary`, and how to add the file that serves it. */
interface Service {
  fixture: string;
  addLegacy: (app: string) => void;
  commands: (app: string) => SummaryCommand[];
  /** How the report writes the file. */
  file: string;
  /** The reason each missing route it reports is low confidence. */
  reported: string[];
}

const couldBeIn = (file: string): string =>
  `suss didn't read ${file}, because suss threw an error on it: cannot read this file, and what this finding says is missing could be in it`;

/** Adds the Express file suss throws an error on, with one route on the orders router. */
function addLegacyRoute(app: string, route: string): void {
  fs.writeFileSync(
    path.join(app, "src", "legacy.ts"),
    [
      'import "acme-legacy";',
      'import type { Request, Response } from "express";',
      "",
      'import { ordersRouter } from "./orders";',
      "",
      `ordersRouter.get("${route}", (req: Request, res: Response) => {`,
      "  res.json({ total: 42 });",
      "});",
      "",
    ].join("\n"),
  );
}

const EXPRESS: Service = {
  fixture: "missing-route-express",
  addLegacy: (app) => addLegacyRoute(app, "/:id/summary"),
  commands: () => [{ argv: typescript("express", "fetch") }],
  file: "src/legacy.ts",
  // Following the router still finds the call that adds the route.
  reported: [],
};

const FASTAPI: Service = {
  fixture: "missing-route-fastapi",
  addLegacy: (app) => {
    fs.writeFileSync(
      path.join(app, "shop", "app", "legacy.py"),
      [
        "from app.main import app",
        "",
        "",
        '@app.get("/orders/{order_id}/summary")',
        "def summary(order_id: str):",
        '    return {"total": 42}',
        "",
      ].join("\n"),
    );
  },
  commands: fastapiAndLambda,
  file: "app/legacy.py",
  reported: [couldBeIn("app/legacy.py")],
};

const RAILS: Service = {
  fixture: "missing-route-rails",
  addLegacy: (app) => {
    fs.writeFileSync(
      path.join(app, "app", "controllers", "legacy_controller.rb"),
      [
        "class LegacyController < ApplicationController",
        "  def summary",
        "    render json: { total: 42 }",
        "  end",
        "end",
        "",
      ].join("\n"),
    );
    edit(
      path.join(app, "config", "routes.rb"),
      '  get "/orders/:id/totals", to: "orders#totals"',
      '  get "/orders/:id/totals", to: "orders#totals"\n  get "/orders/:id/summary", to: "legacy#summary"',
    );
  },
  commands: (app) => railsAndWorker(app),
  file: "app/controllers/legacy_controller.rb",
  // The routes file still says a controller serves the call.
  reported: [],
};

const SERVICES: Record<string, Service> = {
  "an Express": EXPRESS,
  "a FastAPI": FASTAPI,
  "a Rails": RAILS,
};

describe.each(Object.entries(SERVICES))(
  "a check of %s service with a file suss throws an error on",
  (_which, service) => {
    afterEach(() => {
      bug.on = false;
    });

    it("isn't sure about the call to the route that file serves, and lists the file", async () => {
      const app = copyOf(service.fixture, `${service.fixture}-skipped`);
      service.addLegacy(app);
      const read = await missingRouteReport(app, service.commands(app));
      expect(read).toEqual({ findings: [], notRead: [] });

      bug.on = true;
      const report = await missingRouteReport(app, service.commands(app));

      expect(report.notRead).toEqual([
        `${service.file}: the whole file, because suss threw an error on it: cannot read this file. This is a bug in suss, and worth reporting.`,
      ]);
      expect(report.findings.map(({ confidence }) => confidence)).toEqual(
        service.reported.map((reason) => ({ level: "low", reasons: [reason] })),
      );
    }, 120_000);

    it("ends an extract with --gaps strict, which doesn't go on without a file", async () => {
      const app = copyOf(service.fixture, `${service.fixture}-strict`);
      service.addLegacy(app);
      bug.on = true;
      const [extract] = service.commands(app) as [SummaryCommand];
      const out = path.join(app, "out.json");

      await expect(
        exitCodeOf(app, extract, out, "--gaps", "strict"),
      ).rejects.toThrow("cannot read this file");
      expect(fs.existsSync(out)).toBe(false);
    }, 120_000);
  },
);

describe("a check of an Express service with a route in a file suss throws an error on", () => {
  afterEach(() => {
    bug.on = false;
  });

  it("lists the call beside the line that adds its route", async () => {
    const app = copyOf(EXPRESS.fixture, "route-still-listed");
    addLegacyRoute(app, "/:id/summary");
    bug.on = true;

    const { findings, unchecked } = await checkReport(
      app,
      EXPRESS.commands(app),
    );

    expect(findings).toEqual([]);
    expect(unchecked.unreadRoutes).toMatchObject([
      {
        routes: [{ file: "src/legacy.ts", line: 6 }],
        calls: [{ call: "GET /api/orders/{id}/summary" }],
      },
    ]);
  }, 120_000);

  it("isn't sure about a call when the only route in there has another path", async () => {
    const app = copyOf(EXPRESS.fixture, "another-route");
    addLegacyRoute(app, "/:id/receipt");
    bug.on = true;

    const { findings } = await missingRouteReport(app, EXPRESS.commands(app));

    expect(findings.map(({ confidence }) => confidence)).toEqual([
      { level: "low", reasons: [couldBeIn("src/legacy.ts")] },
    ]);
  }, 120_000);
});

describe("a check of a service with a function suss threw an error on", () => {
  afterEach(() => {
    bug.functions = [];
  });

  const threwOnTotals = (app: string, missing: "body" | "calls") => {
    bug.functions = [
      {
        file: path.join(fs.realpathSync(app), "src", "orders.ts"),
        line: 6,
        name: "ordersRouter.get",
        missing,
        message: "Debug Failure.",
      },
    ];
  };

  it("lists the function, passes the extract, and stays sure about a route no file has", async () => {
    const app = copyOf(EXPRESS.fixture, "function-threw");
    threwOnTotals(app, "body");

    const report = await missingRouteReport(app, EXPRESS.commands(app));

    expect(report.notRead).toEqual([
      "src/orders.ts:6: what ordersRouter.get does, because suss threw an error on it: Debug Failure. This is a bug in suss, and worth reporting.",
    ]);
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]?.confidence?.level).not.toBe("low");
  }, 120_000);

  it("fails an extract with --gaps strict, though no summary has a gap for the calls it missed", async () => {
    const app = copyOf(EXPRESS.fixture, "function-threw-strict");
    const [extract] = EXPRESS.commands(app) as [SummaryCommand];
    const strictExit = () =>
      exitCodeOf(app, extract, path.join(app, "out.json"), "--gaps", "strict");
    expect(await strictExit()).toBe(0);

    threwOnTotals(app, "calls");

    expect(await strictExit()).toBe(1);
  }, 120_000);
});
