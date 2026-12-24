import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { liveRecordFor } from "@suss/extractor";
import { socketPathFor } from "@suss/mcp";

import { askLiveServer, liveRecordOf } from "../scripts/live.mjs";
import { Session } from "../scripts/session.mjs";
import { runSuss } from "../scripts/suss.mjs";

let project: string;
let servers: net.Server[] = [];

beforeEach(() => {
  project = fs.mkdtempSync(path.join(os.tmpdir(), "suss-live-client-"));
});

afterEach(() => {
  for (const server of servers) {
    server.close();
  }
  servers = [];
  fs.rmSync(project, { recursive: true, force: true });
});

/** Where the server for the test's project listens. */
function serversSocket(): string {
  return socketPathFor(fs.realpathSync(project));
}

/** A stand-in for the MCP server: records each request and sends `reply`. */
function serve(reply: unknown, socket = serversSocket()): { asked: unknown[] } {
  const asked: unknown[] = [];
  const server = net.createServer((connection) => {
    let text = "";
    connection.setEncoding("utf8");
    connection.on("data", (chunk: string) => {
      text += chunk;
      if (text.includes("\n")) {
        asked.push(JSON.parse(text));
        connection.end(`${JSON.stringify(reply)}\n`);
      }
    });
  });
  server.listen(socket);
  servers.push(server);
  record(socket);
  return { asked };
}

function record(socket: string): void {
  fs.mkdirSync(path.join(project, ".suss", "live"), { recursive: true });
  fs.writeFileSync(
    path.join(project, ".suss", "live", "server.json"),
    JSON.stringify({ socket, pid: process.pid }),
  );
}

async function listening(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 50));
}

describe("asking the MCP server to run a command", () => {
  it("returns what the server printed, after sending it the arguments", async () => {
    const server = serve({ code: 0, stdout: "{}", stderr: "" });
    await listening();

    const run = await askLiveServer(
      project,
      ["extract", "--out-dir", "x"],
      5000,
    );

    expect(run).toEqual({ code: 0, stdout: "{}", stderr: "" });
    expect(server.asked).toEqual([
      { kind: "suss", args: ["extract", "--out-dir", "x"], cwd: project },
    ]);
  });

  it("returns null when no server has said where it listens", async () => {
    expect(await askLiveServer(project, ["extract"], 5000)).toBeNull();
  });

  it("returns null when the server that wrote the record has gone", async () => {
    record(serversSocket());

    expect(await askLiveServer(project, ["extract"], 5000)).toBeNull();
  });

  it("asks only the socket that the server for this project makes", async () => {
    const reply = { code: 0, stdout: "{}", stderr: "" };
    const other = path.join(project, "other.sock");
    const servers = [serve(reply, other), serve(reply)];
    await listening();
    const folder = path.join(project, "links");
    fs.mkdirSync(folder);
    const link = path.join(folder, path.basename(serversSocket()));
    fs.symlinkSync(serversSocket(), link);

    for (const socket of [other, link]) {
      record(socket);
      expect(await askLiveServer(project, ["extract"], 5000)).toBeNull();
    }

    expect(servers.map((server) => server.asked)).toEqual([[], []]);
  });

  it("asks the server wherever its temp folder is", async () => {
    const elsewhere = path.join(project, "tmp");
    fs.mkdirSync(elsewhere);
    const reply = { code: 0, stdout: "{}", stderr: "" };
    serve(reply, path.join(elsewhere, path.basename(serversSocket())));
    await listening();

    expect(await askLiveServer(project, ["extract"], 5000)).toEqual(reply);
  });

  it("doesn't ask a server of another user", async () => {
    const server = serve({ code: 0, stdout: "{}", stderr: "" });
    await listening();
    const me = process.getuid?.() ?? 0;
    const getuid = vi.spyOn(process, "getuid").mockReturnValue(me + 1);

    const run = await askLiveServer(project, ["extract"], 5000);

    getuid.mockRestore();
    expect(run).toBeNull();
    expect(server.asked).toEqual([]);
  });

  it("returns null for a command the server does not serve", async () => {
    serve({ unsupported: "the socket does not serve `inspect`" });
    await listening();

    expect(await askLiveServer(project, ["inspect"], 5000)).toBeNull();
  });

  it("tells the server when the edit it wants read was queued", async () => {
    const server = serve({ code: 0, stdout: "", stderr: "" });
    await listening();
    const session = new Session(project, "one");
    session.create();
    session.appendEdit({ tool: "Edit", file: "src/app.ts" });
    const queuedAt = session.editQueuedAt(1);

    await askLiveServer(project, ["extract"], 5000, queuedAt);

    expect(queuedAt).toBeGreaterThan(0);
    expect(server.asked).toEqual([
      { kind: "suss", args: ["extract"], cwd: project, notBefore: queuedAt },
    ]);
  });

  it("is what runSuss hands back when the server serves the command", async () => {
    serve({ code: 1, stdout: "", stderr: "failed\n" });
    await listening();
    const missing = {
      command: path.join(project, "no-such-suss"),
      prefix: [],
      from: "plugin" as const,
      version: null,
      shell: false,
    };

    const run = await runSuss(missing, ["extract", "--out-dir", "x"], {
      cwd: project,
      timeoutMs: 5000,
    });

    expect(run).toEqual({ code: 1, stdout: "", stderr: "failed\n" });
  });

  it("gives the CLI only what a server that never replied left of the budget", async () => {
    const socket = serversSocket();
    const held: net.Socket[] = [];
    const silent = net.createServer((connection) => held.push(connection));
    silent.listen(socket);
    servers.push(silent);
    record(socket);
    await listening();
    const slow = path.join(project, "slow.mjs");
    fs.writeFileSync(slow, "setTimeout(() => {}, 10_000);\n");
    const suss = {
      command: process.execPath,
      prefix: [slow],
      from: "plugin" as const,
      version: null,
      shell: false,
    };

    const started = Date.now();
    const run = await runSuss(suss, ["check"], {
      cwd: project,
      timeoutMs: 1500,
    });
    for (const connection of held) {
      connection.destroy();
    }

    expect(Date.now() - started).toBeLessThan(2500);
    expect(run.failure).toBeDefined();
    expect(run.late).toBe(true);
  });
});

describe("where the server's record is found", () => {
  it("is the path the server writes, even through a symlink", () => {
    const link = `${project}-link`;
    fs.symlinkSync(project, link);
    const state = path.join(project, "state");
    const before = process.env.SUSS_CACHE_DIR;
    process.env.SUSS_CACHE_DIR = state;
    try {
      const viaLink = liveRecordOf(link);
      expect(viaLink).toBe(liveRecordOf(project));
      expect(viaLink).toBe(liveRecordFor(fs.realpathSync(project)));
      expect(liveRecordFor(link)).toBe(viaLink);
    } finally {
      if (before === undefined) {
        delete process.env.SUSS_CACHE_DIR;
      } else {
        process.env.SUSS_CACHE_DIR = before;
      }
      fs.rmSync(link, { force: true });
    }
  });
});
