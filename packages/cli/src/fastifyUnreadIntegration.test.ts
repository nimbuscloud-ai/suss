/**
 * What `suss check` says about a Fastify app with a hook and a plugin
 * the pack can't read. A client of the routes behind them must not be
 * told they are missing, or that they never send a status.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runCli } from "./run.js";

const ORDERS = `import type { FastifyInstance } from "fastify";
export async function orders(app: FastifyInstance) {
  app.get("/:id", async () => ({ ok: true }));
}
`;

const CLIENT = `export async function loadOrder(id: string) {
  const response = await fetch(\`/v1/orders/\${id}\`);
  return response.json();
}
export async function loadUsers() {
  const response = await fetch("/users");
  return response.json();
}
export async function loadAccount() {
  const response = await fetch("/account");
  if (response.status === 401) {
    return null;
  }
  return response.json();
}
`;

const WHY =
  "adds to the app, because the fastify pack couldn't read that call.";

let root: string;

beforeEach(() => {
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-fastify-unread-")),
  );
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

async function run(argv: string[]): Promise<string> {
  const out: string[] = [];
  const writeOut = process.stdout.write;
  const writeErr = process.stderr.write;
  const keep = ((chunk: string | Uint8Array): boolean => {
    out.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  process.stdout.write = keep;
  process.stderr.write = keep;
  try {
    await runCli(argv);
  } finally {
    process.stdout.write = writeOut;
    process.stderr.write = writeErr;
  }
  return out.join("");
}

async function checked(app: string): Promise<string> {
  const src = path.join(root, "src");
  fs.mkdirSync(src, { recursive: true });
  fs.writeFileSync(path.join(src, "app.ts"), app);
  fs.writeFileSync(path.join(src, "orders.ts"), ORDERS);
  fs.writeFileSync(path.join(src, "client.ts"), CLIENT);
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "shop", dependencies: { fastify: "5.2.0" } }),
  );
  const summaries = path.join(root, "summaries");
  fs.mkdirSync(summaries, { recursive: true });
  await run([
    "extract",
    "--dir",
    src,
    "-f",
    "fastify",
    "-f",
    "fetch",
    "-o",
    path.join(summaries, "code.json"),
  ]);
  return run(["check", "--dir", summaries]);
}

/** Why the report gives its finding low confidence, or null when it doesn't. */
function doubtIn(report: string): string | null {
  return /confidence: low, because (.*)/.exec(report)?.[1] ?? null;
}

describe("check on a Fastify app with calls the pack doesn't read", () => {
  it("lists the calls, and doesn't report the client's calls as missing routes", async () => {
    const report = await checked(`import Fastify from "fastify";
import { orders } from "./orders.js";
const app = Fastify();
app.addHook("preHandler", app.authenticate);
app.get("/health", async () => ({ ok: true }));
app.register(orders, { prefix: "/v1/orders" });
app.register(import("some-routes-package"));
`);

    expect(report).toContain(
      [
        "Not read (2):",
        `  src/app.ts:4: what app.addHook("preHandler") ${WHY}`,
        `  src/app.ts:7: what app.register ${WHY}`,
      ].join("\n"),
    );
    expect(report).not.toContain("restMethodOnUnknownPath");
  });

  it.each([
    ["one the route doesn't have", "", null],
    ["app.authenticate", "preHandler: app.authenticate, ", "app.authenticate"],
    [
      "one from a package",
      'preHandler: requireUser("admin"), ',
      'requireUser("admin")',
      'import { requireUser } from "some-auth-package";\n',
    ],
  ])(
    "doubts that a client's 401 branch is dead when a hook may send it: %s",
    async (_hook, option, inReason, imports = "") => {
      const report = await checked(`${imports}import Fastify from "fastify";
const app = Fastify();
app.route({ method: "GET", url: "/account", ${option}handler: async () => ({ ok: true }) });
`);

      expect(report).toContain("deadConsumerBranch");
      expect(doubtIn(report)).toEqual(
        inReason === null ? null : expect.stringContaining(inReason),
      );
    },
  );

  it.each([
    ["isn't one suss can follow", "app.authenticate", "app.addHook"],
    [
      "calls a package that may throw one",
      "async (request) => { await request.jwtVerify(); }",
      "request.jwtVerify at app.ts:3",
    ],
    ["does nothing", "async () => {}", null],
    ["only calls done", "(request, reply, done) => { done(); }", null],
  ])(
    "doubts that the 401 branch is dead when app.addHook may send it: one that %s",
    async (_case, hook, inReason) => {
      const report = await checked(`import Fastify from "fastify";
const app = Fastify();
app.addHook("preHandler", ${hook});
app.get("/account", async () => ({ ok: true }));
`);

      expect(report).toContain("deadConsumerBranch");
      expect(doubtIn(report)).toEqual(
        inReason === null ? null : expect.stringContaining(inReason),
      );
    },
  );

  it("doesn't call the 401 branch dead when app.addHook sends it", async () => {
    const report = await checked(`import Fastify from "fastify";
const app = Fastify();
app.addHook("preHandler", (request, reply) => reply.code(401).send({}));
app.get("/account", async () => ({ ok: true }));
`);

    expect(report).not.toContain("deadConsumerBranch");
  });

  it("lists them when the app has no other route", async () => {
    const report = await checked(`import Fastify from "fastify";
import autoload from "@fastify/autoload";
const app = Fastify();
app.register(autoload, { dir: "plugins" });
`);

    expect(report).toContain(
      `Not read (1):\n  src/app.ts:4: what app.register ${WHY}`,
    );
  });
});
