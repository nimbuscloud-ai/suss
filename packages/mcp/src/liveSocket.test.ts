import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { checkDirectory } from "@suss/cli";

import { LIVE_RECORD, LiveSocket, socketPathFor } from "./liveSocket.js";
import { Project } from "./project.js";
import { statusTool } from "./tools.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup();
  }
});

function projectWithOneRoute(routePath: string): string {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-live-")),
  );
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  writeRoute(root, routePath);
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { target: "ES2022", module: "NodeNext", strict: true },
      include: ["src"],
    }),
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
  return root;
}

function writeRoute(root: string, routePath: string): void {
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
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
}

/** A socket path short enough for every platform's limit. */
function socketPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-sock-"));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "live.sock");
}

async function open(
  root: string,
  at: string,
): Promise<{
  project: Project;
  live: LiveSocket;
}> {
  const project = new Project({ root, watch: false });
  const live = await LiveSocket.open(project, at);
  cleanups.push(() => {
    live.close();
    project.close();
  });
  return { project, live };
}

function ask(at: string, body: unknown): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let text = "";
    const socket = net.connect(at);
    socket.setEncoding("utf8");
    socket.on("connect", () => socket.write(`${JSON.stringify(body)}\n`));
    socket.on("data", (chunk: string) => {
      text += chunk;
    });
    socket.on("end", () => resolve(JSON.parse(text)));
    socket.on("error", reject);
  });
}

function routesIn(dir: string): string[] {
  return JSON.parse(
    fs.readFileSync(path.join(dir, "0-extract.json"), "utf8"),
  ).map(
    (summary: {
      identity: { boundaryBinding: { semantics: { path?: string } } };
    }) => summary.identity.boundaryBinding.semantics.path,
  );
}

describe("socketPathFor", () => {
  it("gives every server for one root the same path, and another root another", () => {
    expect(socketPathFor("/work/orders")).toBe(socketPathFor("/work/orders"));
    expect(socketPathFor("/work/orders")).not.toBe(
      socketPathFor("/work/invoices"),
    );
  });
});

describe("LiveSocket", () => {
  it("takes the socket when nobody has it and says where it is", async () => {
    const root = projectWithOneRoute("/orders");
    const at = socketPath();
    const { live } = await open(root, at);

    expect(live.owner).toBe(true);
    expect(
      JSON.parse(fs.readFileSync(path.join(root, LIVE_RECORD), "utf8")),
    ).toEqual({ socket: at, pid: process.pid });
    expect(
      fs.readFileSync(
        path.join(root, path.dirname(LIVE_RECORD), ".gitignore"),
        "utf8",
      ),
    ).toBe("*\n");
  });

  it("starts without a record when .suss is a file", async () => {
    const root = projectWithOneRoute("/orders");
    fs.writeFileSync(path.join(root, ".suss"), "mine");
    const said = vi.spyOn(process.stderr, "write").mockReturnValue(true);

    const { live } = await open(root, socketPath());

    const lines = said.mock.calls.map(([text]) => String(text)).join("");
    said.mockRestore();
    expect(live.owner).toBe(true);
    expect(lines).toContain("because .suss can't be opened");
    expect(fs.readFileSync(path.join(root, ".suss"), "utf8")).toBe("mine");
  });

  it.skipIf(process.getuid?.() === 0)(
    "starts without a record, and says so, in a checkout it may only read",
    async () => {
      const root = projectWithOneRoute("/orders");
      fs.mkdirSync(path.join(root, ".suss"), { mode: 0o555 });
      const said = vi.spyOn(process.stderr, "write").mockReturnValue(true);
      const at = socketPath();

      const { live } = await open(root, at);

      const lines = said.mock.calls.map(([text]) => String(text)).join("");
      said.mockRestore();
      expect(live.owner).toBe(true);
      expect(lines).toMatch(
        /because the server can't write its record \(EACCES: permission denied, mkdir '.*live'\)\. Pass --cache-dir/,
      );
      expect(
        await ask(at, { kind: "suss", args: ["init"], cwd: root }),
      ).toEqual({ unsupported: "the socket does not serve `init`" });
    },
  );

  it("leaves its record out when a link leads the folder out of the project", async () => {
    const root = projectWithOneRoute("/orders");
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "suss-outside-"));
    cleanups.push(() => fs.rmSync(outside, { recursive: true, force: true }));
    fs.writeFileSync(path.join(outside, "server.json"), '{"pid":1}');
    fs.symlinkSync(outside, path.join(root, ".suss"));
    fs.symlinkSync(outside, path.join(outside, "live"));
    const said = vi.spyOn(process.stderr, "write").mockReturnValue(true);

    const { live } = await open(root, socketPath());
    live.close();

    const lines = said.mock.calls.map(([text]) => String(text)).join("");
    said.mockRestore();
    expect(lines).toContain("a link that leads out of the repository");
    expect(fs.readdirSync(outside).sort()).toEqual(["live", "server.json"]);
    expect(fs.readFileSync(path.join(outside, "server.json"), "utf8")).toBe(
      '{"pid":1}',
    );
  });

  it("serves extract --out-dir with what the tree says now", async () => {
    const root = projectWithOneRoute("/orders");
    const at = socketPath();
    await open(root, at);
    const out = path.join(root, ".suss", "next");

    const first = await ask(at, {
      kind: "suss",
      args: ["extract", "--out-dir", out],
      cwd: root,
    });
    expect(first).toMatchObject({ code: 0, stdout: "" });
    expect(routesIn(out)).toEqual(["/orders"]);

    writeRoute(root, "/invoices");
    await ask(at, {
      kind: "suss",
      args: ["extract", "--out-dir", out],
      cwd: root,
    });
    expect(routesIn(out)).toEqual(["/invoices"]);
  }, 60_000);

  it("serves check --since --json with the report the CLI prints", async () => {
    const root = projectWithOneRoute("/orders");
    const at = socketPath();
    await open(root, at);
    const before = path.join(root, ".suss", "before");
    const after = path.join(root, ".suss", "after");
    await ask(at, {
      kind: "suss",
      args: ["extract", "--out-dir", before],
      cwd: root,
    });
    writeRoute(root, "/invoices");
    await ask(at, {
      kind: "suss",
      args: ["extract", "--out-dir", after],
      cwd: root,
    });

    const reply = await ask(at, {
      kind: "suss",
      args: ["check", "--dir", after, "--since", before, "--json"],
      cwd: root,
    });
    const report = JSON.parse(String(reply.stdout));

    expect(report.since).toBe(before);
    expect(Array.isArray(report.findings)).toBe(true);
    expect(report.changedBoundaries.length).toBeGreaterThan(0);
  }, 60_000);

  it("applies the .sussignore of the folder a request comes from, when its summaries are outside the project", async () => {
    const root = projectWithOneRoute("/orders");
    const at = socketPath();
    await open(root, at);
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "suss-outside-"));
    cleanups.push(() => fs.rmSync(outside, { recursive: true, force: true }));
    await ask(at, {
      kind: "suss",
      args: ["extract", "--out-dir", outside],
      cwd: root,
    });
    const ignore = path.join(root, ".sussignore.yml");
    fs.writeFileSync(ignore, "rules: not a list\n");

    const reply = await ask(at, {
      kind: "suss",
      args: ["check", "--dir", outside, "--since", outside, "--json"],
      cwd: root,
    });

    expect(reply.code).toBe(1);
    expect(reply.stderr).toContain(ignore);
  }, 60_000);

  it("reads the folder it wrote ahead of the compare that follows", async () => {
    const root = projectWithOneRoute("/orders");
    const at = socketPath();
    await open(root, at);
    const out = path.join(root, ".suss", "next");
    await ask(at, {
      kind: "suss",
      args: ["extract", "--out-dir", out],
      cwd: root,
    });
    await new Promise((resolve) => setTimeout(resolve, 100));

    // A folder the check already knows is read once, to hash it, and
    // not a second time to parse it.
    const reads = vi.spyOn(fs, "openSync");
    try {
      checkDirectory({ dir: out });
      const summaryReads = reads.mock.calls.filter(([file]) =>
        String(file).startsWith(out),
      );
      expect(summaryReads).toHaveLength(1);
    } finally {
      reads.mockRestore();
    }
  }, 60_000);

  it("says a command it does not serve is unsupported, so the hook runs the CLI", async () => {
    const root = projectWithOneRoute("/orders");
    const at = socketPath();
    await open(root, at);

    expect(
      await ask(at, { kind: "suss", args: ["inspect", "--diff"], cwd: root }),
    ).toHaveProperty("unsupported");
    expect(
      await ask(at, {
        kind: "suss",
        args: ["extract", "--out-dir", path.join(root, "x")],
        cwd: os.tmpdir(),
      }),
    ).toHaveProperty("unsupported");
  });

  it("has the first server build for a second one, which keeps no program", async () => {
    const root = projectWithOneRoute("/orders");
    const at = socketPath();
    await open(root, at);
    const { project, live } = await open(root, at);

    fs.writeFileSync(path.join(project.summaryDir, "1-contract.json"), "[]");
    const report = await project.start();

    expect(live.owner).toBe(false);
    expect(report.configured).toBe(true);
    expect(routesIn(project.summaryDir)).toEqual(["/orders"]);
    expect(fs.readdirSync(project.summaryDir)).toEqual(["0-extract.json"]);
    expect(project.keptAdapters()).toBe(0);
  }, 60_000);

  it("copies the project's note of what no read saw to the second server, which lists it", async () => {
    const root = projectWithOneRoute("/orders");
    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ dependencies: { express: "*", koa: "*" } }),
    );
    const at = socketPath();
    await open(root, at);
    const { project } = await open(root, at);

    const report = await project.start();

    expect(fs.readdirSync(project.summaryDir).sort()).toEqual([
      "0-extract.json",
      "project.incomplete.json",
    ]);
    expect(report.unread).toEqual([
      "the project root: the code that uses koa, because suss has no pack for koa.",
    ]);
  }, 60_000);

  it("takes a socket file whose server has gone", async () => {
    const root = projectWithOneRoute("/orders");
    const at = socketPath();
    fs.writeFileSync(at, "");

    const { live } = await open(root, at);

    expect(live.owner).toBe(true);
  });

  it("reads a request that arrives in pieces, and says when one is not JSON", async () => {
    const root = projectWithOneRoute("/orders");
    const at = socketPath();
    await open(root, at);

    const pieces = await new Promise<string>((resolve) => {
      let text = "";
      const socket = net.connect(at);
      socket.setEncoding("utf8");
      socket.on("connect", () => {
        socket.write('{"kind":"suss",');
        setTimeout(() => socket.write('"args":["inspect"],"cwd":"/"}\n'), 50);
      });
      socket.on("data", (chunk: string) => {
        text += chunk;
      });
      socket.on("end", () => resolve(text));
    });
    const broken = await new Promise<string>((resolve) => {
      let text = "";
      const socket = net.connect(at);
      socket.setEncoding("utf8");
      socket.on("connect", () => socket.write("not json\n"));
      socket.on("data", (chunk: string) => {
        text += chunk;
      });
      socket.on("end", () => resolve(text));
    });

    expect(JSON.parse(pieces)).toHaveProperty("unsupported");
    expect(JSON.parse(broken)).toMatchObject({ code: 1 });
  });

  it("says which arguments it serves when a request has others", async () => {
    const root = projectWithOneRoute("/orders");
    const at = socketPath();
    await open(root, at);

    expect(
      await ask(at, { kind: "suss", args: ["extract"], cwd: root }),
    ).toHaveProperty("unsupported");
    expect(
      await ask(at, {
        kind: "suss",
        args: ["extract", "--out-dir", root, "--files", "x.ts"],
        cwd: root,
      }),
    ).toHaveProperty("unsupported");
    expect(
      await ask(at, {
        kind: "suss",
        args: ["check", "--dir", root],
        cwd: root,
      }),
    ).toHaveProperty("unsupported");
  });

  it("fails the way the CLI does when a read fails or a folder is missing", async () => {
    const root = projectWithOneRoute("/orders");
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
          { kind: "contract", from: "openapi", file: "missing.yaml" },
        ],
      }),
    );
    const at = socketPath();
    await open(root, at);

    const extracted = await ask(at, {
      kind: "suss",
      args: ["extract", "--out-dir", path.join(root, ".suss", "next")],
      cwd: root,
    });
    const checked = await ask(at, {
      kind: "suss",
      args: ["check", "--dir", "nowhere", "--since", "nowhere", "--json"],
      cwd: root,
    });

    expect(extracted).toMatchObject({ code: 1 });
    expect(String(extracted.stderr)).toContain("missing.yaml");
    expect(checked).toMatchObject({ code: 1, stdout: "" });
  }, 60_000);

  it("fails a read that wrote no summary unless the request allows it", async () => {
    const root = projectWithOneRoute("/orders");
    fs.writeFileSync(path.join(root, "src/app.ts"), "export const x = 1;\n");
    const at = socketPath();
    await open(root, at);
    const out = path.join(root, ".suss", "next");

    const failing = await ask(at, {
      kind: "suss",
      args: ["extract", "--out-dir", out],
      cwd: root,
    });
    const allowed = await ask(at, {
      kind: "suss",
      args: ["extract", "--out-dir", out, "--allow-empty"],
      cwd: root,
    });

    expect(failing).toMatchObject({ code: 1 });
    expect(String(failing.stderr)).toContain("--allow-empty");
    expect(allowed).toMatchObject({ code: 0, stderr: "" });
  }, 60_000);

  it("says a project no pack matches has nothing to read", async () => {
    const root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "suss-live-bare-")),
    );
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
    const at = socketPath();
    await open(root, at);

    const reply = await ask(at, {
      kind: "suss",
      args: ["extract", "--out-dir", path.join(root, "out")],
      cwd: root,
    });

    expect(reply).toMatchObject({ code: 1 });
    expect(String(reply.stderr)).toContain("that matches a pack");
  });

  it("leaves the socket to a server that accepts and is too busy to reply", async () => {
    const root = projectWithOneRoute("/orders");
    const at = socketPath();
    const held: net.Socket[] = [];
    const busy = net.createServer((socket) => held.push(socket));
    await new Promise<void>((resolve) => busy.listen(at, resolve));
    cleanups.push(() => {
      for (const socket of held) {
        socket.destroy();
      }
      busy.close();
    });
    const inode = fs.statSync(at).ino;

    const started = Date.now();
    const { live } = await open(root, at);

    expect(live.owner).toBe(false);
    expect(fs.statSync(at).ino).toBe(inode);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it.skipIf(process.getuid === undefined)(
    "builds for itself and connects to nothing when the socket is another user's",
    async () => {
      const root = projectWithOneRoute("/orders");
      const at = socketPath();
      let connections = 0;
      const theirs = net.createServer((socket) => {
        connections += 1;
        socket.destroy();
      });
      await new Promise<void>((resolve) => theirs.listen(at, resolve));
      cleanups.push(() => theirs.close());
      const inode = fs.statSync(at).ino;
      const me = process.getuid?.() ?? 0;
      vi.spyOn(process, "getuid").mockReturnValue(me + 1);
      cleanups.push(() => vi.restoreAllMocks());

      const { project, live } = await open(root, at);
      await project.build();

      expect(live.owner).toBe(false);
      expect(connections).toBe(0);
      expect(fs.statSync(at).ino).toBe(inode);
      expect(project.lastBuild().failed).toEqual([]);
      expect(routesIn(project.summaryDir)).toEqual(["/orders"]);
    },
    60_000,
  );

  it("asks the first server on Windows, which doesn't say whose pipe it is", async () => {
    const root = projectWithOneRoute("/orders");
    const at = socketPath();
    const platform = process.platform;
    cleanups.push(() =>
      Object.defineProperty(process, "platform", { value: platform }),
    );
    await open(root, at);

    Object.defineProperty(process, "platform", { value: "win32" });
    const { project, live } = await open(root, at);
    await project.start();

    expect(live.owner).toBe(false);
    expect(routesIn(project.summaryDir)).toEqual(["/orders"]);
    expect(project.keptAdapters()).toBe(0);
  }, 60_000);

  it("keeps the socket file of a server that listened after its own was removed", async () => {
    const root = projectWithOneRoute("/orders");
    const at = socketPath();
    const first = await open(root, at);
    fs.rmSync(at);
    const second = await open(root, at);

    first.live.close();

    expect(second.live.owner).toBe(true);
    expect(fs.existsSync(at)).toBe(true);
    expect(
      await ask(at, { kind: "suss", args: ["inspect"], cwd: root }),
    ).toHaveProperty("unsupported");
  });

  it("takes the socket over when the first server has gone", async () => {
    const root = projectWithOneRoute("/orders");
    const at = socketPath();
    const first = await open(root, at);
    const second = await open(root, at);
    first.live.close();

    await second.project.build();

    expect(second.live.owner).toBe(true);
  }, 60_000);

  it("normalizes a build report from an older owner without unread or packHealth", async () => {
    const root = projectWithOneRoute("/orders");
    const at = socketPath();
    const owner = net.createServer((socket) => {
      socket.setEncoding("utf8");
      socket.once("data", () => {
        socket.end(`${JSON.stringify({ report: { configured: true } })}\n`);
      });
    });
    await new Promise<void>((resolve) => owner.listen(at, resolve));
    cleanups.push(() => owner.close());

    const { project, live } = await open(root, at);
    const report = await project.start();

    expect(live.owner).toBe(false);
    expect(report).toEqual({
      summaryDir: project.summaryDir,
      ran: [],
      failed: [],
      empty: [],
      configured: true,
      unread: [],
      configFilesOutside: [],
      filesOutside: [],
    });
    const status = statusTool(project);
    expect(status.structuredContent).not.toHaveProperty("packHealth");
  });

  it("reads an older owner's packHealth into unread when unread is absent", async () => {
    const root = projectWithOneRoute("/orders");
    const at = socketPath();
    let replyReport: Record<string, unknown> = {
      summaryDir: "/old/.suss",
      ran: ["suss extract --lang typescript -p tsconfig.json -f express"],
      failed: [],
      empty: [],
      configured: true,
      packHealth: "",
    };
    const owner = net.createServer((socket) => {
      socket.setEncoding("utf8");
      socket.once("data", () => {
        socket.end(`${JSON.stringify({ report: replyReport })}\n`);
      });
    });
    await new Promise<void>((resolve) => owner.listen(at, resolve));
    cleanups.push(() => owner.close());

    const { project } = await open(root, at);
    const emptyHealth = await project.start();
    expect(emptyHealth.unread).toEqual([]);

    replyReport = {
      ...replyReport,
      packHealth:
        "  activerecord: missing storageSystem\n\n  vue: unread component\n",
    };
    const withHealth = await project.build();
    expect(withHealth.unread).toEqual([
      "activerecord: missing storageSystem",
      "vue: unread component",
    ]);
    const status = statusTool(project);
    const text = status.content
      .map((part) => ("text" in part ? String(part.text) : ""))
      .join("");
    expect(text).toContain("Not read (2):");
    expect(text).toContain("activerecord: missing storageSystem");
    expect(text).toContain("vue: unread component");
    expect(status.structuredContent).not.toHaveProperty("packHealth");
  });

  it("includes packHealth on the wire read reply for older clients without adding it to BuildReport", async () => {
    const root = projectWithOneRoute("/orders");
    const at = socketPath();
    const { project } = await open(root, at);
    const out = path.join(root, ".suss", "wire-empty");

    const emptyReply = (await ask(at, { kind: "read", outDir: out })) as {
      report: { unread: string[]; packHealth: string };
    };
    expect(emptyReply.report.unread).toEqual([]);
    expect(emptyReply.report.packHealth).toBe("");
    expect(emptyReply.report.packHealth.trimEnd()).toBe("");
    expect(project.lastBuild()).not.toHaveProperty("packHealth");
    expect(statusTool(project).structuredContent).not.toHaveProperty(
      "packHealth",
    );

    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ dependencies: { express: "*", koa: "*" } }),
    );
    const outWithUnread = path.join(root, ".suss", "wire-unread");
    const unreadReply = (await ask(at, {
      kind: "read",
      outDir: outWithUnread,
    })) as {
      report: { unread: string[]; packHealth: string };
    };
    const expectedLine =
      "the project root: the code that uses koa, because suss has no pack for koa.";
    expect(unreadReply.report.unread).toEqual([expectedLine]);
    expect(unreadReply.report.packHealth).toBe(expectedLine);
    expect(project.lastBuild()).not.toHaveProperty("packHealth");
    expect(statusTool(project).structuredContent).not.toHaveProperty(
      "packHealth",
    );
  }, 60_000);
});
