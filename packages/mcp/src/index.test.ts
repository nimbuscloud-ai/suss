import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { createServer } from "./index.js";

/**
 * A project with both sides of one boundary, where the two disagree.
 * The handler returns `total` and the caller reads `currency`.
 */
function writeProject(root: string): void {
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
      'app.get("/orders/:id", (req, res) => {',
      "  res.status(200).json({ id: req.params.id, total: 42 });",
      "});",
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(root, "src/native.ts"),
    [
      'import { publishEntry } from "@acme/ledger-native";',
      "export function push(entry: object): Promise<void> {",
      '  return publishEntry("ledger-queue", entry);',
      "}",
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(root, "src/client.ts"),
    [
      "export async function loadOrder(id: string): Promise<unknown> {",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: this string is TypeScript source for the fixture, and the template is the point. A concatenated path spells the boundary differently and the two sides stop pairing.
      "  const res = await fetch(`/orders/${id}`);",
      "  const order = (await res.json()) as { id: string; currency: string };",
      "  return order.currency;",
      "}",
    ].join("\n"),
  );
  fs.mkdirSync(path.join(root, "intent"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "intent/get-order.intent.yaml"),
    [
      "kind: boundary",
      "name: get-order",
      "purpose: Serve one order to the storefront.",
      "audience: the storefront",
      "source: author",
      "boundary:",
      "  transport: http",
      "  semantics: rest",
      "  method: GET",
      "  path: /orders/:id",
      "transitions:",
      "  - id: served",
      "    when: the order exists",
      "    response:",
      "      status: 200",
    ].join("\n"),
  );
  writeBigIntentFolder(path.join(root, "many-intent"));
  fs.writeFileSync(
    path.join(root, "suss.json"),
    JSON.stringify({
      version: 1,
      read: [
        {
          kind: "extract",
          language: "typescript",
          project: "tsconfig.json",
          packs: ["express", "fetch"],
        },
      ],
    }),
  );
}

/** How many outcomes a tool result shows before it counts the rest. */
const SHOWN = 20;

/**
 * More outcomes than one answer shows, and an uncurated draft beside
 * them, so the answer has to say what it left out and why.
 */
function writeBigIntentFolder(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
  const outcome = (i: number): string[] => [
    `  - id: case-${i}`,
    `    when: the request asks for case ${i}`,
    "    response:",
    "      status: 200",
  ];
  fs.writeFileSync(
    path.join(dir, "cases.intent.yaml"),
    [
      "kind: boundary",
      "name: list-cases",
      "purpose: Serve one case at a time.",
      "audience: the storefront",
      "source: author",
      "boundary:",
      "  transport: http",
      "  semantics: rest",
      "  method: GET",
      "  path: /cases/:id",
      "transitions:",
      ...Array.from({ length: SHOWN + 1 }, (_, i) => outcome(i)).flat(),
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(dir, "report.intent.yaml"),
    [
      "kind: boundary",
      "name: get-report",
      'purpose: ""',
      'audience: ""',
      "source: inferred",
      "boundary:",
      "  transport: http",
      "  semantics: rest",
      "  method: GET",
      "  path: /report",
      "transitions:",
      "  - id: 200-ok",
      "    when: every call reaches this outcome",
      "    response:",
      "      status: 200",
    ].join("\n"),
  );
}

/**
 * A client talking to the server over a linked pair of transports, with
 * the first build already settled. Most tests here check what a tool
 * returns once the project is built, not the startup order itself, so
 * this waits rather than each test racing the build.
 */
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function connect(
  root: string,
): Promise<{ client: Client; close: () => void }> {
  const { server, project } = createServer({ root, watch: false });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  await project.settled();
  return { client, close: () => project.close() };
}

let root: string;
let client: Client;
let closeShared: () => void;

describe("the suss MCP server", () => {
  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-mcp-test-"));
    writeProject(root);
    ({ client, close: closeShared } = await connect(root));
  }, 60_000);

  afterAll(() => {
    closeShared?.();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("reports the version it was published at", async () => {
    // npm_package_version is set when npm runs a script and not when a
    // host starts the binary, so every client that asked used to be
    // told 0.0.0-dev.
    const manifest = JSON.parse(
      fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ) as { version: string };

    const info = client.getServerVersion();
    expect(info?.version).toBe(manifest.version);
    expect(info?.version).not.toBe("0.0.0-dev");
  });

  it("offers the seven tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "suss_ask",
      "suss_boundaries",
      "suss_check",
      "suss_feedback",
      "suss_intent_outcomes",
      "suss_status",
      "suss_stub_draft",
    ]);
  });

  it("says how to ask in the description, since a model reads it before calling", async () => {
    const { tools } = await client.listTools();
    const ask = tools.find((t) => t.name === "suss_ask");
    expect(ask?.description).toContain("what reads <boundary>");
    expect(ask?.description).toContain("why does <unit> reach <boundary>");
  });

  it("says what a finding means in the check description", async () => {
    const { tools } = await client.listTools();
    const check = tools.find((t) => t.name === "suss_check");
    // The half our field tester said he could not write himself.
    expect(check?.description).toContain("unhandledProviderCase");
    expect(check?.description).toContain("nothingPaired");
  });

  it("answers a question about a boundary in the project", async () => {
    const result = await client.callTool({
      name: "suss_ask",
      arguments: { question: "what does src/client.ts reach" },
    });
    const answer = result.structuredContent as {
      found: boolean;
      shape: string;
    };
    expect(answer.found).toBe(true);
    expect(answer.shape).toBe("reaches");
  });

  it("says the question was not one of the eleven, rather than answering nothing", async () => {
    const result = await client.callTool({
      name: "suss_ask",
      arguments: { question: "what is the meaning of this codebase" },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("eleven questions");
  });

  it("drafts a stub skeleton from the project's calls into a package", async () => {
    const result = await client.callTool({
      name: "suss_stub_draft",
      arguments: { package: "@acme/ledger-native" },
    });
    expect(result.isError).toBeUndefined();
    const text = JSON.stringify(result.content);
    expect(text).toContain("Save this to");
    expect(text).toContain("publishEntry");
    expect(text).toContain("performs-call");
  });

  it("lists the outcome ids a PRD scenario can link to", async () => {
    const result = await client.callTool({
      name: "suss_intent_outcomes",
      arguments: {},
    });
    const payload = result.structuredContent as {
      outcomes: Array<{ link: string; boundary: string; description: string }>;
      total: number;
    };
    expect(payload.total).toBe(1);
    expect(payload.outcomes[0].link).toBe("get-order.served");
    expect(payload.outcomes[0].boundary).toBe("GET /orders/{id}");
    expect(payload.outcomes[0].description).toBe(
      "responds 200 when the order exists",
    );
  });

  it("says what it left out: the rest of a long list, and the drafts", async () => {
    const result = await client.callTool({
      name: "suss_intent_outcomes",
      arguments: { intentDir: "many-intent" },
    });
    const payload = result.structuredContent as {
      outcomes: unknown[];
      total: number;
      countsByIntent: Record<string, number>;
      note: string;
    };
    expect(payload.total).toBe(SHOWN + 1);
    expect(payload.outcomes).toHaveLength(SHOWN);
    expect(payload.countsByIntent).toEqual({ "list-cases": SHOWN + 1 });
    expect(payload.note).toContain("1 more outcomes are not shown");
    expect(payload.note).toContain("Left out 1 outcome an uncurated draft");
  });

  it("keeps only the boundaries the filter picks out", async () => {
    const result = await client.callTool({
      name: "suss_intent_outcomes",
      arguments: { intentDir: "many-intent", boundary: "/nothing-here" },
    });
    const payload = result.structuredContent as { total: number };
    expect(payload.total).toBe(0);
  });

  it("says which folder to pass when there is no intent folder", async () => {
    const result = await client.callTool({
      name: "suss_intent_outcomes",
      arguments: { intentDir: "specs" },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("pass intentDir");
  });

  it("says there is nothing to draft for a package the project never calls", async () => {
    const result = await client.callTool({
      name: "suss_stub_draft",
      arguments: { package: "@acme/never-imported" },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("nothing to draft");
  });

  it("compares the two sides and says so, rather than reporting an empty run", async () => {
    const result = await client.callTool({
      name: "suss_check",
      arguments: {},
    });
    const payload = result.structuredContent as {
      groups: unknown[];
      run?: Array<{ kind: string }>;
    };
    expect(Array.isArray(payload.groups)).toBe(true);
    // The handler and the caller are both here and they pair, so no
    // nothingPaired. An empty list with one of those present would mean
    // the run compared nothing, which is a different answer.
    expect(payload.run).toBeUndefined();
  });

  it("takes a confidence to filter by, and no other word for one", async () => {
    const check = (confidence: string) =>
      client.callTool({ name: "suss_check", arguments: { confidence } });

    const high = (await check("high")).structuredContent as {
      groups: Array<{ confidence: string }>;
    };
    expect(high.groups.every((g) => g.confidence === "high")).toBe(true);

    const refused = await check("certain").then(
      (result) => result.isError === true,
      () => true,
    );
    expect(refused).toBe(true);
  });

  it("says nothing is at a boundary this project does not have", async () => {
    const result = await client.callTool({
      name: "suss_check",
      arguments: { boundary: "GET /nowhere" },
    });
    const payload = result.structuredContent as {
      matched: boolean;
      note?: string;
    };
    expect(payload.matched).toBe(false);
    expect(payload.note).toContain("shorter spelling");
  });

  it("lists the boundaries and how they pair", async () => {
    const result = await client.callTool({
      name: "suss_boundaries",
      arguments: {},
    });
    const payload = result.structuredContent as {
      counts: { paired: number };
    };
    expect(payload.counts.paired).toBe(1);
  });

  it("drafts a report on a finding from this project, says nothing was posted, and keeps the project's names out of the link", async () => {
    const checked = await client.callTool({
      name: "suss_check",
      arguments: {},
    });
    const { findings } = checked.structuredContent as {
      findings: Array<Record<string, unknown>>;
    };
    expect(findings.length).toBeGreaterThan(0);

    const result = await client.callTool({
      name: "suss_feedback",
      arguments: {
        kind: "wrong-finding",
        finding: findings[0],
        library: "@acme/ledger-native",
        what: "loadOrder reads currency, and the handler in src/app.ts sends it on another branch.",
      },
    });
    expect(result.isError).toBeUndefined();
    const text = JSON.stringify(result.content);
    expect(text).toContain(
      "Nothing was posted. Show the user the draft and the link below",
    );
    expect(text).toContain("made-up names");

    const report = result.structuredContent as {
      posted: boolean;
      link: string;
      title: string;
      offer: string;
      sections: Array<{ id: string; text: string }>;
    };
    expect(report.posted).toBe(false);
    expect(report.sections.find((s) => s.id === "finding")?.text).toContain(
      "src/client.ts",
    );
    const outgoing = [
      report.link,
      decodeURIComponent(report.link),
      report.title,
      report.offer,
    ].join("\n");
    for (const name of [
      "loadOrder",
      "currency",
      "orders",
      "src/",
      "acme",
      "ledger",
    ]) {
      expect(outgoing).not.toContain(name);
    }
  });

  it.each(["wrong-finding", "missed-bug", "support-request", "crash"])(
    "keeps every made-up name out of a %s link, whatever the agent passes",
    async (kind) => {
      const names = [
        "@acme-internal/ledger",
        "reconcileLedgerEntry",
        "/internal/ledger/:entryId",
        "ledger_entries",
        "/Users/dana/work/ledger/reconcile.py",
      ];
      const result = await client.callTool({
        name: "suss_feedback",
        arguments: {
          kind,
          finding: {
            kind: "reconcileLedgerEntry",
            severity: "ledger_entries",
            description: names.join(" "),
            provider: {
              location: { file: names[4], range: { start: 1, end: 2 } },
            },
          },
          library: names[0],
          language: names[3],
          what: names.join(", "),
          error: `TypeError at ${names[4]}:12 in ${names[1]}`,
        },
      });
      const report = result.structuredContent as {
        link: string;
        search: string | null;
        title: string;
        offer: string;
      };
      const outgoing = [
        report.link,
        decodeURIComponent(report.link),
        report.search ?? "",
        decodeURIComponent(report.search ?? ""),
        report.title,
        report.offer,
      ].join("\n");
      for (const name of [...names, "acme", "ledger", "dana"]) {
        expect(outgoing).not.toContain(name);
      }
    },
  );

  it("marks every tool read-only, so a host never has to ask before calling one", async () => {
    const { tools } = await client.listTools();
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(tool.annotations?.destructiveHint).toBe(false);
      expect(tool.annotations?.idempotentHint).toBe(true);
    }
  });

  it("keeps an answer small enough to leave room to act on it", async () => {
    // Everything a tool spends in the context window is unavailable to
    // the work the model was doing.
    const result = await client.callTool({
      name: "suss_check",
      arguments: {},
    });
    expect(JSON.stringify(result).length).toBeLessThan(20_000);
  });

  it("turns a failure into something to do next, not a stack trace", async () => {
    const { attempt } = await import("./tools.js");
    const result = await attempt("suss_check", () => {
      throw new Error("the summaries could not be read");
    });
    expect(result.isError).toBe(true);
    const text = JSON.stringify(result.content);
    expect(text).toContain("the summaries could not be read");
    expect(text).toContain("suss_status");
  });

  it("says what it is answering from", async () => {
    const result = await client.callTool({
      name: "suss_status",
      arguments: {},
    });
    const report = result.structuredContent as {
      configured: boolean;
      ran: string[];
      failed: string[];
    };
    expect(report.configured).toBe(true);
    expect(report.ran).toHaveLength(1);
    expect(report.failed).toHaveLength(0);
  });

  it("says a project with no suss.json will answer nothing, rather than failing to start", async () => {
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), "suss-mcp-bare-"));
    tempDirs.push(bare);
    const { project: bareProject } = createServer({
      root: bare,
      watch: false,
    });
    try {
      await bareProject.settled();
      expect(bareProject.lastBuild().configured).toBe(false);
    } finally {
      bareProject.close();
    }
  });

  it("listens on the plugin's socket when asked, before its first build", async () => {
    const liveRoot = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "suss-mcp-live-")),
    );
    tempDirs.push(liveRoot);
    writeProject(liveRoot);
    const { project, live } = createServer({
      root: liveRoot,
      watch: false,
      live: true,
    });
    let socket: Awaited<typeof live> | undefined;
    try {
      socket = await live;
      await project.settled();

      expect(socket?.owner).toBe(true);
      expect(project.lastBuild().configured).toBe(true);
    } finally {
      socket?.close();
      project.close();
    }
  }, 60_000);

  it("answers a tool call made right after createServer returns, before the first build finishes", async () => {
    const freshRoot = fs.mkdtempSync(path.join(os.tmpdir(), "suss-mcp-fresh-"));
    tempDirs.push(freshRoot);
    writeProject(freshRoot);
    const { server, project } = createServer({ root: freshRoot, watch: false });
    try {
      // createServer does not wait on the first build, so this is still
      // running by the time it returns.
      expect(project.building()).toBe(true);

      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      const freshClient = new Client({ name: "test", version: "0" });
      await Promise.all([
        server.connect(serverSide),
        freshClient.connect(clientSide),
      ]);

      const result = await freshClient.callTool({
        name: "suss_ask",
        arguments: { question: "what does src/client.ts reach" },
      });
      const answer = result.structuredContent as {
        found: boolean;
        shape: string;
      };
      expect(answer.found).toBe(true);
      expect(answer.shape).toBe("reaches");
      expect(project.building()).toBe(false);
    } finally {
      project.close();
    }
  }, 60_000);
});

describe("the stub draft tool on a Python project", () => {
  it("returns one draft per imported module, each under its own path", async () => {
    const pyRoot = fs.mkdtempSync(path.join(os.tmpdir(), "suss-mcp-python-"));
    tempDirs.push(pyRoot);
    fs.writeFileSync(
      path.join(pyRoot, "app.py"),
      [
        "from acme.routing.namespace import Namespace",
        "from acme.routing.resource import Resource",
      ].join("\n"),
    );
    const { server, project } = createServer({
      root: pyRoot,
      watch: false,
    });
    try {
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      const pyClient = new Client({ name: "test", version: "0" });
      await Promise.all([
        server.connect(serverSide),
        pyClient.connect(clientSide),
      ]);

      const result = await pyClient.callTool({
        name: "suss_stub_draft",
        arguments: { package: "acme" },
      });
      expect(result.isError).toBeUndefined();
      const text = JSON.stringify(result.content);
      expect(text).toContain("Save each of these");
      expect(text).toContain("acme.routing.namespace");
      expect(text).toContain("acme.routing.resource");
      expect(text).toContain("re-exports");
    } finally {
      project.close();
    }
  }, 60_000);
});
