import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { restBinding } from "@suss/behavioral-ir";
import { forgetBaseReads } from "@suss/cli";

import { Project } from "./project.js";
import {
  askTool,
  attempt,
  checkTool,
  inspectTool,
  statusTool,
} from "./tools.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

/** The text a tool wrote, out of the several shapes a result allows. */
function textOf(result: { content: Array<{ type: string }> }): string {
  return result.content
    .map((part) => ("text" in part ? String(part.text) : ""))
    .join("");
}

const tempDirs: string[] = [];
const openProjects: Project[] = [];

afterEach(() => {
  for (const project of openProjects.splice(0)) {
    project.close();
  }
  forgetBaseReads();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/**
 * A Rails app whose database nothing in it settles, so the activerecord
 * pack reads nothing and the extract leaves a note saying so.
 */
function railsAppWithoutItsDatabase(prefix: string): string {
  const root = makeTempDir(prefix);
  const files: Record<string, string> = {
    "Gemfile.lock":
      "GEM\n  remote: https://rubygems.org/\n  specs:\n    rails (7.1.0)\n\nDEPENDENCIES\n  rails\n",
    "config/routes.rb":
      "Rails.application.routes.draw do\n  get '/widgets', to: 'widgets#index'\nend\n",
    "app/models/widget.rb": "class Widget < ApplicationRecord\nend\n",
    "app/controllers/widgets_controller.rb":
      "class WidgetsController < ApplicationController\n  def index\n    render json: Widget.all\n  end\nend\n",
  };
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  return root;
}

/** A project with more boundaries than one answer shows. */
function manyRoutes(root: string, count: number): void {
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
      },
      include: ["src"],
    }),
  );
  fs.writeFileSync(
    path.join(root, "src/app.ts"),
    [
      'import express from "express";',
      "const app = express();",
      ...Array.from({ length: count }, (_unused, index) =>
        [
          `app.get("/thing${index}", (req, res) => {`,
          `  res.status(200).json({ index: ${index} });`,
          "});",
        ].join("\n"),
      ),
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(root, "suss.json"),
    JSON.stringify({
      version: 1,
      read: [
        {
          kind: "extract",
          language: "typescript",
          project: "tsconfig.json",
          packs: ["express"],
        },
      ],
    }),
  );
}

/** A handler or client summary on one HTTP route. */
function routeSummary(
  kind: "handler" | "client",
  file: string,
  name: string,
  routePath: string,
): BehavioralSummary {
  return {
    kind,
    location: {
      file,
      range: { start: 1, end: 10 },
      exportName: name,
    },
    identity: {
      name,
      exportPath: [name],
      boundaryBinding: restBinding({
        transport: "http",
        recognition: kind === "handler" ? "express" : "fetch",
        method: "GET",
        path: routePath,
      }),
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

/** A handler for `GET /users` in the named service's source tree. */
function routeServedBy(service: string): BehavioralSummary {
  return routeSummary(
    "handler",
    `${service}/src/users.ts`,
    "listUsers",
    "/users",
  );
}

async function projectWith(count: number): Promise<Project> {
  const root = makeTempDir("suss-tools-");
  manyRoutes(root, count);
  const project = new Project({ root, watch: false });
  openProjects.push(project);
  await project.start();
  return project;
}

describe("the tools, on a project bigger than one answer", () => {
  it("cuts each boundary list and keeps the totals", async () => {
    const project = await projectWith(150);
    const result = await inspectTool(project);
    const payload = result.structuredContent as {
      providerOnly: string[];
      counts: { providerOnly: number };
      note?: string;
    };

    expect(payload.providerOnly).toHaveLength(20);
    expect(payload.counts.providerOnly).toBe(150);
    expect(payload.note).toContain("counts has the totals");

    project.close();
  }, 60_000);

  it("says nothing was omitted when everything fits", async () => {
    const project = await projectWith(2);
    const result = await inspectTool(project);
    const payload = result.structuredContent as { note?: string };

    expect(payload.note).toBeUndefined();

    project.close();
  }, 60_000);

  it("lists each boundary once when multiple callers or providers share a key", async () => {
    const summaryDir = makeTempDir("suss-tools-dedupe-");
    fs.writeFileSync(
      path.join(summaryDir, "api.json"),
      JSON.stringify([
        routeSummary("handler", "api/orders.ts", "listOrders", "/orders"),
        routeSummary("handler", "api/health.ts", "health", "/health"),
        routeServedBy("accounts"),
      ]),
    );
    fs.writeFileSync(
      path.join(summaryDir, "billing.json"),
      JSON.stringify([routeServedBy("billing")]),
    );
    fs.writeFileSync(
      path.join(summaryDir, "web.json"),
      JSON.stringify([
        routeSummary("client", "web/a.ts", "loadOrdersA", "/orders"),
        routeSummary("client", "web/b.ts", "loadOrdersB", "/orders"),
        routeSummary("client", "web/c.ts", "loadOrdersC", "/orders"),
        routeSummary("client", "web/health.ts", "checkHealth", "/health"),
        routeSummary("client", "web/billA.ts", "loadBillingA", "/billing"),
        routeSummary("client", "web/billB.ts", "loadBillingB", "/billing"),
        routeSummary("client", "web/reports.ts", "loadReports", "/reports"),
      ]),
    );
    const project = {
      summaryDir,
      settled: async () => undefined,
    } as unknown as Project;

    const result = await inspectTool(project);
    const payload = result.structuredContent as {
      paired: string[];
      providerOnly: string[];
      consumerOnly: string[];
      counts: { paired: number; providerOnly: number; consumerOnly: number };
    };

    expect(payload.paired).toEqual(["GET /orders", "GET /health"]);
    expect(payload.providerOnly).toEqual(["GET /users"]);
    expect(payload.consumerOnly).toEqual(["GET /billing", "GET /reports"]);
    expect(payload.counts).toEqual({
      paired: 2,
      providerOnly: 1,
      consumerOnly: 2,
    });
  });

  it("counts findings by kind alongside the ones it shows", async () => {
    const project = await projectWith(2);
    const result = await checkTool(project, {});
    const payload = result.structuredContent as {
      findingCounts: Record<string, number>;
      total: number;
    };

    expect(payload.findingCounts).toBeDefined();
    expect(typeof payload.total).toBe("number");

    project.close();
  }, 60_000);

  it("lists a boundary two summaries files both provide", async () => {
    const summaryDir = makeTempDir("suss-tools-");
    for (const service of ["accounts", "billing"]) {
      fs.writeFileSync(
        path.join(summaryDir, `${service}.json`),
        JSON.stringify([routeServedBy(service)]),
      );
    }
    const project = {
      summaryDir,
      settled: async () => undefined,
      hasBuilt: () => false,
    } as unknown as Project;

    const result = await checkTool(project, {});
    const payload = result.structuredContent as {
      collisions?: Array<{ key: string; files: string[]; services: string[] }>;
    };

    expect(payload.collisions).toEqual([
      {
        key: "GET /users",
        files: ["accounts.json", "billing.json"],
        services: [],
      },
    ]);
  });

  it("reports on one boundary when given one", async () => {
    const project = await projectWith(2);
    const result = await checkTool(project, { boundary: "GET /thing0" });
    const payload = result.structuredContent as { matched: boolean };

    expect(payload.matched).toBe(true);

    project.close();
  }, 60_000);

  it("answers about a boundary the project has", async () => {
    const project = await projectWith(2);
    const result = await askTool(project, {
      question: "what can I project from GET /thing0",
    });
    const answer = result.structuredContent as { found: boolean };

    expect(answer.found).toBe(true);

    project.close();
  }, 60_000);

  it("caps a long answer at 20 by default and says how to see more", async () => {
    const project = await projectWith(150);
    const result = await askTool(project, {
      question: "what does src/app.ts provide",
    });
    const answer = result.structuredContent as {
      items: unknown[];
      omitted?: number;
      note?: string;
    };

    expect(answer.items).toHaveLength(20);
    expect(answer.omitted).toBe(130);
    expect(answer.note).toContain("Pass a larger limit to see more.");

    project.close();
  }, 60_000);

  it("honors a limit passed with the question", async () => {
    const project = await projectWith(150);
    const result = await askTool(project, {
      question: "what does src/app.ts provide",
      limit: 50,
    });
    const answer = result.structuredContent as {
      items: unknown[];
      omitted?: number;
    };

    expect(answer.items).toHaveLength(50);
    expect(answer.omitted).toBe(100);

    project.close();
  }, 60_000);

  it("shows everything and omits nothing when the limit covers the list", async () => {
    const project = await projectWith(150);
    const result = await askTool(project, {
      question: "what does src/app.ts provide",
      limit: 150,
    });
    const answer = result.structuredContent as {
      items: unknown[];
      omitted?: number;
    };

    expect(answer.items).toHaveLength(150);
    expect(answer.omitted).toBeUndefined();

    project.close();
  }, 60_000);

  it("answers a second question without reading the summaries again", async () => {
    const project = await projectWith(2);
    await askTool(project, { question: "what can I project from GET /thing0" });

    const read = vi.spyOn(fs, "readFileSync");
    const result = await askTool(project, {
      question: "what does src/app.ts reach",
    });
    const answer = result.structuredContent as { found: boolean };
    const reads = read.mock.calls.filter(([file]) =>
      String(file).startsWith(project.summaryDir),
    );
    read.mockRestore();

    expect(answer.found).toBe(true);
    expect(reads).toHaveLength(0);

    project.close();
  }, 60_000);

  it("says how a helper is used, through the same tool", async () => {
    const project = await projectWith(0);
    fs.writeFileSync(
      path.join(project.root, "src/store.ts"),
      [
        "export function lookup(key: string) {",
        "  return process.env[key];",
        "}",
      ].join("\n"),
    );
    fs.writeFileSync(
      path.join(project.root, "src/app.ts"),
      [
        'import express from "express";',
        'import { lookup } from "./store";',
        "const app = express();",
        'app.get("/a", (req, res) => { res.json({ a: lookup("A_FLAG") }); });',
        'app.get("/b", (req, res) => { res.json({ b: lookup("B_FLAG") }); });',
      ].join("\n"),
    );
    await project.start();

    const result = await askTool(project, { question: "how is lookup used" });
    const answer = result.structuredContent as {
      found: boolean;
      shape: string;
      items: Array<{ kind: string; reachedBy?: Array<{ boundary: string }> }>;
      construct: { calls: number };
    };

    expect(answer.found).toBe(true);
    expect(answer.shape).toBe("usedBy");
    expect(answer.construct.calls).toBe(2);
    const reached = answer.items
      .filter((item) => item.kind === "caller")
      .flatMap((item) => (item.reachedBy ?? []).map((entry) => entry.boundary));
    expect(reached.sort()).toEqual(["GET /a", "GET /b"]);

    project.close();
  }, 60_000);

  it("lists a failed extract entry in the status text", () => {
    const project = {
      root: "/nowhere",
      lastBuild: () => ({
        configured: true,
        summaryDir: "/nowhere/.suss",
        ran: ["extract tsconfig.json"],
        failed: ["contract openapi.yaml: unreadable"],
        unread: [],
      }),
      building: () => false,
      foldersNotWatched: () => [],
    } as unknown as Project;

    const text = textOf(statusTool(project));
    expect(text).toContain("ran: extract tsconfig.json");
    expect(text).toContain("failed: contract openapi.yaml: unreadable");
    expect(text).not.toContain("Not read");
  });

  it("says which folders the machine won't watch, and leaves out the list of files", () => {
    const project = {
      root: "/repo/shop",
      lastBuild: () => ({
        configured: true,
        summaryDir: "/repo/shop/.suss",
        ran: ["extract tsconfig.json"],
        failed: [],
        unread: [],
        filesOutside: ["/repo/ui/src/button.ts", "/repo/api/src/orders.ts"],
      }),
      building: () => false,
      foldersNotWatched: () => ["/repo/ui/src", "/repo/api/src"],
    } as unknown as Project;

    const result = statusTool(project);
    expect(textOf(result)).toContain(
      "2 of the folders outside the project that the last build read from, such as /repo/ui/src.",
    );
    expect(result.structuredContent).toMatchObject({
      foldersNotWatched: ["/repo/ui/src", "/repo/api/src"],
    });
    expect(result.structuredContent).not.toHaveProperty("filesOutside");
  });

  it("lists what the build didn't read, from the notes the reads wrote", async () => {
    const root = railsAppWithoutItsDatabase("suss-tools-health-");
    const project = new Project({ root, watch: false });
    openProjects.push(project);
    await project.start();

    const result = statusTool(project);
    const lines = textOf(result).split("\n");
    const listed = lines.slice(lines.indexOf("Not read (1):"));
    expect(listed).toEqual([
      "Not read (1):",
      '  the project root: what the activerecord pack would read, because its storageSystem option isn\'t set. Write a JSON file such as {"storageSystem":"postgresql"}, pass it to the extract as -f activerecord=<config.json>, and read the project again.',
    ]);
    const payload = result.structuredContent as { unread: string[] };
    expect(payload.unread).toEqual([listed[1]?.trim()]);
  }, 60_000);

  it("says in suss_ask's needs which pack read nothing for want of an option", async () => {
    const root = railsAppWithoutItsDatabase("suss-tools-ask-config-");
    const project = new Project({ root, watch: false });
    openProjects.push(project);
    await project.start();

    const result = await askTool(project, {
      question: "what writes postgresql:widgets",
    });
    const answer = result.structuredContent as {
      found: boolean;
      needs: string[];
    };

    expect(answer.found).toBe(false);
    expect(answer.needs).toEqual([
      'The activerecord pack didn\'t read anything, because storageSystem is not set, so whatever it reads is missing here. Write a JSON file such as {"storageSystem":"postgresql"}, pass it to the extract as -f activerecord=<config.json>, then ask again.',
    ]);
  }, 60_000);

  it("says only that a build is in flight when the first one has not finished", () => {
    const project = {
      root: "/nowhere",
      lastBuild: () => ({
        configured: false,
        summaryDir: "/nowhere/.suss",
        ran: [],
        failed: [],
        unread: [],
      }),
      building: () => true,
      hasBuilt: () => false,
      foldersNotWatched: () => [],
    } as unknown as Project;

    const result = statusTool(project);
    const text = textOf(result);
    expect(text).toBe("Building: the first extract has not finished yet.");
    const payload = result.structuredContent as { building: boolean };
    expect(payload.building).toBe(true);
  });

  it("shows the last report ahead of a rebuild in flight, and says rebuilding rather than building", () => {
    const project = {
      root: "/nowhere",
      lastBuild: () => ({
        configured: true,
        summaryDir: "/nowhere/.suss",
        ran: ["extract tsconfig.json"],
        failed: [],
        unread: [],
      }),
      building: () => true,
      hasBuilt: () => true,
      foldersNotWatched: () => [],
    } as unknown as Project;

    const result = statusTool(project);
    const text = textOf(result);
    expect(
      text.startsWith(
        "Rebuilding: a source file changed and the extract is running again.",
      ),
    ).toBe(true);
    expect(text).not.toContain("the first extract has not finished yet");
    expect(text).toContain("ran: extract tsconfig.json");
    const payload = result.structuredContent as { building: boolean };
    expect(payload.building).toBe(true);
  });

  it("says a project with nothing set up will answer nothing", async () => {
    const root = makeTempDir("suss-tools-bare-");
    const project = new Project({ root, watch: false });
    openProjects.push(project);
    await project.start();

    const text = textOf(statusTool(project));
    expect(text).toContain("that matches a pack");
    expect(text).toContain("suss init");
  });

  it("says in the check result whether the project has source no pack matched or none suss reads", async () => {
    const root = makeTempDir("suss-tools-empty-");
    fs.writeFileSync(path.join(root, "orders.sql"), "select 1\n");
    const project = new Project({ root, watch: false });
    openProjects.push(project);
    await project.start();

    const uncovered = (await checkTool(project, {})).structuredContent as {
      run: Array<{ kind: string }>;
    };
    expect(uncovered.run.map((one) => one.kind)).toEqual(["notCovered"]);

    fs.writeFileSync(path.join(root, "tool.js"), "module.exports = 1;\n");
    const unmatched = (await checkTool(project, {})).structuredContent as {
      run: Array<{ kind: string }>;
    };
    expect(unmatched.run.map((one) => one.kind)).toEqual(["noPackMatched"]);
  });

  it("says it picked the packs itself when the project has no suss.json", async () => {
    const root = makeTempDir("suss-tools-detect-");
    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ name: "detected", private: true }),
    );
    fs.writeFileSync(path.join(root, "tsconfig.json"), "{}");
    fs.writeFileSync(
      path.join(root, "client.ts"),
      'export const ping = () => fetch("/ping");\n',
    );
    const project = new Project({ root, watch: false });
    openProjects.push(project);
    const report = await project.start();

    expect(report.configured).toBe(false);
    expect(report.ran.some((one) => one.includes("-f fetch"))).toBe(true);
    const text = textOf(statusTool(project));
    expect(text).toContain("what `suss init` would pick");
    expect(text).toContain("ran: suss extract");
  }, 60_000);

  it("answers a second question identically with parsed files dropped under 4 GB, including after an edit", async () => {
    const root = makeTempDir("suss-tools-low-mem-");
    manyRoutes(root, 2);

    const low = new Project({ root, watch: false, memoryMb: 4096 });
    const high = new Project({ root, watch: false, memoryMb: 4097 });
    openProjects.push(low, high);
    await Promise.all([low.start(), high.start()]);

    expect(low.keptAdapters()).toBe(0);
    expect(high.keptAdapters()).toBe(1);

    const firstLow = await askTool(low, {
      question: "what does src/app.ts provide",
    });
    const firstHigh = await askTool(high, {
      question: "what does src/app.ts provide",
    });
    expect(firstLow.structuredContent).toEqual(firstHigh.structuredContent);

    // Keep loaded summaries cached on the second question without re-reading summaryDir.
    const read = vi.spyOn(fs, "readFileSync");
    const secondLow = await askTool(low, {
      question: "what can I project from GET /thing0",
    });
    const secondReads = read.mock.calls.filter(([file]) =>
      String(file).startsWith(low.summaryDir),
    );
    read.mockRestore();
    const secondHigh = await askTool(high, {
      question: "what can I project from GET /thing0",
    });
    expect(secondReads).toHaveLength(0);
    expect(secondLow.structuredContent).toEqual(secondHigh.structuredContent);
    expect(await inspectTool(low)).toEqual(await inspectTool(high));
    expect(await checkTool(low, {})).toEqual(await checkTool(high, {}));

    // After a source edit and rebuild, adapters stay dropped under <= 4 GB and answers stay identical.
    fs.writeFileSync(
      path.join(root, "src/app.ts"),
      [
        'import express from "express";',
        "const app = express();",
        'app.get("/renamed", (req, res) => {',
        "  res.status(201).json({ renamed: true });",
        "});",
      ].join("\n"),
    );
    await Promise.all([low.buildNow(), high.buildNow()]);
    expect(low.keptAdapters()).toBe(0);
    expect(high.keptAdapters()).toBe(1);

    const afterEditFirstLow = await askTool(low, {
      question: "what does src/app.ts provide",
    });
    const afterEditFirstHigh = await askTool(high, {
      question: "what does src/app.ts provide",
    });
    expect(afterEditFirstLow.structuredContent).toEqual(
      afterEditFirstHigh.structuredContent,
    );

    const afterEditSecondLow = await askTool(low, {
      question: "what can I project from GET /renamed",
    });
    const afterEditSecondHigh = await askTool(high, {
      question: "what can I project from GET /renamed",
    });
    expect(afterEditSecondLow.structuredContent).toEqual(
      afterEditSecondHigh.structuredContent,
    );
    expect(
      (afterEditSecondLow.structuredContent as { found: boolean }).found,
    ).toBe(true);
    expect(await inspectTool(low)).toEqual(await inspectTool(high));
    expect(await checkTool(low, {})).toEqual(await checkTool(high, {}));
  }, 60_000);
});

describe("suss_check with a base", () => {
  const FIXTURE = path.resolve(
    __dirname,
    "../../../fixtures/supervisor-orders",
  );

  function git(cwd: string, ...args: string[]): string {
    return execFileSync(
      "git",
      [
        "-c",
        "user.email=suss@example.com",
        "-c",
        "user.name=suss",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd, encoding: "utf8" },
    );
  }

  /** The orders fixture committed, then given a 409 its client does not handle. */
  function editedRepository(): string {
    const root = fs.realpathSync(makeTempDir("suss-tools-base-"));
    fs.cpSync(FIXTURE, root, {
      recursive: true,
      filter: (source) => !source.split(path.sep).includes(".suss"),
    });
    fs.writeFileSync(path.join(root, ".gitignore"), "node_modules\n.suss\n");
    git(root, "init", "--quiet");
    git(root, "add", "-A");
    git(root, "commit", "--quiet", "-m", "base");
    const file = path.join(root, "src/orders/create.ts");
    fs.writeFileSync(
      file,
      fs
        .readFileSync(file, "utf8")
        .replace(
          "  const created = await orders.insert({ sku, quantity });",
          [
            "  if (await orders.findOpen(sku)) {",
            '    res.status(409).json({ error: "open" });',
            "    return;",
            "  }",
            "  const created = await orders.insert({ sku, quantity });",
          ].join("\n"),
        ),
    );
    return root;
  }

  it("returns the findings the change introduced, with the base it compared with", async () => {
    const root = editedRepository();
    const project = new Project({ root, watch: false });
    openProjects.push(project);
    await project.start();

    const result = await checkTool(project, { base: "HEAD" });
    const payload = result.structuredContent as {
      base: { ref: string; commit: string };
      changedFiles: number;
      groups: Array<{ kind: string; at: Array<{ provider: string }> }>;
      resolved: string[];
      leftOut: { added: number; resolved: number };
    };

    expect(payload.base.ref).toBe("HEAD");
    expect(payload.base.commit).toBe(git(root, "rev-parse", "HEAD").trim());
    expect(payload.changedFiles).toBe(1);
    expect(payload.groups.map((g) => g.kind)).toEqual([
      "unhandledProviderCase",
    ]);
    expect(payload.groups[0]?.at[0]?.provider).toContain(
      "(src/orders/create.ts:",
    );
    expect(payload.resolved).toEqual([]);
    expect(payload.leftOut).toMatchObject({ added: 0, resolved: 0 });
  }, 120_000);

  it("applies the .sussignore of the project it serves, whatever folder the server runs in", async () => {
    const root = editedRepository();
    const ignore = path.join(root, ".sussignore.yml");
    fs.writeFileSync(
      ignore,
      [
        "version: 1",
        "rules:",
        "  - kind: unhandledProviderCase",
        '    boundary: "POST /orders"',
        "    reason: the sales team calls the customer",
      ].join("\n"),
    );
    const project = new Project({ root, watch: false });
    openProjects.push(project);
    await project.start();
    const accepted = {
      effect: "mark",
      reason: "the sales team calls the customer",
    };

    for (const args of [{}, { boundary: "POST /orders" }, { base: "HEAD" }]) {
      const { structuredContent } = await checkTool(project, args);
      const { groups } = structuredContent as {
        groups: Array<{ suppressed?: object; rule?: object }>;
      };
      expect(groups, JSON.stringify(args)).toHaveLength(1);
      expect(groups[0]?.suppressed).toMatchObject(accepted);
      expect(groups[0]?.rule).toBeUndefined();
    }

    fs.writeFileSync(ignore, "rules: not a list\n");
    await expect(checkTool(project, {})).rejects.toThrow(ignore);
    const boundaries = await inspectTool(project);
    expect(boundaries.structuredContent).toMatchObject({
      paired: ["POST /orders"],
    });
  }, 120_000);

  it("refuses a boundary and a base together", async () => {
    const project = {
      summaryDir: os.tmpdir(),
      settled: async () => undefined,
    } as unknown as Project;

    const result = await checkTool(project, {
      base: "main",
      boundary: "GET /users",
    });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Pass boundary or base, not both");
  });
});

describe("attempt", () => {
  it("hands back what a tool returned", async () => {
    const result = await attempt("suss_ask", () => ({
      content: [{ type: "text" as const, text: "fine" }],
    }));

    expect(result.isError).toBeUndefined();
  });

  it("says what to do next when something throws a value that is not an error", async () => {
    const result = await attempt("suss_check", () => {
      throw "the directory went away";
    });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("the directory went away");
  });
});
