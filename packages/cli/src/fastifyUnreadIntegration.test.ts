/**
 * What `suss check` says about a Fastify app whose routes are in a
 * plugin, a route object and behind a hook, none of which the pack
 * reads. A client of those routes must not be told they are missing.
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
`;

const WHY =
  "adds to the app, because the fastify pack doesn't read that kind of call yet.";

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

describe("check on a Fastify app with calls the pack doesn't read", () => {
  it("lists the calls, and doesn't report the client's calls as missing routes", async () => {
    const report = await checked(`import Fastify from "fastify";
import { orders } from "./orders.js";
const app = Fastify();
app.addHook("preHandler", async (request, reply) => reply.code(401).send({}));
app.get("/health", async () => ({ ok: true }));
app.route({ method: "GET", url: "/users", handler: async () => [] });
app.register(orders, { prefix: "/v1/orders" });
`);

    expect(report).toContain(
      [
        "Not read (3):",
        `  src/app.ts:4: what app.addHook("preHandler") ${WHY}`,
        `  src/app.ts:6: what app.route ${WHY}`,
        `  src/app.ts:7: what app.register ${WHY}`,
      ].join("\n"),
    );
    expect(report).not.toContain("restMethodOnUnknownPath");
  });

  it("lists them when the app has no other route", async () => {
    const report = await checked(`import Fastify from "fastify";
import { orders } from "./orders.js";
const app = Fastify();
app.register(orders, { prefix: "/v1/orders" });
`);

    expect(report).toContain(
      `Not read (1):\n  src/app.ts:4: what app.register ${WHY}`,
    );
  });

  it("lists the call that gives the app another type", async () => {
    const report = await checked(`import Fastify from "fastify";
const app = Fastify().withTypeProvider<any>();
app.get("/health", async () => ({ ok: true }));
`);

    expect(report).toContain(
      `Not read (1):\n  src/app.ts:2: what Fastify().withTypeProvider ${WHY}`,
    );
  });
});
