/**
 * Reading a project with a folder the system doesn't let suss list, in
 * each language. Docker leaves one behind when a database keeps its files
 * inside the repository, since the folder belongs to another user.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  fastapiAndLambda,
  fixtureCopier,
  missingRouteReport,
  railsAndWorker,
  type SummaryCommand,
  typescript,
} from "./__fixtures__/missingRoute.js";
import { initInteractive } from "./initInteractive.js";
import { declaredReads, readProjectInto } from "./projectRead.js";
import { runCli } from "./run.js";
import { unreadRecordIn } from "./summaryFolder.js";

const isRoot = process.getuid?.() === 0;

const refused: string[] = [];
const made: string[] = [];

/** Takes the permissions of a folder away until the test is over. */
function refuse(folder: string): string {
  fs.mkdirSync(folder, { recursive: true });
  fs.chmodSync(folder, 0o000);
  refused.push(folder);
  return folder;
}

function allow(folder: string): void {
  fs.chmodSync(folder, 0o755);
}

function projectOf(files: Record<string, string>): string {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-refused-folder-")),
  );
  made.push(root);
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  return root;
}

let said = "";

async function runIn(folder: string, argv: string[]): Promise<number> {
  const before = process.cwd();
  process.chdir(folder);
  try {
    return await runCli(argv);
  } finally {
    process.chdir(before);
  }
}

beforeEach(() => {
  said = "";
  vi.spyOn(process.stderr, "write").mockImplementation((text) => {
    said += String(text);
    return true;
  });
  vi.spyOn(process.stdout, "write").mockImplementation((text) => {
    said += String(text);
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const folder of refused.splice(0)) {
    allow(folder);
  }
  for (const root of made.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const EXPRESS_APP = `import express from "express";
const app = express();
app.get("/orders", (req, res) => { res.status(200).json({ ok: true }); });
export default app;
`;

const FASTAPI_APP = `from fastapi import FastAPI
app = FastAPI()

@app.get("/orders")
def orders():
    return {"ok": True}
`;

const SINATRA_LIKE = `class OrdersJob
  include Sidekiq::Job

  def perform(id)
    puts id
  end
end
`;

interface Project {
  files: Record<string, string>;
  /** The extract, without its cache and output. */
  extract: string[];
  /** A source file for the folder, which adds a unit to the summaries. */
  another: { name: string; text: string };
}

const PROJECTS: Record<string, Project> = {
  "a TypeScript project": {
    files: {
      "tsconfig.json": JSON.stringify({ exclude: ["left-out"] }),
      "app.ts": EXPRESS_APP,
    },
    extract: ["-p", "tsconfig.json", "-f", "express"],
    another: {
      name: "more.ts",
      text: EXPRESS_APP.replace("/orders", "/more"),
    },
  },
  "a JavaScript project without a tsconfig": {
    files: { "app.js": EXPRESS_APP },
    extract: ["--dir", ".", "-f", "express"],
    another: {
      name: "more.js",
      text: EXPRESS_APP.replace("/orders", "/more"),
    },
  },
  "a Python project": {
    files: { "app.py": FASTAPI_APP },
    extract: ["--lang", "python", "--dir", ".", "-f", "fastapi"],
    another: {
      name: "more.py",
      text: FASTAPI_APP.replace("/orders", "/more"),
    },
  },
  "a Ruby project": {
    files: { "app.rb": SINATRA_LIKE },
    extract: ["--lang", "ruby", "--dir", ".", "-f", "sidekiq"],
    another: { name: "more.rb", text: SINATRA_LIKE.replace("Orders", "More") },
  },
};

const SKIPPED =
  "Skipped the folder pgdata because it couldn't be opened: permission denied\n";

describe.skipIf(isRoot).each(Object.entries(PROJECTS))(
  "an extract of %s",
  (_which, { files, extract, another }) => {
    let root = "";
    let pgdata = "";
    const out = (): string => path.join(root, "..", `${path.basename(root)}.o`);

    beforeEach(() => {
      root = projectOf(files);
      pgdata = path.join(root, "pgdata");
      fs.mkdirSync(pgdata);
      fs.writeFileSync(path.join(pgdata, another.name), another.text);
      refuse(pgdata);
      made.push(out());
    });

    const run = async (
      ...more: string[]
    ): Promise<{ exitCode: number; said: string; units: number }> => {
      said = "";
      const cache = ["--cache-dir", path.join(root, ".cache")];
      const exitCode = await runIn(root, [
        "extract",
        ...extract,
        ...cache,
        ...more,
        "-o",
        out(),
      ]);
      const units = fs.existsSync(out())
        ? (JSON.parse(fs.readFileSync(out(), "utf8")) as unknown[]).length
        : 0;
      return { exitCode, said, units };
    };

    it("goes on without a folder it can't list, says so on every run, and reads it once it can", async () => {
      const first = await run();
      const again = await run();
      allow(pgdata);
      const opened = await run();

      expect(first).toMatchObject({ exitCode: 0, units: 1 });
      expect(first.said).toContain(SKIPPED);
      expect(again).toMatchObject({ exitCode: 0, units: 1 });
      expect(again.said).toContain(SKIPPED);
      expect(opened).toMatchObject({ exitCode: 0, units: 2 });
      expect(opened.said).not.toContain("Skipped");
    }, 120_000);

    it("doesn't mention a folder git ignores", async () => {
      execFileSync("git", ["init", "--quiet"], { cwd: root });
      fs.writeFileSync(path.join(root, ".gitignore"), "pgdata/\n");

      const read = await run();

      expect(read).toMatchObject({ exitCode: 0, units: 1 });
      expect(read.said).not.toContain("Skipped");
    }, 120_000);

    it("ends with one sentence under --gaps strict", async () => {
      expect(await run("--gaps", "strict")).toEqual({
        exitCode: 1,
        said: `suss couldn't open ${pgdata}: permission denied.\n`,
        units: 0,
      });
    }, 120_000);
  },
);

describe.skipIf(isRoot)("a TypeScript project's other folders", () => {
  const { files, extract } = PROJECTS["a TypeScript project"] as Project;

  it("doesn't mention a folder the tsconfig leaves out, or one of installed packages", async () => {
    const root = projectOf(files);
    refuse(path.join(root, "left-out"));
    refuse(path.join(root, "node_modules"));
    const out = path.join(root, "out.json");

    const argv = ["extract", ...extract, "--no-cache", "-o", out];

    expect(await runIn(root, argv)).toBe(0);
    expect(said).not.toContain("Skipped");
  }, 120_000);

  it("doesn't mention a folder outside the one it was asked to read", async () => {
    const root = projectOf({ ...files, "orders/app.ts": EXPRESS_APP });
    refuse(path.join(root, "pgdata"));
    refuse(path.join(root, "orders", "db"));

    const out = path.join(root, "out.json");
    const argv = ["extract", "--dir", "orders", "-f", "express", "-o", out];

    expect(await runIn(root, [...argv, "--no-cache"])).toBe(0);
    expect(said).toContain("Skipped the folder orders/db because");
    expect(said).not.toContain("pgdata");
  }, 120_000);
});

const copyOf = fixtureCopier("suss-refused-folder-");

/** A service whose client calls `/orders/{id}/summary`, and the folder that serves it. */
interface Service {
  fixture: string;
  route: { file: string; text: string };
  commands: (app: string) => SummaryCommand[];
  /** How the report writes the folder. */
  folder: string;
}

const SERVICES: Record<string, Service> = {
  "an Express": {
    fixture: "missing-route-express",
    route: {
      file: "src/legacy/summary.ts",
      text: `import type { Request, Response } from "express";
import { ordersRouter } from "../orders";

ordersRouter.get("/:id/summary", (req: Request, res: Response) => {
  res.json({ total: 42 });
});
`,
    },
    commands: () => [{ argv: typescript("express", "fetch") }],
    folder: "src/legacy",
  },
  "a FastAPI": {
    fixture: "missing-route-fastapi",
    route: {
      file: "shop/app/legacy/summary.py",
      text: `from app.main import app


@app.get("/orders/{order_id}/summary")
def summary(order_id: str):
    return {"total": 42}
`,
    },
    commands: fastapiAndLambda,
    folder: "app/legacy",
  },
  // The routes file is outside the folder, and doesn't have the route.
  "a Rails": {
    fixture: "missing-route-rails",
    route: { file: "engines/legacy/summary.rb", text: "" },
    commands: (app) => railsAndWorker(app),
    folder: "engines/legacy",
  },
};

describe.skipIf(isRoot).each(Object.entries(SERVICES))(
  "a check of %s service with a folder suss can't list",
  (_which, service) => {
    it("isn't sure about a call to a route that could be in it, and lists the folder once", async () => {
      const app = copyOf(service.fixture, `${service.fixture}-refused`);
      const route = path.join(app, service.route.file);
      fs.mkdirSync(path.dirname(route), { recursive: true });
      fs.writeFileSync(route, service.route.text);
      refuse(path.dirname(route));

      const report = await missingRouteReport(app, service.commands(app));

      expect(report.notRead).toEqual([
        `${service.folder}: the whole folder, because it couldn't be opened: permission denied.`,
      ]);
      expect(report.findings.map(({ confidence }) => confidence)).toEqual([
        {
          level: "low",
          reasons: [
            `suss didn't read ${service.folder}, because it couldn't be opened: permission denied, and what this finding says is missing could be in it`,
          ],
        },
      ]);
    }, 120_000);
  },
);

const STORY = `import { Button } from "./Button";
export default { component: Button };
export const Primary = { args: { label: "Go" } };
`;

describe.skipIf(isRoot).each([
  ["graphql-documents", "one.graphql", "query Orders { orders { id } }\n"],
  ["storybook", "Button.stories.tsx", STORY],
])("a contract from %s", (from, name, text) => {
  it("reads the rest of a folder with one in it that suss can't list", async () => {
    const root = projectOf({ [name]: text });
    refuse(path.join(root, "pgdata"));
    const out = path.join(root, "out.json");
    const argv = ["contract", "--from", from, ".", "-o", out];

    expect(await runIn(root, argv)).toBe(0);
    expect(said).toContain("Wrote 1 summary to");
    expect(said).toContain(SKIPPED);
  }, 120_000);
});

describe.skipIf(isRoot)("a Rails app's config folder", () => {
  it("can have a folder in it that suss can't list", async () => {
    const app = copyOf("missing-route-rails", "refused-config");
    refuse(path.join(app, "config", "initializers"));
    refuse(path.join(app, "config", "routes"));
    const [web] = railsAndWorker(app);

    expect(await runIn(app, web?.argv(path.join(app, "out.json")) ?? [])).toBe(
      0,
    );
    expect(said).toContain(
      "Skipped the folder config/initializers and 1 more folder because they couldn't be opened: permission denied\n",
    );
  }, 120_000);
});

describe.skipIf(isRoot)("a monorepo with folders suss can't list", () => {
  /** `pgdata` is outside every read, and the Python and TypeScript reads both look in `api/web/cache`. */
  const monorepo = (): string => {
    const root = projectOf({
      "api/pyproject.toml":
        '[project]\nname = "api"\ndependencies = ["fastapi"]\n',
      "api/main.py": FASTAPI_APP,
      "api/web/package.json": JSON.stringify({
        name: "web",
        dependencies: { axios: "*" },
      }),
      "api/web/orders.ts":
        'import axios from "axios";\nexport const orders = () => axios.get("/orders");\n',
    });
    refuse(path.join(root, "pgdata"));
    refuse(path.join(root, "api", "web", "cache"));
    return root;
  };

  it("has the folder no read covers on init's list of unread source", async () => {
    const root = monorepo();

    await initInteractive({ dir: root, plain: true });

    expect(said).toContain(
      "pgdata\n      this folder couldn't be opened: permission denied",
    );
    expect(said).not.toContain("api/web/cache");
  }, 120_000);

  it("has each folder in its record once", async () => {
    const root = monorepo();
    const summaries = path.join(root, ".suss", "summaries");

    const { ran } = await readProjectInto(
      root,
      summaries,
      await declaredReads(root),
      { quiet: true },
    );

    expect(ran).toEqual([
      expect.stringContaining("--lang python --dir api "),
      expect.stringContaining("--lang typescript --dir api/web "),
    ]);
    expect(
      unreadRecordIn(summaries)
        .filter((part) => part.kind === "fileSkipped")
        .map(({ sides: _sides, ...facts }) => facts),
    ).toEqual(
      ["api/web/cache", "pgdata"].map((directory) => ({
        kind: "fileSkipped",
        directory,
        cause: "notListed",
        message: "permission denied",
      })),
    );
  }, 120_000);
});
