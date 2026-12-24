/**
 * Runs all 36 client-helper programs (12 cases x 3 languages) against a
 * local HTTP server on 127.0.0.1:18765, records every `(caller, method, path)`
 * request each caller function sends, verifies all three languages send the
 * same requests for each case, and writes `client-helpers/recorded.json`.
 *
 * Usage:
 *   npm run -w @suss/conformance client-helpers:record
 */

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import {
  CLIENT_HELPERS_DIR,
  caseDir,
  HELPER_CASES,
  HELPER_LANGUAGES,
  RECORD_HOST,
  RECORD_PORT,
  toSnakeCase,
} from "./clientHelpers.js";

import type {
  CallerInvocation,
  HelperLanguage,
  RecordedRequest,
} from "./clientHelpers.js";

interface Observed {
  readonly method: string;
  readonly path: string;
}

const TSX_BIN = path.resolve(
  import.meta.dirname,
  "../../../node_modules/.bin/tsx",
);

function startRecorderServer(): Promise<{
  server: http.Server;
  take: () => Observed[];
}> {
  const received: Observed[] = [];
  const server = http.createServer((req, res) => {
    const parsed = new URL(
      req.url ?? "/",
      `http://${RECORD_HOST}:${RECORD_PORT}`,
    );
    received.push({
      method: (req.method ?? "GET").toUpperCase(),
      path: parsed.pathname,
    });
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"ok":true}');
  });

  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(RECORD_PORT, RECORD_HOST, () => {
      resolve({
        server,
        take: () => received.splice(0, received.length),
      });
    });
  });
}

function runChecked(
  cmd: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv = {},
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => out.push(chunk));
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, 60_000);
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(
          new Error(
            `${cmd} ${args.join(" ")} exited ${String(code ?? signal)} in ${cwd}:\n${Buffer.concat(out).toString("utf8")}`,
          ),
        );
        return;
      }
      resolve();
    });
  });
}

async function ensurePythonWithHttpx(scratch: string): Promise<string> {
  const probe = spawnSync("python3", ["-c", "import httpx"], {
    stdio: "ignore",
  });
  if (probe.status === 0) {
    return "python3";
  }
  const venv = path.join(scratch, "py-venv");
  await runChecked("python3", ["-m", "venv", venv], scratch);
  const py = path.join(venv, "bin", "python");
  await runChecked(
    py,
    [
      "-m",
      "pip",
      "install",
      "--quiet",
      "--disable-pip-version-check",
      "--only-binary",
      ":all:",
      "httpx",
    ],
    scratch,
  );
  return py;
}

async function ensureRubyEnvWithFaraday(
  scratch: string,
): Promise<NodeJS.ProcessEnv> {
  const probe = spawnSync("ruby", ["-rfaraday", "-e", ""], { stdio: "ignore" });
  if (probe.status === 0) {
    return {};
  }
  const gemHome = path.join(scratch, "rb-gems");
  fs.mkdirSync(gemHome, { recursive: true });
  await runChecked(
    "gem",
    [
      "install",
      "--no-document",
      "--install-dir",
      gemHome,
      "faraday",
      "faraday-net_http",
    ],
    scratch,
  );
  return { GEM_HOME: gemHome, GEM_PATH: gemHome };
}

function invokeTypeScript(
  dir: string,
  invocation: CallerInvocation,
): Promise<void> {
  const argsJson = JSON.stringify(invocation.args ?? []);
  const mainPath = JSON.stringify(path.join(dir, "main.ts"));
  const driver = [
    "(async () => {",
    `  const mod = await import(${mainPath});`,
    `  const fn = (mod as Record<string, (...a: unknown[]) => unknown>)[${JSON.stringify(invocation.caller)}];`,
    `  if (typeof fn !== "function") throw new Error("missing export " + ${JSON.stringify(invocation.caller)});`,
    `  await fn(...${argsJson});`,
    "})().catch((err) => { console.error(err); process.exit(1); });",
  ].join("\n");
  return runChecked(TSX_BIN, ["-e", driver], dir);
}

function invokePython(
  pythonBin: string,
  dir: string,
  invocation: CallerInvocation,
): Promise<void> {
  const fnName = toSnakeCase(invocation.caller);
  const argsJson = JSON.stringify(invocation.args ?? []);
  const driver = [
    "import json, sys",
    `sys.path.insert(0, ${JSON.stringify(dir)})`,
    "import main",
    `fn = getattr(main, ${JSON.stringify(fnName)})`,
    `fn(*json.loads(${JSON.stringify(argsJson)}))`,
  ].join("\n");
  return runChecked(pythonBin, ["-B", "-c", driver], dir, {
    PYTHONDONTWRITEBYTECODE: "1",
  });
}

function invokeRuby(
  rubyEnv: NodeJS.ProcessEnv,
  dir: string,
  invocation: CallerInvocation,
): Promise<void> {
  const fnName = toSnakeCase(invocation.caller);
  const argsJson = JSON.stringify(invocation.args ?? []);
  const driver = [
    'require "json"',
    `require_relative ${JSON.stringify(path.join(dir, "main"))}`,
    `args = JSON.parse(${JSON.stringify(argsJson)})`,
    `send(${JSON.stringify(fnName)}, *args)`,
  ].join("\n");
  return runChecked("ruby", ["-e", driver], dir, rubyEnv);
}

function canonicalRequests(requests: readonly RecordedRequest[]): string {
  return JSON.stringify(
    [...requests].sort((a, b) =>
      `${a.caller}|${a.method}|${a.path}`.localeCompare(
        `${b.caller}|${b.method}|${b.path}`,
      ),
    ),
  );
}

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "suss-record-helpers-"));
const { server, take } = await startRecorderServer();

try {
  const pythonBin = await ensurePythonWithHttpx(scratch);
  const rubyEnv = await ensureRubyEnvWithFaraday(scratch);
  const recorded: Record<
    string,
    Record<HelperLanguage, RecordedRequest[]>
  > = {};

  for (const spec of HELPER_CASES) {
    const perLanguage: Record<HelperLanguage, RecordedRequest[]> = {
      typescript: [],
      python: [],
      ruby: [],
    };
    for (const language of HELPER_LANGUAGES) {
      const dir = caseDir(spec.name, language);
      const list: RecordedRequest[] = [];
      for (const invocation of spec.invocations) {
        take();
        if (language === "typescript") {
          await invokeTypeScript(dir, invocation);
        } else if (language === "python") {
          await invokePython(pythonBin, dir, invocation);
        } else {
          await invokeRuby(rubyEnv, dir, invocation);
        }
        const observed = take();
        if (observed.length === 0) {
          throw new Error(
            `${spec.name} (${language}) caller ${invocation.caller} sent no HTTP requests.`,
          );
        }
        for (const req of observed) {
          list.push({
            caller: invocation.caller,
            method: req.method,
            path: req.path,
            ...(invocation.unknown ? { unknown: true as const } : {}),
          });
        }
      }
      perLanguage[language] = list;
    }

    const tsKey = canonicalRequests(perLanguage.typescript);
    for (const language of ["python", "ruby"] as const) {
      const otherKey = canonicalRequests(perLanguage[language]);
      if (otherKey !== tsKey) {
        throw new Error(
          `${spec.name}: ${language} sent ${otherKey}, expected ${tsKey}`,
        );
      }
    }
    recorded[spec.name] = perLanguage;
    process.stderr.write(
      `  recorded ${spec.name.padEnd(20)} ${perLanguage.typescript.map((r) => `${r.caller}:${r.method} ${r.path}`).join(", ")}\n`,
    );
  }

  const outFile = path.join(CLIENT_HELPERS_DIR, "recorded.json");
  fs.writeFileSync(outFile, `${JSON.stringify(recorded, null, 2)}\n`);
  process.stderr.write(`Wrote ${outFile}\n`);
} finally {
  server.close();
  fs.rmSync(scratch, { recursive: true, force: true });
}
