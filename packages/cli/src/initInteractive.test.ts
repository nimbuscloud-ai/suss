import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** One operation, since init suggests a spec only when its reader finds something in it. */
const OPENAPI_PATHS_JSON =
  '"paths": { "/orders": { "get": { "responses": { "200": {} } } } }';

const answers: unknown[] = [];
/** What the next spawned command should pretend to have done. */
const runResults: Array<{ code: number; output: string }> = [];
const ran: string[] = [];
const cancelled = Symbol("cancel");
const shown: string[] = [];

function nextAnswer(fallback: unknown): unknown {
  return answers.length > 0 ? answers.shift() : fallback;
}

function record(text: unknown): void {
  shown.push(String(text));
}

vi.mock("./processRun.js", () => ({
  run: async (bin: string, args: string[]) => {
    ran.push([bin, ...args].join(" "));
    return runResults.shift() ?? { code: 0, output: "ok" };
  },
}));

vi.mock("@clack/prompts", () => ({
  isTTY: () => true,
  isCI: () => false,
  isCancel: (value: unknown) => value === cancelled,
  intro: record,
  outro: record,
  cancel: record,
  note: (body: unknown, title: unknown) =>
    record(`${String(title)}\n${String(body)}`),
  log: {
    info: record,
    warn: record,
    error: record,
    success: record,
    message: record,
  },
  confirm: async ({ initialValue }: { initialValue: boolean }) =>
    nextAnswer(initialValue),
  multiselect: async ({ initialValues }: { initialValues: string[] }) =>
    nextAnswer(initialValues),
  spinner: () => ({ start: record, stop: record }),
}));

const { initInteractive } = await import("./initInteractive.js");

describe("suss init, guided", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-init-"));
    answers.length = 0;
    shown.length = 0;
    runResults.length = 0;
    ran.length = 0;
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function write(relative: string, contents: string): void {
    const full = path.join(dir, relative);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, contents);
  }

  function project(relative: string, name: string, deps: string[]): void {
    write(
      `${relative}/package.json`.replace(/^\//, ""),
      JSON.stringify({
        name,
        dependencies: Object.fromEntries(deps.map((d) => [d, "1.0.0"])),
      }),
    );
    // init prints no extract for a folder without source to read.
    write(`${relative}/src/index.ts`.replace(/^\//, ""), "export {};\n");
  }

  function output(): string {
    return shown.join("\n");
  }

  function declineEverything(count: number): void {
    answers.push(...Array<boolean>(count).fill(false));
  }

  async function printedBy(run: () => Promise<number>): Promise<string> {
    const written: string[] = [];
    const spy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk) => {
        written.push(String(chunk));
        return true;
      });
    try {
      expect(await run()).toBe(0);
    } finally {
      spy.mockRestore();
    }
    return written.join("");
  }

  /** Why init picked each pack, by project folder, from `--json`. */
  async function reasonsByProject(): Promise<Record<string, string[]>> {
    const found = JSON.parse(
      await printedBy(() => initInteractive({ dir, json: true })),
    ) as {
      projects: Array<{ directory: string; packs: Array<{ because: string }> }>;
    };
    return Object.fromEntries(
      found.projects.map((one) => [
        one.directory,
        one.packs.map((pack) => pack.because),
      ]),
    );
  }

  describe("finding the projects", () => {
    it("reads a client folder under a Python root as its own project, with commands that run from the root", async () => {
      write(
        "pyproject.toml",
        '[project]\nname = "app"\ndependencies = ["fastapi"]\n',
      );
      write("app/main.py", "from fastapi import FastAPI\n");
      project("frontend", "frontend", []);
      write(
        "frontend/src/api.ts",
        "export const load = () => fetch('/api/orders');\n",
      );

      const text = await printedBy(() => initInteractive({ dir, plain: true }));

      expect(text).toMatch(/^ {2}frontend\s+fetch, node$/m);
      expect((await reasonsByProject()).frontend).toContain(
        "fetch is called in src/api.ts",
      );
      expect(text).toContain(
        "suss extract --dir frontend -f fetch -f node -o summaries/frontend-code.json",
      );
      expect(text).toContain(
        "suss extract --lang python -f fastapi -o summaries/code.json",
      );
      // The root's own TypeScript is the frontend's, which has its own command.
      expect(text).not.toMatch(/^ {3}suss extract -f fetch/m);
    });

    it("does not read a client below the root a second time from the root", async () => {
      write(
        "pyproject.toml",
        '[project]\nname = "app"\ndependencies = ["requests"]\n',
      );
      write("src/static/worker.js", "self.fetch('/api/ping');\n");
      project("web", "web", ["react"]);

      const text = await printedBy(() => initInteractive({ dir, plain: true }));

      expect(text).toContain("suss extract --dir web -f react");
      expect(text).not.toContain("--lang typescript");
      expect(text).not.toContain("fetch is called in src/static");
    });

    it("lists a client deeper than it looks, and the components no adapter reads, in one block", async () => {
      write(
        "pyproject.toml",
        '[project]\nname = "app"\ndependencies = ["fastapi"]\n',
      );
      write("src/app/main.py", "from fastapi import FastAPI\n");
      project("src/app/static/console", "console", ["axios"]);
      write(
        "src/app/static/console/src/api.js",
        "import axios from 'axios';\nexport const load = () => axios.get('/api/widgets');\n",
      );
      write(
        "src/app/static/console/src/Widgets.vue",
        "<template><div /></template>\n",
      );
      write(
        "src/app/static/console/src/Other.vue",
        "<template /></template>\n",
      );

      const text = await printedBy(() => initInteractive({ dir, plain: true }));

      expect(text).toContain("Unread source");
      expect(text).toContain(
        "init does not look for projects this deep, and axios would read it; run `suss init src/app/static/console`",
      );
      expect(text).toContain(
        "2 Vue single-file components, a format suss does not read",
      );
      expect(text.match(/src\/app\/static\/console$/gm)).toHaveLength(1);
    });

    it("reads a client @hey-api/openapi-ts generated with its pack, and lists it nowhere as unread", async () => {
      project("web", "web", ["axios", "@hey-api/openapi-ts"]);
      const generated =
        "// This file is auto-generated by @hey-api/openapi-ts\nexport {};\n";
      write("web/src/client/sdk.gen.ts", generated);
      write("web/src/client/core/params.gen.ts", generated);
      write("web/src/client/types.gen.ts", generated);

      const text = await printedBy(() => initInteractive({ dir, plain: true }));

      expect(text).toContain("-f hey-api");
      expect(text).not.toContain("Unread source");
    });

    it("leaves out a deep folder whose manifest matches no pack", async () => {
      project("web", "web", ["react"]);
      write(
        "apps/mobile/ios/fastlane/Gemfile",
        'source "https://rubygems.org"\n',
      );
      write(
        "apps/mobile/ios/fastlane/Gemfile.lock",
        "GEM\n  specs:\n    fastlane (2.0.0)\n\nDEPENDENCIES\n  fastlane\n",
      );
      write("apps/mobile/ios/fastlane/lanes.rb", "lane :beta do\nend\n");

      const text = await printedBy(() => initInteractive({ dir, plain: true }));

      expect(text).not.toContain("Unread source");
    });

    it("prints the steps once for several projects, with every project's commands", async () => {
      project(".", "monorepo", []);
      project("server", "server", ["express"]);
      project("frontend", "frontend", ["react"]);

      const text = await printedBy(() => initInteractive({ dir, plain: true }));

      expect(text.match(/Install suss/g)).toHaveLength(1);
      expect(text.match(/Compare them/g)).toHaveLength(1);
      expect(text).toContain("Found 2 projects to read");
      expect(text).toContain("suss extract --dir server -f express");
      expect(text).toContain("suss extract --dir frontend -f react");
    });

    it("finds a server folder and a client folder that no workspace file lists", async () => {
      project(".", "monorepo", []);
      project("server", "server", ["@nestjs/common"]);
      project("frontend", "frontend", ["react"]);

      const text = await printedBy(() => initInteractive({ dir, plain: true }));

      expect(text).toMatch(/^ {2}server\s+nestjs-rest/m);
      expect(text).toMatch(/^ {2}frontend\s+react/m);
      expect(text).toContain("suss extract --dir server -f nestjs-rest");
      expect(text).toContain("suss extract --dir frontend -f react");
    });

    it("leaves out a folder whose only reason would be a library the language ships", async () => {
      project(".", "monorepo", []);
      project("server", "server", ["express"]);
      project("scripts", "scripts", []);
      write("scripts/build.ts", "console.log('built');\n");

      const text = await printedBy(() => initInteractive({ dir, plain: true }));

      expect(text).toContain("suss extract --dir server -f express");
      expect(text).not.toMatch(/^ {2}scripts\b/m);
    });

    it("reads a spec kept in its own folder at a workspace root", async () => {
      write(
        "package.json",
        JSON.stringify({ name: "root", workspaces: ["packages/*"] }),
      );
      project("packages/api", "@acme/api", ["hono"]);
      write(
        "open-api/acme-openapi-specs.json",
        `{\n  "openapi": "3.0.0",\n  ${OPENAPI_PATHS_JSON}\n}\n`,
      );

      const text = await printedBy(() => initInteractive({ dir, plain: true }));

      expect(text).toContain(
        "suss contract --from openapi open-api/acme-openapi-specs.json",
      );
      expect(text).toContain("suss extract --dir packages/api -f hono");
    });

    it("reads a spec in a project's folder once, from that project", async () => {
      write(
        "pyproject.toml",
        '[project]\nname = "app"\ndependencies = ["fastapi"]\n',
      );
      project("docs", "docs", ["react"]);
      write(
        "docs/static/openapi.json",
        `{ "openapi": "3.1.0", ${OPENAPI_PATHS_JSON} }`,
      );

      const text = await printedBy(() => initInteractive({ dir, plain: true }));

      expect(text.match(/suss contract --from openapi/g)).toHaveLength(1);
      expect(text).toContain(
        "suss contract --from openapi docs/static/openapi.json -o summaries/docs-openapi.json",
      );
    });

    function pythonServiceWithSpec(directory: string): void {
      write(
        `${directory}/pyproject.toml`,
        `[project]\nname = "${directory}"\ndependencies = ["fastapi"]\n`,
      );
      write(`${directory}/app.py`, "from fastapi import FastAPI\n");
      write(
        `${directory}/openapi.json`,
        `{ "openapi": "3.1.0", ${OPENAPI_PATHS_JSON} }`,
      );
    }

    it("reads a spec once when a Python service below the root has a copy of it", async () => {
      write(
        "docs/openapi.json",
        `{ "openapi": "3.1.0", ${OPENAPI_PATHS_JSON} }`,
      );
      pythonServiceWithSpec("service");

      const text = await printedBy(() => initInteractive({ dir, plain: true }));

      expect(text.match(/suss contract --from openapi/g)).toHaveLength(1);
    });

    it("reads a spec at the root once when a Python service has a copy of it", async () => {
      write("openapi.json", `{ "openapi": "3.1.0", ${OPENAPI_PATHS_JSON} }`);
      pythonServiceWithSpec("api");

      await printedBy(() => initInteractive({ dir, write: true }));

      const { read } = JSON.parse(
        fs.readFileSync(path.join(dir, "suss.json"), "utf8"),
      ) as { read: Array<Record<string, unknown>> };
      const contracts = read.filter((entry) => entry.kind === "contract");
      expect(contracts).toEqual([
        { kind: "contract", from: "openapi", file: "openapi.json" },
      ]);
    });

    it("leaves out a folder below the root whose only manifest is for tooling", async () => {
      project("web", "web", ["react"]);
      write("mobile/android/Gemfile", 'source "https://rubygems.org"\n');
      write(
        "mobile/android/Gemfile.lock",
        "GEM\n  specs:\n    fastlane (2.0.0)\n\nDEPENDENCIES\n  fastlane\n",
      );
      write("mobile/android/fastlane/Fastfile.rb", "lane :beta do\nend\n");
      write("tools/lint/requirements.txt", "black\n");
      write("tools/lint/run.py", "print('lint')\n");

      const text = await printedBy(() => initInteractive({ dir, plain: true }));

      expect(text).toContain("suss extract --dir web -f react");
      expect(text).not.toContain("mobile/android");
      expect(text).not.toContain("tools/lint");
      expect(text).not.toContain("suss didn't find anything in");
    });

    it("leaves out a lock-less Gemfile whose Ruby is only build scripts", async () => {
      project("web", "web", ["react"]);
      write("mobile/ios/Gemfile", 'source "https://rubygems.org"\n');
      write("mobile/ios/scripts/bump.rb", "puts 'bump'\n");

      const text = await printedBy(() => initInteractive({ dir, plain: true }));

      expect(text).not.toContain("mobile/ios");
    });

    it("still says a service below the root has a manifest it could not read", async () => {
      project("web", "web", ["react"]);
      write(
        "billing/setup.py",
        "setup(install_requires=read_requirements())\n",
      );
      write("billing/billing/api.py", "def charge():\n    return {}\n");

      const text = await printedBy(() => initInteractive({ dir, plain: true }));

      expect(text).toMatch(
        /^ {2}billing\s+suss didn't find anything here that matches a pack$/m,
      );
      expect(text).toMatch(/^billing$/m);
      expect(text).toContain("install_requires is computed");
    });

    it("reads a Rails app's client code in app/javascript beside the Ruby", async () => {
      write("Gemfile", 'source "https://rubygems.org"\ngem "rails"\n');
      write(
        "Gemfile.lock",
        "GEM\n  specs:\n    rails (7.1.0)\n\nDEPENDENCIES\n  rails\n",
      );
      write(
        "app/controllers/orders_controller.rb",
        "class OrdersController < ApplicationController\nend\n",
      );
      write(
        "app/javascript/orders.js",
        "export const load = () => fetch('/orders.json');\n",
      );

      const text = await printedBy(() => initInteractive({ dir, plain: true }));

      expect(text).toContain(
        `fetch is called in ${path.join("app", "javascript", "orders.js")}`,
      );
      expect(text).toMatch(/suss extract --lang ruby .*-f rails/);
      expect(text).toContain("suss extract --lang typescript -f fetch");
    });

    it("reads Go from the folder with the go.mod, and only the client below it as its own project", async () => {
      write(
        "go.mod",
        "module example.com/shop\n\ngo 1.24\n\nrequire (\n\tgithub.com/labstack/echo/v4 v4.12.0\n\tgorm.io/gorm v1.25.0 // indirect\n)\n",
      );
      write(
        "main.go",
        'package main\n\nimport "net/http"\n\nfunc main() {\n\tmux := http.NewServeMux()\n\thttp.ListenAndServe(":8080", mux)\n}\n',
      );
      write("plugins/mail/go.mod", "module example.com/shop/mail\n");
      write(
        "plugins/mail/mail.go",
        'package mail\n\nimport "net/http"\n\nvar mux = http.NewServeMux()\n',
      );
      project("web", "web", ["axios"]);
      write(
        "web/embed.go",
        'package web\n\nimport "net/http"\n\nvar mux = http.NewServeMux()\n',
      );

      const text = await printedBy(() => initInteractive({ dir, plain: true }));

      expect(text).toMatch(/^ {3}suss extract --lang go .*-f go-net-http/m);
      expect(text.match(/--lang go/g)).toHaveLength(1);
      expect(text).toContain("suss extract --dir web -f axios");
      expect(text).toContain("Echo");
      expect(text).not.toMatch(/gorm/i);
    });

    it("sets up no project for a build script that calls fetch", async () => {
      project("dashboard", "dashboard", []);
      write(
        "dashboard/scripts/fetch-schema.cjs",
        "await fetch('https://api.example.test/schema');\n",
      );
      write("dashboard/vite.config.ts", "await fetch('/config');\n");

      const text = await printedBy(() => initInteractive({ dir, plain: true }));

      expect(text).not.toContain("fetch is called in");
      expect(text).not.toContain("suss extract");
    });

    it("says once that a submodule is missing, however many projects there are", async () => {
      write(".gitmodules", '[submodule "vendor-ui"]\n\tpath = shared/ui\n');
      fs.mkdirSync(path.join(dir, "shared", "ui"), { recursive: true });
      project("server", "server", ["express"]);
      project("web", "web", ["react"]);

      const text = await printedBy(() => initInteractive({ dir, plain: true }));

      expect(text.match(/this submodule is not checked out/g)).toHaveLength(1);
    });

    it("names a framework it has no pack for even when other packs matched", async () => {
      write(
        "pyproject.toml",
        '[project]\nname = "app"\ndependencies = ["requests"]\n\n[dependency-groups]\nprod = ["django"]\n',
      );
      write("app/views.py", "import requests\n");

      const text = await printedBy(() => initInteractive({ dir, plain: true }));

      expect(text).toContain("requests in pyproject.toml");
      expect(text).toContain(
        "This project depends on django, which suss knows and has no pack for yet",
      );
    });

    it("tells the guided form about a framework with no pack, beside the packs it found", async () => {
      project(".", "web", ["react", "@trpc/server"]);
      declineEverything(5);

      await initInteractive({ dir });

      expect(output()).toContain(
        "This project depends on tRPC, which suss knows and has no pack for yet",
      );
    });
  });

  it("says so plainly when nothing in the project names a pack", async () => {
    project(".", "empty", []);

    const code = await initInteractive({ dir });

    expect(code).toBe(0);
    expect(output()).toContain("suss didn't find anything in");
    expect(output()).toContain("No packs to suggest");
  });

  it("names the language it found when nothing in the project names a pack", async () => {
    write("app/main.py", "def handler():\n    return {}\n");

    const code = await initInteractive({ dir });

    expect(code).toBe(0);
    expect(output()).toContain(
      "There is Python code here and suss could not tell which packs read it",
    );
    expect(output()).toContain("Name one yourself with -f");
  });

  it("says what it could not read, rather than reporting a project with nothing in it", async () => {
    write("setup.py", "setup(install_requires=read_requirements())\n");

    const code = await initInteractive({ dir });

    expect(code).toBe(0);
    expect(output()).toContain("setup.py");
    expect(output()).toContain("computed");
  });

  it("still offers the packs it did find when another manifest is unreadable", async () => {
    project(".", "api", ["hono"]);
    write("setup.py", "setup(install_requires=read_requirements())\n");
    declineEverything(4);

    await initInteractive({ dir });

    expect(output()).toContain("hono");
    expect(output()).toContain("setup.py");
  });

  it("names each pack and what suggested it", async () => {
    project(".", "api", ["hono"]);
    declineEverything(4);

    await initInteractive({ dir });

    expect(output()).toContain("hono");
    expect(output()).toContain("Found");
  });

  it("leaves the install command behind when the install is declined", async () => {
    project(".", "api", ["hono"]);
    declineEverything(4);

    await initInteractive({ dir });

    expect(output()).toContain("npm install --save-dev @suss/cli\n");
    expect(output()).not.toContain("@suss/framework-hono");
  });

  it("shows the commands to run once the packs are there", async () => {
    project(".", "api", ["hono"]);
    declineEverything(4);

    await initInteractive({ dir });

    expect(output()).toContain("Once suss is installed");
    expect(output()).toContain(
      "suss extract -f hono -f fetch -f node -o summaries/code.json",
    );
  });

  it("writes .sussignore only when asked for it", async () => {
    project(".", "api", ["hono"]);
    // install: no, sussignore: yes, ci: no. The first-run question is
    // skipped when nothing was installed.
    answers.push(false, true, false);

    await initInteractive({ dir });

    const file = path.join(dir, ".sussignore.json");
    expect(fs.existsSync(file)).toBe(true);
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(parsed.rules[0].reason).toBeTruthy();
  });

  it("does not ask about .sussignore when one is already there", async () => {
    project(".", "api", ["hono"]);
    fs.writeFileSync(path.join(dir, ".sussignore.json"), "{}");
    declineEverything(4);

    await initInteractive({ dir });

    expect(output()).not.toContain(".sussignore for findings");
    expect(fs.readFileSync(path.join(dir, ".sussignore.json"), "utf8")).toBe(
      "{}",
    );
  });

  it("writes down the artifacts a later run would otherwise miss", async () => {
    project(".", "api", ["hono"]);
    // install: no, sussignore: no, ci: no, project file: yes
    answers.push(false, false, false, true);

    await initInteractive({ dir });

    const written = JSON.parse(
      fs.readFileSync(path.join(dir, "suss.json"), "utf8"),
    ) as { read: Array<{ kind: string; packs?: string[] }> };
    expect(written.read.some((entry) => entry.kind === "extract")).toBe(true);
    expect(
      written.read.find((entry) => entry.kind === "extract")?.packs,
    ).toContain("hono");
  });

  it("writes the config each pack needs along with suss.json, and lists it there", async () => {
    write("Gemfile", 'source "https://rubygems.org"\ngem "rails"\n');
    write(
      "Gemfile.lock",
      "GEM\n  specs:\n    rails (7.1.0)\n    graphql (2.3.5)\n\nDEPENDENCIES\n  graphql\n  rails\n",
    );
    write("config/database.yml", "default: &default\n  adapter: mysql2\n");
    write(
      "app/controllers/application_controller.rb",
      "class ApplicationController < ActionController::Base\nend\n",
    );
    // install: no, sussignore: no, ci: no, project file: yes
    answers.push(false, false, false, true);

    await initInteractive({ dir });

    const written = JSON.parse(
      fs.readFileSync(path.join(dir, "suss.json"), "utf8"),
    ) as { read: Array<{ language?: string; packs?: string[] }> };
    const ruby = written.read.find((entry) => entry.language === "ruby");
    expect(ruby?.packs).toEqual(
      expect.arrayContaining([
        "rails=suss.rails.json",
        "graphql-ruby=suss.graphql-ruby.json",
        "activerecord=suss.activerecord.json",
      ]),
    );
    expect(
      JSON.parse(
        fs.readFileSync(path.join(dir, "suss.activerecord.json"), "utf8"),
      ),
    ).toEqual({ storageSystem: "mysql" });
    expect(output()).toContain("Wrote suss.graphql-ruby.json");
  });

  it("leaves the project file alone when nobody asked for it", async () => {
    project(".", "api", ["hono"]);
    answers.push(false, false, false, false, false);

    await initInteractive({ dir });

    expect(fs.existsSync(path.join(dir, "suss.json"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "AGENTS.md"))).toBe(false);
  });

  it("asks before writing the suss section in the guided form", async () => {
    project(".", "api", ["hono"]);
    // install: no, sussignore: no, ci: no, project file: no, agent instructions: yes
    answers.push(false, false, false, false, true);

    await initInteractive({ dir });

    expect(fs.existsSync(path.join(dir, "AGENTS.md"))).toBe(true);
    expect(fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8")).toContain(
      "- `.`: hono, fetch, node",
    );
    expect(output()).toContain("Wrote AGENTS.md with the suss section.");
  });

  it("skips the agent instructions question when files are already up to date", async () => {
    project(".", "api", ["hono"]);
    await printedBy(() => initInteractive({ dir, write: true }));
    const before = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
    shown.length = 0;
    // install: no, sussignore: no, ci: no (suss.json and AGENTS.md are both already present and current)
    answers.push(false, false, false);

    await initInteractive({ dir });

    expect(output()).not.toContain("Wrote AGENTS.md");
    expect(fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8")).toBe(before);
  });

  it("writes a workflow that runs both halves and then compares them", async () => {
    project(".", "api", ["hono"]);
    // install: no, sussignore: no, ci: yes
    answers.push(false, false, true);

    await initInteractive({ dir });

    const workflow = fs.readFileSync(
      path.join(dir, ".github", "workflows", "suss.yml"),
      "utf8",
    );
    expect(workflow).toContain("on: pull_request");
    expect(workflow).toContain("suss extract -f hono");
    expect(workflow).toContain("suss check --dir summaries/");
  });

  it("leaves an existing workflow alone", async () => {
    project(".", "api", ["hono"]);
    write(".github/workflows/suss.yml", "name: mine\n");
    declineEverything(4);

    await initInteractive({ dir });

    expect(
      fs.readFileSync(path.join(dir, ".github/workflows/suss.yml"), "utf8"),
    ).toBe("name: mine\n");
  });

  describe("in a workspace", () => {
    beforeEach(() => {
      write(
        "package.json",
        JSON.stringify({ name: "root", workspaces: ["packages/*"] }),
      );
      project("packages/api", "@acme/api", ["hono"]);
      project("packages/web", "@acme/web", ["@apollo/client"]);
      project("packages/docs", "@acme/docs", []);
    });

    it("asks which packages to set up, leaving out the ones with nothing", async () => {
      answers.push(["packages/api", "packages/web"]);
      declineEverything(3);

      await initInteractive({ dir });

      expect(output()).toContain("2 of the projects here");
      expect(output()).toContain("packages/api");
      expect(output()).toContain("packages/web");
      expect(output()).not.toContain("packages/docs");
    });

    it("installs the CLI once for the whole selection", async () => {
      answers.push(["packages/api", "packages/web"], true, false, false, false);

      await initInteractive({ dir });

      expect(ran.filter((command) => command.startsWith("npm "))).toEqual([
        "npm install --save-dev --loglevel http @suss/cli",
      ]);
    });

    it("keeps each package's summaries in its own file", async () => {
      answers.push(["packages/api", "packages/web"], false, false, false);

      await initInteractive({ dir });

      // One folder, because check reads only the files directly in it.
      expect(output()).toContain("summaries/packages-api-code.json");
      expect(output()).toContain("summaries/packages-web-code.json");
    });

    it("acts only on the packages picked", async () => {
      answers.push(["packages/api"], false, false, false);

      await initInteractive({ dir });

      expect(output()).toContain("summaries/packages-api-code.json");
      expect(output()).not.toContain("summaries/packages-web-code.json");
    });

    it("changes nothing when the selection is emptied", async () => {
      answers.push([]);

      const code = await initInteractive({ dir });

      expect(code).toBe(0);
      expect(output()).toContain("Left everything as it was");
    });

    it("changes nothing when the selection is cancelled", async () => {
      answers.push(cancelled);

      await initInteractive({ dir });

      expect(output()).toContain("Left everything as it was");
    });
  });

  describe("when the install is accepted", () => {
    beforeEach(() => {
      project(".", "api", ["hono"]);
    });

    it("installs only the CLI, since every pack ships inside it", async () => {
      // install: yes, first run: no, sussignore: no, ci: no
      answers.push(true, false, false, false);

      await initInteractive({ dir });

      expect(ran[0]).toBe("npm install --save-dev --loglevel http @suss/cli");
      expect(output()).toContain("Installed @suss/cli");
    });

    it("stops at a failed install and leaves the command to retry", async () => {
      runResults.push({ code: 1, output: "npm ERR! 404 not found" });
      answers.push(true, false, false);

      await initInteractive({ dir });

      expect(output()).toContain("Install failed");
      expect(output()).toContain("npm ERR! 404 not found");
      expect(output()).toContain("Everything else is as it was");
      expect(ran).toHaveLength(1);
    });

    it("reads the code and compares it when asked to", async () => {
      answers.push(true, true, false, false);

      await initInteractive({ dir });

      expect(ran[1]).toBe(
        "npx suss extract -f hono -f fetch -f node -o summaries/code.json",
      );
    });

    it("holds the commands back when the first run is declined", async () => {
      answers.push(true, false, false, false);

      await initInteractive({ dir });

      expect(ran).toHaveLength(1);
      expect(output()).toContain("When you are ready");
      expect(output()).toContain("suss extract -f hono");
    });

    it("stops and shows the output when a command crashes", async () => {
      runResults.push({ code: 0, output: "installed" });
      runResults.push({ code: 2, output: "Error: cannot find tsconfig" });
      answers.push(true, true, false, false);

      await initInteractive({ dir });

      expect(output()).toContain("failed");
      expect(output()).toContain("cannot find tsconfig");
    });

    it("reads a schema file through contract rather than extract", async () => {
      write(
        "template.yaml",
        "AWSTemplateFormatVersion: '2010-09-09'\nResources:\n  Orders:\n    Type: AWS::DynamoDB::Table\n    Properties:\n      TableName: orders\n",
      );
      answers.push(true, true, false, false);

      await initInteractive({ dir });

      expect(ran.join("\n")).toContain(
        "npx suss contract --from cloudformation",
      );
    });
  });

  it("changes nothing when the install question is cancelled", async () => {
    project(".", "api", ["hono"]);
    answers.push(cancelled);

    const code = await initInteractive({ dir });

    expect(code).toBe(0);
    expect(output()).toContain("Left everything as it was");
    expect(fs.existsSync(path.join(dir, ".sussignore.json"))).toBe(false);
  });

  describe("with --write", () => {
    function projectFile(): { read: Array<Record<string, unknown>> } {
      return JSON.parse(fs.readFileSync(path.join(dir, "suss.json"), "utf8"));
    }

    it("prints the commands, then writes suss.json without asking", async () => {
      project(".", "api", ["hono"]);

      const text = await printedBy(() => initInteractive({ dir, write: true }));

      expect(text).toContain("suss extract -f hono");
      expect(text).toContain("Wrote suss.json");
      expect(shown).toEqual([]);
      expect(projectFile().read).toContainEqual(
        expect.objectContaining({
          kind: "extract",
          packs: expect.arrayContaining(["hono"]),
        }),
      );
    });

    it("leaves a suss.json that is already there alone, and says so", async () => {
      project(".", "api", ["hono"]);
      write("suss.json", '{ "version": 1, "read": [] }\n');

      const text = await printedBy(() => initInteractive({ dir, write: true }));

      expect(text).toContain("suss.json is already here");
      expect(text).toContain("--overwrite");
      expect(fs.readFileSync(path.join(dir, "suss.json"), "utf8")).toBe(
        '{ "version": 1, "read": [] }\n',
      );
    });

    it("replaces that suss.json when --overwrite asks it to", async () => {
      project(".", "api", ["hono"]);
      write("suss.json", '{ "version": 1, "read": [] }\n');

      await printedBy(() =>
        initInteractive({ dir, write: true, overwrite: true }),
      );

      expect(projectFile().read).toHaveLength(1);
    });

    it("writes nothing when nothing matched a pack", async () => {
      project(".", "empty", []);

      const text = await printedBy(() => initInteractive({ dir, write: true }));

      expect(text).toContain("init didn't write anything");
      expect(fs.existsSync(path.join(dir, "suss.json"))).toBe(false);
    });

    it("writes one suss.json for every package in a workspace, with each contract's path from the root", async () => {
      write(
        "package.json",
        JSON.stringify({ name: "root", workspaces: ["packages/*"] }),
      );
      project("packages/api", "@acme/api", ["hono"]);
      write(
        "packages/api/openapi.yaml",
        `{ "openapi": "3.0.0", ${OPENAPI_PATHS_JSON} }`,
      );
      project("packages/web", "@acme/web", ["@apollo/client"]);

      await printedBy(() => initInteractive({ dir, write: true }));

      const read = projectFile().read;
      expect(read).toContainEqual({
        kind: "contract",
        from: "openapi",
        file: path.join("packages", "api", "openapi.yaml"),
      });
      const packs = read
        .filter((entry) => entry.kind === "extract")
        .map((entry) => entry.packs);
      expect(packs).toEqual([
        expect.arrayContaining(["hono"]),
        expect.arrayContaining(["apollo-client"]),
      ]);
    });

    it("writes AGENTS.md when no instruction file exists and keeps it byte-identical on rerun", async () => {
      project(".", "api", ["hono"]);

      const first = await printedBy(() =>
        initInteractive({ dir, write: true }),
      );
      const agentsFile = path.join(dir, "AGENTS.md");
      expect(first).toContain("Wrote AGENTS.md with the suss section.");
      const contents = fs.readFileSync(agentsFile, "utf8");
      expect(contents).toContain("<!-- suss:start -->");
      expect(contents).toContain("## suss");
      expect(contents).toContain("- `.`: hono, fetch, node");
      expect(contents).toContain('npx @suss/cli ask "what calls');
      expect(contents).toContain("<!-- suss:end -->");

      const second = await printedBy(() =>
        initInteractive({ dir, write: true }),
      );
      expect(second).toContain("Kept AGENTS.md");
      expect(fs.readFileSync(agentsFile, "utf8")).toBe(contents);
    });

    it("refreshes the suss section even when suss.json is already there and left alone", async () => {
      project(".", "api", ["hono"]);
      write("suss.json", '{ "version": 1, "read": [] }\n');
      write(
        "AGENTS.md",
        "# Team notes\n\n<!-- suss:start -->\noutdated\n<!-- suss:end -->\n\n## Footer\n",
      );

      const text = await printedBy(() => initInteractive({ dir, write: true }));

      expect(text).toContain("suss.json is already here");
      expect(text).toContain("Updated AGENTS.md with the suss section.");
      expect(fs.readFileSync(path.join(dir, "suss.json"), "utf8")).toBe(
        '{ "version": 1, "read": [] }\n',
      );
      const agents = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
      expect(agents.startsWith("# Team notes\n\n<!-- suss:start -->")).toBe(
        true,
      );
      expect(agents.endsWith("<!-- suss:end -->\n\n## Footer\n")).toBe(true);
      expect(agents).not.toContain("outdated");
      expect(agents).toContain("- `.`: hono, fetch, node");
    });

    it("writes a Cursor rule with front matter, leaves a pointer CLAUDE.md alone, and maps TypeScript, Python, Ruby and unread source", async () => {
      fs.mkdirSync(path.join(dir, ".cursor"), { recursive: true });
      write("AGENTS.md", "# Repo guide\n");
      write("CLAUDE.md", "@AGENTS.md\n");
      project("web", "web", ["react"]);
      write(
        "api/pyproject.toml",
        '[project]\nname = "api"\ndependencies = ["fastapi"]\n',
      );
      write("api/main.py", "from fastapi import FastAPI\n");
      write("billing/Gemfile", 'source "https://rubygems.org"\ngem "rails"\n');
      write(
        "billing/Gemfile.lock",
        "GEM\n  specs:\n    rails (7.1.0)\n\nDEPENDENCIES\n  rails\n",
      );
      write(
        "billing/app/controllers/orders_controller.rb",
        "class OrdersController < ActionController::Base\nend\n",
      );
      write(
        "legacy/admin/ui/panel/src/Panel.vue",
        "<template><div /></template>\n",
      );

      const text = await printedBy(() => initInteractive({ dir, write: true }));

      expect(text).toContain("Updated AGENTS.md with the suss section.");
      expect(text).toContain(
        "Wrote .cursor/rules/suss.mdc with the suss section.",
      );
      expect(text).not.toContain("CLAUDE.md");
      expect(fs.readFileSync(path.join(dir, "CLAUDE.md"), "utf8")).toBe(
        "@AGENTS.md\n",
      );

      const rule = fs.readFileSync(
        path.join(dir, ".cursor", "rules", "suss.mdc"),
        "utf8",
      );
      expect(rule.startsWith("---\nalwaysApply: true\n---\n\n")).toBe(true);
      expect(rule).toContain("- `web`: react, fetch, node");
      expect(rule).toContain("- `api`: fastapi");
      expect(rule).toContain("- `billing`: activejob, rails");
      expect(rule).toContain("### Not read by suss");
      expect(rule).toContain(
        "Vue single-file components, a format suss doesn't read",
      );

      // None of the agent-section status lines match initPlan's config or command patterns.
      const statusLines = text
        .split("\n")
        .filter((line) => line.includes("suss section"));
      for (const line of statusLines) {
        expect(line).not.toMatch(/^\s*Write (?:this|that) to [^\s,:]+[,:]/);
        expect(line).not.toMatch(/^ {3}suss\s+(?:extract|contract|check)\b/);
        expect(line).not.toMatch(
          /reads nothing until|Write that to|leaves? .* out/,
        );
      }
    });
  });

  describe("with a link that leads out of the repository", () => {
    let outside: string;

    beforeEach(() => {
      outside = fs.mkdtempSync(path.join(os.tmpdir(), "suss-init-outside-"));
      fs.writeFileSync(path.join(outside, "notes.md"), "mine\n");
    });

    afterEach(() => {
      expect(fs.readdirSync(outside)).toEqual(["notes.md"]);
      expect(fs.readFileSync(path.join(outside, "notes.md"), "utf8")).toBe(
        "mine\n",
      );
      fs.rmSync(outside, { recursive: true });
    });

    /** Makes each file or folder of the project a link to one in `outside`. */
    function links(places: Record<string, string>): void {
      for (const [at, to] of Object.entries(places)) {
        fs.mkdirSync(path.dirname(path.join(dir, at)), { recursive: true });
        fs.symlinkSync(path.join(outside, to), path.join(dir, at));
      }
    }

    it("writes the other files with --write, and says which ones it left alone", async () => {
      project(".", "api", ["hono"]);
      write("CLAUDE.md", "# Notes\n");
      links({ "AGENTS.md": "notes.md", ".cursor": "", "suss.json": "gone" });

      const text = await printedBy(() => initInteractive({ dir, write: true }));

      const why = "is a link that leads out of the repository.";
      expect(text).toContain(`Left AGENTS.md alone, because it ${why}`);
      expect(text).toContain(`Left suss.json alone, because it ${why}`);
      expect(text).toContain(
        `Left ${path.join(".cursor", "rules", "suss.mdc")} alone, because .cursor ${why}`,
      );
      expect(text).toContain("Updated CLAUDE.md with the suss section.");
    });

    it("doesn't replace a linked suss.json with --overwrite", async () => {
      project(".", "api", ["hono"]);
      links({ "suss.json": "notes.md" });

      const text = await printedBy(() =>
        initInteractive({ dir, write: true, overwrite: true }),
      );

      expect(text).toContain("Left suss.json alone");
    });

    it("leaves a linked pack config alone and writes the rest", async () => {
      write("Gemfile", 'source "https://rubygems.org"\ngem "rails"\n');
      write(
        "Gemfile.lock",
        "GEM\n  specs:\n    rails (7.1.0)\n\nDEPENDENCIES\n  rails\n",
      );
      write("config/database.yml", "default: &default\n  adapter: mysql2\n");
      write(
        "app/controllers/application_controller.rb",
        "class ApplicationController < ActionController::Base\nend\n",
      );
      links({ "suss.activerecord.json": "gone" });

      const text = await printedBy(() => initInteractive({ dir, write: true }));

      expect(text).toContain("Left suss.activerecord.json alone");
      expect(text).toContain("Wrote suss.json");
    });

    it("asks only about what it can write in the guided form", async () => {
      project(".", "api", ["hono"]);
      links({
        ".sussignore.json": "gone",
        ".github": "",
        summaries: "",
        "AGENTS.md": "notes.md",
      });
      // install: yes, first run: yes, project file: yes
      answers.push(true, true, true);

      await initInteractive({ dir });

      expect(ran).toEqual(["npm install --save-dev --loglevel http @suss/cli"]);
      for (const file of [
        ".sussignore.json",
        path.join(".github", "workflows", "suss.yml"),
        path.join("summaries", "code.json"),
        "AGENTS.md",
      ]) {
        expect(output()).toContain(`Left ${file} alone`);
      }
      expect(output()).toContain("Wrote suss.json");
      expect(answers).toEqual([]);
    });
  });

  it("writes the other files when a file is where a folder should be", async () => {
    project(".", "api", ["hono"]);
    write("CLAUDE.md", "# Notes\n");
    write(".cursor/rules", "mine");

    const text = await printedBy(() => initInteractive({ dir, write: true }));

    expect(text).toContain(
      `Left ${path.join(".cursor", "rules", "suss.mdc")} alone, because ${path.join(".cursor", "rules")} can't be opened as a folder (not a directory).`,
    );
    expect(text).toContain("Updated CLAUDE.md with the suss section.");
    expect(text).toContain("Wrote suss.json");
  });

  it("writes through a link that stays in the repository", async () => {
    project(".", "api", ["hono"]);
    write("docs/agents.md", "# Notes\n");
    fs.symlinkSync(path.join("docs", "agents.md"), path.join(dir, "AGENTS.md"));
    fs.symlinkSync("AGENTS.md", path.join(dir, "CLAUDE.md"));

    const text = await printedBy(() => initInteractive({ dir, write: true }));

    expect(text).toContain("Updated AGENTS.md with the suss section.");
    expect(text).not.toContain("alone, because");
    expect(fs.lstatSync(path.join(dir, "AGENTS.md")).isSymbolicLink()).toBe(
      true,
    );
    expect(fs.readFileSync(path.join(dir, "docs/agents.md"), "utf8")).toMatch(
      /^# Notes\n\n<!-- suss:start -->/,
    );
  });

  describe("with a suss.json that lists a pack by a path", () => {
    beforeEach(() => {
      project(".", "api", ["hono"]);
      write(
        "suss.json",
        JSON.stringify({
          version: 1,
          read: [
            { kind: "extract", language: "typescript", packs: ["./pack.mjs"] },
          ],
        }),
      );
    });

    it.each([{}, { plain: true }, { write: true }])(
      "stops with the error the other commands give: %j",
      async (options) => {
        await expect(initInteractive({ dir, ...options })).rejects.toThrow(
          "isn't the name of a package",
        );
        expect(fs.existsSync(path.join(dir, "AGENTS.md"))).toBe(false);
      },
    );

    it("replaces the file with --overwrite", async () => {
      await printedBy(() =>
        initInteractive({ dir, write: true, overwrite: true }),
      );

      const written = fs.readFileSync(path.join(dir, "suss.json"), "utf8");
      expect(written).toContain("hono");
      expect(written).not.toContain("pack.mjs");
    });
  });

  describe("without a terminal", () => {
    it("prints the commands instead of asking", async () => {
      project(".", "api", ["hono"]);
      const written: string[] = [];
      const spy = vi
        .spyOn(process.stdout, "write")
        .mockImplementation((chunk) => {
          written.push(String(chunk));
          return true;
        });

      const code = await initInteractive({ dir, plain: true });
      spy.mockRestore();

      expect(code).toBe(0);
      expect(written.join("")).toContain("hono");
      expect(shown).toEqual([]);
    });

    it("labels each package when the workspace holds several", async () => {
      write(
        "package.json",
        JSON.stringify({ name: "root", workspaces: ["packages/*"] }),
      );
      project("packages/api", "@acme/api", ["hono"]);
      project("packages/web", "@acme/web", ["@apollo/client"]);

      const written: string[] = [];
      const spy = vi
        .spyOn(process.stdout, "write")
        .mockImplementation((chunk) => {
          written.push(String(chunk));
          return true;
        });

      await initInteractive({ dir, plain: true });
      spy.mockRestore();

      const text = written.join("");
      expect(text).toContain("packages/api");
      expect(text).toContain("packages/web");
    });

    it("reads a Python service beside the npm workspace", async () => {
      write(
        "package.json",
        JSON.stringify({ name: "root", workspaces: ["frontend"] }),
      );
      write("pyproject.toml", '[tool.uv.workspace]\nmembers = ["backend"]\n');
      project("frontend", "frontend", ["axios"]);
      write(
        "backend/pyproject.toml",
        '[project]\nname = "app"\ndependencies = ["fastapi[standard]>=0.100", "sqlmodel"]\n',
      );
      write("backend/app/main.py", "from fastapi import FastAPI\n");

      const written: string[] = [];
      const spy = vi
        .spyOn(process.stdout, "write")
        .mockImplementation((chunk) => {
          written.push(String(chunk));
          return true;
        });

      await initInteractive({ dir, plain: true });
      spy.mockRestore();

      const text = written.join("");
      expect(text).toMatch(/^ {2}frontend\s+axios/m);
      expect(text).toMatch(/^ {2}backend\s+fastapi, sqlmodel$/m);
      expect((await reasonsByProject()).backend).toContain(
        "fastapi in pyproject.toml",
      );
      expect(text).not.toContain("could not tell which packs");
    });

    it("reads the Rails app at the root of a workspace that lists its frontend packages", async () => {
      write(
        "package.json",
        JSON.stringify({ name: "root", workspaces: ["frontend/*"] }),
      );
      project("frontend/web", "web", ["axios"]);
      write("Gemfile", 'source "https://rubygems.org"\ngem "railties"\n');
      write(
        "Gemfile.lock",
        "GEM\n  specs:\n    railties (8.0.0)\n\nDEPENDENCIES\n  railties\n",
      );
      write(
        "app/controllers/application_controller.rb",
        "class ApplicationController < ActionController::Base\nend\n",
      );

      const written: string[] = [];
      const spy = vi
        .spyOn(process.stdout, "write")
        .mockImplementation((chunk) => {
          written.push(String(chunk));
          return true;
        });

      await initInteractive({ dir, plain: true });
      spy.mockRestore();

      const text = written.join("");
      expect(text).toMatch(/^ {2}frontend\/web\s+axios/m);
      expect(text).toMatch(/^ {2}\.\s+.*\brails\b/m);
      expect((await reasonsByProject())["."]).toContain(
        "railties in Gemfile.lock",
      );
      expect(text).toContain("suss extract --lang ruby -f rails");
    });

    it("reads a Python service and a Ruby service under a root with no manifest", async () => {
      write(
        "api/pyproject.toml",
        '[project]\nname = "api"\ndependencies = ["flask-restx"]\n',
      );
      write("api/app.py", "from flask_restx import Api\n");
      write("web/Gemfile", 'source "https://rubygems.org"\ngem "rails"\n');
      write(
        "web/Gemfile.lock",
        "GEM\n  specs:\n    rails (7.1.0)\n\nDEPENDENCIES\n  rails\n",
      );
      write(
        "web/app/controllers/application_controller.rb",
        "class ApplicationController < ActionController::Base\nend\n",
      );

      const written: string[] = [];
      const spy = vi
        .spyOn(process.stdout, "write")
        .mockImplementation((chunk) => {
          written.push(String(chunk));
          return true;
        });

      await initInteractive({ dir, plain: true });
      spy.mockRestore();

      const text = written.join("");
      expect(text).toMatch(/^ {2}api\s+flask-restx/m);
      expect(text).toMatch(/^ {2}web\s+.*\brails\b/m);
      const reasons = await reasonsByProject();
      expect(reasons.api).toContain("flask-restx in pyproject.toml");
      expect(reasons.web).toContain("rails in Gemfile.lock");
      expect(text).not.toContain("could not tell which packs");
    });

    it("prints the empty report when nothing matched", async () => {
      project(".", "empty", []);
      const written: string[] = [];
      const spy = vi
        .spyOn(process.stdout, "write")
        .mockImplementation((chunk) => {
          written.push(String(chunk));
          return true;
        });

      await initInteractive({ dir, plain: true });
      spy.mockRestore();

      expect(written.join("")).not.toBe("");
    });
  });
});
