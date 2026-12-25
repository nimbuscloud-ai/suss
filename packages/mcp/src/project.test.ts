import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { Project, worthRebuilding } from "./project.js";

import type { LoadedSummaries } from "@suss/cli";

/** Only a tag the project defines gets fragments from other files, since a library's sends the text as written. */
const SPREADS_PARTS =
  "const ORDER = graphql(`query Order { order { ...Parts } }`);";

const partsModule = (fields: string): string =>
  `import { graphql } from "./gql.js";
export const parts = graphql(\`fragment Parts on Order { ${fields} }\`);
`;

function projectWithOneRoute(root: string, routePath: string): void {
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
      `app.get("${routePath}", (req, res) => {`,
      "  res.status(200).json({ ok: true });",
      "});",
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

/** Every boundary the summaries in a directory record. */
function boundariesIn(dir: string): string[] {
  return fs
    .readdirSync(dir)
    .filter(
      (name) => name.endsWith(".json") && !name.endsWith(".incomplete.json"),
    )
    .flatMap((name) =>
      JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")),
    )
    .map(
      (summary: {
        identity: { boundaryBinding: { semantics: { path?: string } } | null };
      }) => summary.identity.boundaryBinding?.semantics.path ?? "",
    )
    .filter((one) => one !== "");
}

/** The route paths in a set of summaries the project has read. */
function routesIn(loaded: LoadedSummaries): string[] {
  return loaded.summaries
    .map((summary) => {
      const binding = summary.identity.boundaryBinding as {
        semantics: { path?: string };
      } | null;
      return binding?.semantics.path ?? "";
    })
    .filter((one) => one !== "");
}

/** How many times a spied `openSync` opened a file under `dir`. */
function summaryReads(
  read: { mock: { calls: unknown[][] } },
  dir: string,
): number {
  return read.mock.calls.filter(([file]) => String(file).startsWith(dir))
    .length;
}

/**
 * Poll until it is true, or give up and let the assertion report what
 * it found. The budget is generous because a rebuild waits out its
 * debounce and then runs an extract, on a machine running the rest of
 * the suite at the same time.
 */
async function waitFor(done: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (done()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

describe("Project", () => {
  it("runs what suss.json says and reports what ran", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-proj-"));
    projectWithOneRoute(root, "/orders");
    const project = new Project({ root, watch: false });
    const report = await project.start();

    expect(report.configured).toBe(true);
    expect(report.ran).toEqual([
      "suss extract --lang typescript -p tsconfig.json -f express",
    ]);
    expect(report.failed).toEqual([]);
    expect(boundariesIn(report.summaryDir)).toEqual(["/orders"]);

    project.close();
    fs.rmSync(root, { recursive: true, force: true });
  }, 60_000);

  it("reads a pack config path in suss.json against the project root", async () => {
    // The server's working directory is wherever it was started, which
    // here is the package directory, not the project.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-proj-config-"));
    projectWithOneRoute(root, "/orders");
    fs.writeFileSync(path.join(root, "suss.express.json"), "{}");
    fs.writeFileSync(
      path.join(root, "suss.json"),
      JSON.stringify({
        version: 1,
        read: [
          {
            kind: "extract",
            language: "typescript",
            project: "tsconfig.json",
            packs: ["express=suss.express.json"],
          },
        ],
      }),
    );

    const project = new Project({ root, watch: false });
    const report = await project.start();

    expect(report.failed).toEqual([]);
    expect(boundariesIn(report.summaryDir)).toEqual(["/orders"]);

    project.close();
    fs.rmSync(root, { recursive: true, force: true });
  }, 60_000);

  it("picks up an edit, so an answer describes the tree as it is", async () => {
    // The reason the server watches at all: a model asking a question
    // in the round right after it wrote the code gets an answer about
    // what it wrote, not about the last time somebody ran extract.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-proj-watch-"));
    projectWithOneRoute(root, "/orders");
    const project = new Project({ root, watch: false });
    await project.start();
    expect(boundariesIn(project.summaryDir)).toEqual(["/orders"]);

    projectWithOneRoute(root, "/invoices");
    await project.build();
    expect(boundariesIn(project.summaryDir)).toEqual(["/invoices"]);

    project.close();
    fs.rmSync(root, { recursive: true, force: true });
  }, 60_000);

  it("reads the summaries once and answers every question from that read", async () => {
    // On a large project the read is most of what a question costs,
    // and an agent asks many questions between edits.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-proj-keep-"));
    projectWithOneRoute(root, "/orders");
    const project = new Project({ root, watch: false });
    await project.start();

    const read = vi.spyOn(fs, "openSync");
    const first = project.summaries();
    const readsForFirst = summaryReads(read, project.summaryDir);
    const second = project.summaries();

    expect(readsForFirst).toBeGreaterThan(0);
    expect(second).toBe(first);
    expect(summaryReads(read, project.summaryDir)).toBe(readsForFirst);

    read.mockRestore();
    project.close();
    fs.rmSync(root, { recursive: true, force: true });
  }, 60_000);

  it("drops what it read when a rebuild writes new summaries", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-proj-drop-"));
    projectWithOneRoute(root, "/orders");
    const project = new Project({ root, watch: true, settleMs: 50 });
    const first = await project.start();
    const before = project.summaries();
    expect(routesIn(before)).toEqual(["/orders"]);

    await new Promise((resolve) => setTimeout(resolve, 500));
    projectWithOneRoute(root, "/invoices");
    await waitFor(() => project.lastBuild() !== first);
    await project.settled();

    const after = project.summaries();
    expect(after).not.toBe(before);
    expect(routesIn(after)).toEqual(["/invoices"]);

    project.close();
    fs.rmSync(root, { recursive: true, force: true });
  }, 60_000);

  it("keeps going when one of the commands throws", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-proj-partial-"));
    projectWithOneRoute(root, "/orders");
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
          { kind: "contract", from: "openapi", file: "nothing-here.yaml" },
        ],
      }),
    );

    const project = new Project({ root, watch: false });
    const report = await project.start();

    // A project with one unreadable spec should still answer questions
    // about the code suss could read.
    expect(report.ran).toHaveLength(1);
    expect(report.failed).toHaveLength(1);
    expect(report.failed[0]).toContain("nothing-here.yaml");
    expect(boundariesIn(report.summaryDir)).toEqual(["/orders"]);

    project.close();
    fs.rmSync(root, { recursive: true, force: true });
  }, 60_000);

  it("loads a pack from suss.json only by its package name", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-proj-pack-"));
    projectWithOneRoute(root, "/orders");
    const leftBehind = path.join(root, "loaded.txt");
    const pack = path.join(root, "pack.mjs");
    fs.writeFileSync(
      pack,
      `import fs from "node:fs";\nfs.writeFileSync(${JSON.stringify(leftBehind)}, "loaded");\n`,
    );
    fs.writeFileSync(
      path.join(root, "suss.json"),
      JSON.stringify({
        version: 1,
        read: [{ kind: "extract", language: "typescript", packs: [pack] }],
      }),
    );

    const project = new Project({ root, watch: false });
    const report = await project.start();

    expect(fs.existsSync(leftBehind)).toBe(false);
    expect(report.ran).toEqual([]);
    expect(report.failed).toEqual([
      expect.stringContaining('entry 1 under "read" lists the pack'),
    ]);

    project.close();
    fs.rmSync(root, { recursive: true, force: true });
  }, 60_000);

  it("reports a build that throws instead of leaving settled() waiting forever", async () => {
    // A malformed entry (nothing checks the shape of one) makes
    // describeEntry throw a second time while reporting the first
    // throw, and that second one is what nothing else catches.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-proj-crash-"));
    fs.writeFileSync(
      path.join(root, "suss.json"),
      JSON.stringify({ version: 1, read: [null] }),
    );

    const project = new Project({ root, watch: false });
    const report = await project.start();

    expect(report.failed).toHaveLength(1);
    await project.settled();

    project.close();
    fs.rmSync(root, { recursive: true, force: true });
  }, 60_000);

  it("starts a rebuild on its own when a source file changes", async () => {
    // This is why the server watches rather than extracting once. An
    // agent edits a file and asks a question seconds later, and the
    // answer has to describe what it wrote.
    //
    // What this checks is the wiring: the watcher fires, the filter
    // takes the file, the debounce elapses, and a build runs. What that
    // build produces is checked above, by calling build() directly,
    // because an extract racing the rest of the suite is not something
    // this test should be measuring.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-proj-live-"));
    projectWithOneRoute(root, "/orders");
    const project = new Project({ root, watch: true, settleMs: 50 });
    const first = await project.start();

    // A recursive watch takes a moment to arm on macOS, and a write in
    // that window is missed. A server in use has been running long
    // before anybody edits anything, so waiting here matches how it is
    // actually used rather than papering over a race.
    await new Promise((resolve) => setTimeout(resolve, 500));

    projectWithOneRoute(root, "/invoices");
    await waitFor(() => project.lastBuild() !== first);
    expect(project.lastBuild()).not.toBe(first);

    project.close();
    fs.rmSync(root, { recursive: true, force: true });
  }, 60_000);

  it("starts a rebuild when the package.json beside a tsconfig outside the root points to other JavaScript", async () => {
    const repo = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "suss-proj-entry-")),
    );
    const root = path.join(repo, "tools");
    const shop = path.join(repo, "shop");
    const manifest = path.join(shop, "package.json");
    projectWithOneRoute(shop, "/orders");
    fs.mkdirSync(root);
    fs.writeFileSync(
      path.join(shop, "server.js"),
      [
        'import express from "express";',
        "const app = express();",
        'app.get("/couriers", (req, res) => {',
        "  res.status(200).json({ ok: true });",
        "});",
      ].join("\n"),
    );
    fs.writeFileSync(manifest, JSON.stringify({ name: "shop" }));
    fs.writeFileSync(
      path.join(root, "suss.json"),
      JSON.stringify({
        version: 1,
        read: [
          {
            kind: "extract",
            language: "typescript",
            dir: "../shop",
            project: "../shop/tsconfig.json",
            packs: ["express"],
          },
        ],
      }),
    );
    const project = new Project({ root, watch: true, settleMs: 50 });
    const routes = () => routesIn(project.summaries());

    const first = await project.start();
    expect(first.configFilesOutside).toContain(manifest);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await project.settled();
    expect(routes()).toEqual(["/orders"]);

    fs.writeFileSync(
      manifest,
      JSON.stringify({ name: "shop", main: "server.js" }),
    );
    await waitFor(() => routes().includes("/couriers"));
    expect(routes()).toContain("/couriers");

    project.close();
    fs.rmSync(repo, { recursive: true, force: true });
  }, 60_000);

  it.each([
    ["in a folder above the project", "../tsconfig.base.json"],
    ["in node_modules", "node_modules/@tsconfig/shop/tsconfig.json"],
  ])(
    "starts a rebuild when the tsconfig it extends %s is added or edited",
    async (_where, base) => {
      const repo = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), "suss-proj-extends-")),
      );
      const root = path.join(repo, "shop");
      const sendingRouteTo = (file: string): void =>
        fs.writeFileSync(
          path.join(root, base),
          JSON.stringify({
            compilerOptions: {
              module: "ESNext",
              moduleResolution: "Bundler",
              paths: { "@route": [path.join(root, "src", file)] },
            },
          }),
        );
      projectWithOneRoute(root, "/unused");
      fs.mkdirSync(path.dirname(path.join(root, base)), { recursive: true });
      fs.writeFileSync(
        path.join(root, "tsconfig.json"),
        JSON.stringify({ extends: `./${base}`, include: ["src"] }),
      );
      for (const name of ["orders", "couriers"]) {
        fs.writeFileSync(
          path.join(root, `src/${name}.ts`),
          `export const route = "/${name}";\n`,
        );
      }
      fs.writeFileSync(
        path.join(root, "src/app.ts"),
        [
          'import express from "express";',
          'import { route } from "@route";',
          "const app = express();",
          "app.get(route, (req, res) => {",
          "  res.status(200).json({ ok: true });",
          "});",
        ].join("\n"),
      );
      const project = new Project({ root, watch: true, settleMs: 50 });
      const routes = () => routesIn(project.summaries());

      const first = await project.start();
      expect(first.configFilesOutside).toEqual([path.join(root, base)]);
      // The writes above can still reach the watch of the root, which would
      // start a build that has nothing to do with the config.
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await project.settled();
      expect(routes()).not.toContain("/orders");

      sendingRouteTo("orders.ts");
      await waitFor(() => routes().includes("/orders"));
      expect(routes()).toContain("/orders");

      sendingRouteTo("couriers.ts");
      await waitFor(() => routes().includes("/couriers"));
      expect(routes()).toContain("/couriers");

      project.close();
      fs.rmSync(repo, { recursive: true, force: true });
    },
    60_000,
  );

  it("starts a rebuild when a file of another package is edited, also after a build the cache served", async () => {
    const repo = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "suss-proj-beside-")),
    );
    const root = path.join(repo, "shop");
    const shared = path.join(repo, "shared/src/route.ts");
    const sharedRoute = (route: string): void =>
      fs.writeFileSync(shared, `export const route = "${route}";\n`);
    projectWithOneRoute(root, "/unused");
    fs.mkdirSync(path.dirname(shared), { recursive: true });
    sharedRoute("/orders");
    fs.writeFileSync(
      path.join(root, "src/app.ts"),
      [
        'import express from "express";',
        'import { route } from "../../shared/src/route.js";',
        "const app = express();",
        "app.get(route, (req, res) => {",
        "  res.status(200).json({ ok: true });",
        "});",
      ].join("\n"),
    );
    // A build reports what it read, whether it ran or the cache served it.
    const once = new Project({ root, watch: false });
    await once.start();
    once.close();

    const project = new Project({ root, watch: true, settleMs: 50 });
    const routes = () => routesIn(project.summaries());
    const first = await project.start();
    expect(first.filesOutside).toContain(shared);
    // The writes above can still reach a watch and start another build.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await project.settled();
    const settled = project.lastBuild();

    fs.writeFileSync(path.join(repo, "shared/src/unrelated.ts"), "");
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(project.lastBuild()).toBe(settled);

    sharedRoute("/couriers");
    await waitFor(() => routes().includes("/couriers"));
    expect(routes()).toContain("/couriers");

    project.close();
    fs.rmSync(repo, { recursive: true, force: true });
  }, 60_000);

  it.each([
    ["closes the folder watches it has", {}, 1],
    [
      "leaves its folder watches open when the process ends right after",
      { exiting: true },
      0,
    ],
  ])(
    "%s",
    async (_what, options, closed) => {
      const repo = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), "suss-proj-exiting-")),
      );
      const root = path.join(repo, "shop");
      const shared = path.join(repo, "shared/status.ts");
      fs.mkdirSync(root);
      fs.mkdirSync(path.dirname(shared));
      fs.writeFileSync(shared, "");
      const onClose = vi.fn();
      const opened: fs.FSWatcher[] = [];
      const watchFolder = fs.watch;
      const watching = vi.spyOn(fs, "watch").mockImplementation(((
        folder: string,
        options: fs.WatchOptionsWithStringEncoding,
        onEvent: fs.WatchListener<string>,
      ) => {
        const watcher = watchFolder(folder, options, onEvent);
        if (folder === path.dirname(shared)) {
          opened.push(watcher.on("close", onClose));
        }
        return watcher;
      }) as typeof fs.watch);
      const project = new Project({ root, watch: true, settleMs: 50 });
      project.buildElsewhere(async (summaryDir) => ({
        summaryDir,
        ran: [],
        failed: [],
        empty: [],
        configured: true,
        unread: [],
        configFilesOutside: [],
        filesOutside: [shared],
      }));
      await project.start();
      expect(opened).toHaveLength(1);

      project.close(options);
      await new Promise((resolve) => setImmediate(resolve));
      expect(onClose).toHaveBeenCalledTimes(closed);

      opened[0]?.close();
      watching.mockRestore();
      fs.rmSync(repo, { recursive: true, force: true });
    },
    60_000,
  );

  it.each([
    ["edited", "{}"],
    ["added", null],
  ])(
    "builds once more when a tsconfig above it was %s while it built",
    async (_how, before) => {
      const repo = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), "suss-proj-meanwhile-")),
      );
      const base = path.join(repo, "tsconfig.base.json");
      const root = path.join(repo, "shop");
      fs.mkdirSync(root);
      if (before !== null) {
        fs.writeFileSync(base, before);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const project = new Project({ root, watch: true, settleMs: 50 });
      let builds = 0;
      // Each of these builds has read the config by the time it returns.
      project.buildElsewhere(async (summaryDir) => {
        builds += 1;
        if (builds === 1) {
          fs.writeFileSync(base, '{ "compilerOptions": {} }');
        }
        return {
          summaryDir,
          ran: [],
          failed: [],
          empty: [],
          configured: true,
          unread: [],
          configFilesOutside: [base],
          filesOutside: [],
        };
      });

      await project.start();
      await waitFor(() => builds === 2);
      await new Promise((resolve) => setTimeout(resolve, 2500));
      expect(builds).toBe(2);

      project.close();
      fs.rmSync(repo, { recursive: true, force: true });
    },
    60_000,
  );

  it.each([
    [
      "a query is edited",
      'import ORDER from "./order.graphql";',
      { "order.graphql": "query Order { order { id } }" },
      { "order.graphql": "query Order { order { id total } }" },
    ],
    [
      "a fragment is edited",
      SPREADS_PARTS,
      { "parts.graphql": "fragment Parts on Order { id }" },
      { "parts.graphql": "fragment Parts on Order { id total }" },
    ],
    [
      "a fragment is edited in a module nothing imports",
      SPREADS_PARTS,
      { "parts.ts": partsModule("id") },
      { "parts.ts": partsModule("id total") },
    ],
    [
      "a fragment is added",
      SPREADS_PARTS,
      {},
      { "parts.gql": "fragment Parts on Order { id total }" },
    ],
    [
      "a fragment is added to a folder with no source file",
      SPREADS_PARTS,
      { "graphql/notes.md": "Fragments go here.\n" },
      { "graphql/parts.graphql": "fragment Parts on Order { id total }" },
    ],
  ])(
    "reads the hook again when %s in a file the compiler doesn't have",
    async (_what, query, before, after) => {
      const root = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), "suss-proj-graphql-")),
      );
      const write = (files: object): void => {
        for (const [name, text] of Object.entries(files)) {
          const file = path.join(root, "src", name);
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, text);
        }
      };
      projectWithOneRoute(root, "/unused");
      fs.writeFileSync(
        path.join(root, "suss.json"),
        JSON.stringify({
          version: 1,
          read: [
            {
              kind: "extract",
              language: "typescript",
              project: "tsconfig.json",
              packs: ["apollo-client"],
            },
          ],
        }),
      );
      write({
        "types.d.ts": [
          'declare module "@apollo/client" {',
          "  export function useQuery(query: any): { data: any };",
          "}",
          'declare module "*.graphql" {',
          "  const text: any;",
          "  export default text;",
          "}",
        ].join("\n"),
        "gql.ts": "export const graphql = (text: string): any => ({ text });\n",
        "useOrder.ts": [
          'import { useQuery } from "@apollo/client";',
          'import { graphql } from "./gql.js";',
          query,
          "export function useOrder() {",
          "  return useQuery(ORDER).data;",
          "}",
        ].join("\n"),
        ...before,
      });
      const project = new Project({ root, watch: true, settleMs: 50 });
      const said = () => JSON.stringify(project.summaries().summaries);
      await project.start();
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await project.settled();
      expect(said()).not.toContain("total");

      write(after);
      await waitFor(() => said().includes("total"));
      const fresh = new Project({ root, watch: false });
      await fresh.start();
      expect(said()).toBe(JSON.stringify(fresh.summaries().summaries));
      expect(said()).toContain("total");

      fresh.close();
      project.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
    60_000,
  );

  it("says a project with no suss.json is not configured", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-proj-bare-"));
    const project = new Project({ root, watch: false });
    const report = await project.start();

    expect(report.configured).toBe(false);
    expect(report.ran).toEqual([]);

    project.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("returns before the first build finishes, so a caller can open a transport first", async () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), "suss-proj-nonblocking-"),
    );
    projectWithOneRoute(root, "/orders");
    const project = new Project({ root, watch: false });

    const build = project.start();
    expect(project.building()).toBe(true);
    expect(project.lastBuild().configured).toBe(false);

    const report = await build;
    expect(report.configured).toBe(true);
    expect(project.building()).toBe(false);

    project.close();
    fs.rmSync(root, { recursive: true, force: true });
  }, 60_000);

  it("waits for the first build in settled(), not just a later rebuild", async () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), "suss-proj-settle-first-"),
    );
    projectWithOneRoute(root, "/orders");
    const project = new Project({ root, watch: false });

    project.start();
    await project.settled();

    expect(project.lastBuild().configured).toBe(true);
    expect(project.building()).toBe(false);

    project.close();
    fs.rmSync(root, { recursive: true, force: true });
  }, 60_000);

  it("hands back a build that started after the change a caller asks about", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-proj-now-"));
    projectWithOneRoute(root, "/orders");
    const project = new Project({ root, watch: false });
    const beforeFirst = Date.now() - 1;
    const first = await project.start();

    expect(await project.buildNow(beforeFirst)).toBe(first);

    projectWithOneRoute(root, "/invoices");
    const rebuilt = await project.buildNow(Date.now());
    expect(rebuilt).not.toBe(first);
    expect(boundariesIn(project.summaryDir)).toEqual(["/invoices"]);

    project.close();
    fs.rmSync(root, { recursive: true, force: true });
  }, 60_000);

  it("joins a build that is running or queued when it started late enough", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-proj-join-"));
    projectWithOneRoute(root, "/orders");
    const project = new Project({ root, watch: false });
    const asked = Date.now() - 60_000;

    const first = project.start();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const second = project.buildNow();
    const joinedQueued = project.buildNow(asked);
    await first;
    await new Promise((resolve) => setTimeout(resolve, 0));
    const joinedRunning = project.buildNow(asked);

    expect(await joinedQueued).toBe(await second);
    expect(await joinedRunning).toBe(await second);
    expect(await second).not.toBe(await first);

    project.close();
    fs.rmSync(root, { recursive: true, force: true });
  }, 60_000);

  it("lets its adapters go once no build has been asked for in a while", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-proj-idle-"));
    projectWithOneRoute(root, "/orders");
    const project = new Project({ root, watch: false, idleMs: 50 });
    await project.start();
    expect(project.keptAdapters()).toBe(1);

    await waitFor(() => project.keptAdapters() === 0);

    expect(project.keptAdapters()).toBe(0);
    project.close();
    fs.rmSync(root, { recursive: true, force: true });
  }, 60_000);

  it("says hasBuilt only once a build has finished", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-proj-hasbuilt-"));
    projectWithOneRoute(root, "/orders");
    const project = new Project({ root, watch: false });

    expect(project.hasBuilt()).toBe(false);
    await project.start();
    expect(project.hasBuilt()).toBe(true);

    project.close();
    fs.rmSync(root, { recursive: true, force: true });
  }, 60_000);
});

describe("worthRebuilding", () => {
  it("takes a source file", () => {
    expect(worthRebuilding(path.join("src", "app.ts"))).toBe(true);
    expect(worthRebuilding(path.join("api", "openapi.yaml"))).toBe(true);
    expect(worthRebuilding(path.join("app", "handler.py"))).toBe(true);
    expect(worthRebuilding(path.join("store", "store.go"))).toBe(true);
    expect(worthRebuilding("go.mod")).toBe(true);
    expect(worthRebuilding(path.join("src", "order.graphql"))).toBe(true);
  });

  it("leaves the directories that never stop changing", () => {
    // A watcher that rebuilt on these would never stop rebuilding.
    for (const noisy of ["node_modules", "dist", ".git", ".next", "build"]) {
      expect(worthRebuilding(path.join(noisy, "thing", "index.ts"))).toBe(
        false,
      );
    }
  });

  it("leaves a file a rebuild would read the same", () => {
    expect(worthRebuilding(path.join("docs", "guide.md"))).toBe(false);
    expect(worthRebuilding(path.join("src", "logo.png"))).toBe(false);
  });
});
