/**
 * Runs helper conformance programs offline, records what each caller actually
 * touches, verifies all three languages agree for every case, and writes
 * `helpers/<kind>/recorded.json`.
 *
 * Usage:
 *   npm run -w @suss/conformance helpers:record
 *   npm run -w @suss/conformance helpers:record -- --kind env
 */

import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { Kind, parse } from "graphql";

import {
  BUCKET_HELPER_CASES,
  caseDir,
  DYNAMO_RECORD_PORT,
  ENV_HELPER_CASES,
  GRAPHQL_HELPER_CASES,
  GRAPHQL_RECORD_PORT,
  graphqlDocumentFields,
  HELPER_KINDS,
  HELPER_LANGUAGES,
  HTTP_HELPER_CASES,
  kindDir,
  QUEUE_HELPER_CASES,
  RECORD_HOST,
  RECORD_PORT,
  RECORD_STAGE,
  S3_RECORD_PORT,
  SNS_RECORD_PORT,
  SNS_TOPIC_PREFIX,
  SQS_RECORD_PORT,
  TABLE_HELPER_CASES,
  TOPIC_HELPER_CASES,
  toSnakeCase,
} from "./helpers.js";
import { sqlAccesses } from "./sqlAccesses.js";

import type { SelectionSetNode } from "graphql";
import type {
  CallerInvocation,
  HelperKind,
  HelperLanguage,
  RecordedBucketAccess,
  RecordedEnvRead,
  RecordedGraphqlOperation,
  RecordedHttpRequest,
  RecordedQueueSend,
  RecordedTableAccess,
  RecordedTopicPublish,
} from "./helpers.js";

interface ObservedHttp {
  readonly method: string;
  readonly path: string;
}

interface ObservedQueue {
  readonly queue: string;
  readonly payload: readonly string[];
}

interface ObservedTable {
  readonly access: "read" | "write";
  readonly table: string;
  readonly filters: readonly string[];
}

const TSX_BIN = path.resolve(
  import.meta.dirname,
  "../../../node_modules/.bin/tsx",
);

function runChecked(
  cmd: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, 60_000);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(
          new Error(
            `${cmd} ${args.join(" ")} exited ${String(code ?? signal)} in ${cwd}:\n${Buffer.concat([...out, ...err]).toString("utf8")}`,
          ),
        );
        return;
      }
      resolve(Buffer.concat(out).toString("utf8"));
    });
  });
}

function startRecorderServer(): Promise<{
  server: http.Server;
  take: () => ObservedHttp[];
}> {
  const received: ObservedHttp[] = [];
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

async function invokeHttpTypeScript(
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
  await runChecked(TSX_BIN, ["-e", driver], dir);
}

async function invokeHttpPython(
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
  await runChecked(pythonBin, ["-B", "-c", driver], dir, {
    PYTHONDONTWRITEBYTECODE: "1",
  });
}

async function invokeHttpRuby(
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
  await runChecked("ruby", ["-e", driver], dir, rubyEnv);
}

async function invokeEnvTypeScript(
  dir: string,
  invocation: CallerInvocation,
): Promise<string[]> {
  const argsJson = JSON.stringify(invocation.args ?? []);
  const mainPath = JSON.stringify(path.join(dir, "main.ts"));
  const driver = [
    "(async () => {",
    `  const mod = await import(${mainPath});`,
    `  const fn = (mod as Record<string, (...a: unknown[]) => unknown>)[${JSON.stringify(invocation.caller)}];`,
    `  if (typeof fn !== "function") throw new Error("missing export " + ${JSON.stringify(invocation.caller)});`,
    "  const seen: string[] = [];",
    "  const origEnv = process.env;",
    '  Object.defineProperty(process, "env", {',
    "    configurable: true,",
    "    value: new Proxy(origEnv, {",
    "      get(target, prop, receiver) {",
    '        if (typeof prop === "string") { seen.push(prop); return "recorded"; }',
    "        return Reflect.get(target, prop, receiver);",
    "      },",
    "    }),",
    "  });",
    `  try { await fn(...${argsJson}); } finally { Object.defineProperty(process, "env", { configurable: true, value: origEnv }); }`,
    "  process.stdout.write(JSON.stringify(seen));",
    "})().catch((err) => { console.error(err); process.exit(1); });",
  ].join("\n");
  const out = await runChecked(TSX_BIN, ["-e", driver], dir);
  return JSON.parse(out.trim()) as string[];
}

async function invokeEnvPython(
  dir: string,
  invocation: CallerInvocation,
): Promise<string[]> {
  const fnName = toSnakeCase(invocation.caller);
  const argsJson = JSON.stringify(invocation.args ?? []);
  const driver = [
    "import json, os, sys",
    `sys.path.insert(0, ${JSON.stringify(dir)})`,
    "import main",
    "seen = []",
    "class TrackingEnv(dict):",
    "    def __getitem__(self, key):",
    "        seen.append(str(key))",
    '        return "recorded"',
    "    def get(self, key, default=None):",
    "        seen.append(str(key))",
    '        return "recorded"',
    "orig = os.environ",
    "os.environ = TrackingEnv()",
    "try:",
    `    getattr(main, ${JSON.stringify(fnName)})(*json.loads(${JSON.stringify(argsJson)}))`,
    "finally:",
    "    os.environ = orig",
    "print(json.dumps(seen))",
  ].join("\n");
  const out = await runChecked("python3", ["-B", "-c", driver], dir, {
    PYTHONDONTWRITEBYTECODE: "1",
  });
  return JSON.parse(out.trim()) as string[];
}

async function invokeEnvRuby(
  dir: string,
  invocation: CallerInvocation,
): Promise<string[]> {
  const fnName = toSnakeCase(invocation.caller);
  const argsJson = JSON.stringify(invocation.args ?? []);
  const driver = [
    'require "json"',
    `require_relative ${JSON.stringify(path.join(dir, "main"))}`,
    "$seen = []",
    "$recording = false",
    "module TrackEnv",
    "  def [](key)",
    "    if $recording",
    "      $seen << key.to_s",
    '      return "recorded"',
    "    end",
    "    super",
    "  end",
    "  def fetch(key, *rest, &blk)",
    "    if $recording",
    "      $seen << key.to_s",
    '      return "recorded"',
    "    end",
    "    super",
    "  end",
    "end",
    "ENV.singleton_class.prepend(TrackEnv)",
    `args = JSON.parse(${JSON.stringify(argsJson)})`,
    "$recording = true",
    `begin; App.public_send(${JSON.stringify(fnName)}, *args); ensure; $recording = false; end`,
    "puts JSON.generate($seen)",
  ].join("\n");
  const out = await runChecked("ruby", ["-e", driver], dir);
  return JSON.parse(out.trim()) as string[];
}

function canonicalHttp(requests: readonly RecordedHttpRequest[]): string {
  return JSON.stringify(
    [...requests].sort((a, b) =>
      `${a.caller}|${a.method}|${a.path}`.localeCompare(
        `${b.caller}|${b.method}|${b.path}`,
      ),
    ),
  );
}

function canonicalEnv(reads: readonly RecordedEnvRead[]): string {
  return JSON.stringify(
    [...reads].sort((a, b) =>
      `${a.caller}|${a.variable}`.localeCompare(`${b.caller}|${b.variable}`),
    ),
  );
}

function canonicalQueue(sends: readonly RecordedQueueSend[]): string {
  return JSON.stringify(
    [...sends].sort((a, b) =>
      `${a.caller}|${a.queue}|${(a.payload ?? []).join(",")}`.localeCompare(
        `${b.caller}|${b.queue}|${(b.payload ?? []).join(",")}`,
      ),
    ),
  );
}

function startSqsRecorderServer(): Promise<{
  server: http.Server;
  take: () => ObservedQueue[];
}> {
  const received: ObservedQueue[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let queueUrl = "";
      let messageBody = "";
      if (raw.trimStart().startsWith("{")) {
        const parsed = JSON.parse(raw) as {
          QueueUrl?: string;
          MessageBody?: string;
        };
        queueUrl = parsed.QueueUrl ?? "";
        messageBody = parsed.MessageBody ?? "";
      } else {
        const params = new URLSearchParams(raw);
        queueUrl = params.get("QueueUrl") ?? "";
        messageBody = params.get("MessageBody") ?? "";
      }
      const parsedUrl = new URL(queueUrl);
      const queue = parsedUrl.pathname.split("/").filter(Boolean).at(-1) ?? "";
      let payload: string[] = [];
      try {
        const parsedBody = JSON.parse(messageBody) as unknown;
        if (
          typeof parsedBody === "object" &&
          parsedBody !== null &&
          !Array.isArray(parsedBody)
        ) {
          payload = Object.keys(parsedBody).sort();
        }
      } catch {
        payload = [];
      }
      received.push({ queue, payload });
      const md5 = crypto
        .createHash("md5")
        .update(messageBody, "utf8")
        .digest("hex");
      res.writeHead(200, { "content-type": "application/x-amz-json-1.0" });
      res.end(
        JSON.stringify({
          MessageId: "rec-1",
          MD5OfMessageBody: md5,
        }),
      );
    });
  });

  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(SQS_RECORD_PORT, RECORD_HOST, () => {
      resolve({
        server,
        take: () => received.splice(0, received.length),
      });
    });
  });
}

async function ensurePythonWithCelery(scratch: string): Promise<string> {
  const probe = spawnSync("python3", ["-c", "import celery"], {
    stdio: "ignore",
  });
  if (probe.status === 0) {
    return "python3";
  }
  const venv = path.join(scratch, "py-celery-venv");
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
      "celery",
    ],
    scratch,
  );
  return py;
}

async function ensureRubyEnvWithSidekiq(
  scratch: string,
): Promise<NodeJS.ProcessEnv> {
  const probe = spawnSync("ruby", ["-rsidekiq", "-e", ""], { stdio: "ignore" });
  if (probe.status === 0) {
    return {};
  }
  const gemHome = path.join(scratch, "rb-sidekiq-gems");
  fs.mkdirSync(gemHome, { recursive: true });
  await runChecked(
    "gem",
    ["install", "--no-document", "--install-dir", gemHome, "sidekiq"],
    scratch,
  );
  return { GEM_HOME: gemHome, GEM_PATH: gemHome };
}

async function invokeQueueTypeScript(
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
  await runChecked(TSX_BIN, ["-e", driver], dir, { STAGE: RECORD_STAGE });
}

async function invokeQueuePython(
  pythonBin: string,
  dir: string,
  invocation: CallerInvocation,
): Promise<ObservedQueue[]> {
  const fnName = toSnakeCase(invocation.caller);
  const argsJson = JSON.stringify(invocation.args ?? []);
  const driver = [
    "import json, sys",
    "from celery.signals import before_task_publish",
    `sys.path.insert(0, ${JSON.stringify(dir)})`,
    "import main",
    "seen = []",
    "@before_task_publish.connect",
    "def on_publish(sender=None, body=None, **extra):",
    "    kwargs = body[1] if isinstance(body, tuple) and len(body) >= 2 and isinstance(body[1], dict) else {}",
    '    seen.append({"queue": str(sender), "payload": sorted(kwargs.keys())})',
    `getattr(main, ${JSON.stringify(fnName)})(*json.loads(${JSON.stringify(argsJson)}))`,
    "print(json.dumps(seen))",
  ].join("\n");
  const out = await runChecked(pythonBin, ["-B", "-c", driver], dir, {
    PYTHONDONTWRITEBYTECODE: "1",
    STAGE: RECORD_STAGE,
  });
  return JSON.parse(out.trim().split("\n").at(-1) ?? "[]") as ObservedQueue[];
}

async function invokeQueueRuby(
  rubyEnv: NodeJS.ProcessEnv,
  dir: string,
  invocation: CallerInvocation,
): Promise<ObservedQueue[]> {
  const fnName = toSnakeCase(invocation.caller);
  const argsJson = JSON.stringify(invocation.args ?? []);
  const driver = [
    'require "json"',
    'require "sidekiq/testing"',
    "Sidekiq::Testing.fake!",
    "Sidekiq::Queues.clear_all",
    `require_relative ${JSON.stringify(path.join(dir, "main"))}`,
    `args = JSON.parse(${JSON.stringify(argsJson)})`,
    `App.public_send(${JSON.stringify(fnName)}, *args)`,
    "seen = []",
    "Sidekiq::Queues.jobs_by_queue.each do |queue_name, jobs|",
    "  jobs.each do |job|",
    '    first = job["args"].first',
    "    keys = first.is_a?(Hash) ? first.keys.map(&:to_s).sort : []",
    '    seen << { "queue" => queue_name.to_s, "payload" => keys }',
    "  end",
    "end",
    "puts JSON.generate(seen)",
  ].join("\n");
  const out = await runChecked("ruby", ["-e", driver], dir, {
    ...rubyEnv,
    STAGE: RECORD_STAGE,
  });
  return JSON.parse(out.trim().split("\n").at(-1) ?? "[]") as ObservedQueue[];
}

async function recordQueue(): Promise<void> {
  const scratch = fs.mkdtempSync(
    path.join(os.tmpdir(), "suss-record-queue-helpers-"),
  );
  const { server, take } = await startSqsRecorderServer();
  try {
    const pythonBin = await ensurePythonWithCelery(scratch);
    const rubyEnv = await ensureRubyEnvWithSidekiq(scratch);
    const recorded: Record<
      string,
      Record<HelperLanguage, RecordedQueueSend[]>
    > = {};

    for (const spec of QUEUE_HELPER_CASES) {
      const perLanguage: Record<HelperLanguage, RecordedQueueSend[]> = {
        typescript: [],
        python: [],
        ruby: [],
      };
      for (const language of HELPER_LANGUAGES) {
        const dir = caseDir("queue", spec.name, language);
        const list: RecordedQueueSend[] = [];
        for (const invocation of spec.invocations) {
          let observed: ObservedQueue[];
          if (language === "typescript") {
            take();
            await invokeQueueTypeScript(dir, invocation);
            observed = take();
          } else if (language === "python") {
            observed = await invokeQueuePython(pythonBin, dir, invocation);
          } else {
            observed = await invokeQueueRuby(rubyEnv, dir, invocation);
          }
          if (observed.length === 0) {
            throw new Error(
              `queue/${spec.name} (${language}) caller ${invocation.caller} sent no queue messages.`,
            );
          }
          for (const msg of observed) {
            list.push({
              caller: invocation.caller,
              queue: msg.queue,
              ...(invocation.recordPayload ? { payload: msg.payload } : {}),
              ...(invocation.partialSuffix === undefined
                ? {}
                : { partialSuffix: invocation.partialSuffix }),
              ...(invocation.unknown ? { unknown: true as const } : {}),
              ...(invocation.mayBeUnread ? { mayBeUnread: true as const } : {}),
            });
          }
        }
        perLanguage[language] = list;
      }

      const tsKey = canonicalQueue(perLanguage.typescript);
      for (const language of ["python", "ruby"] as const) {
        const otherKey = canonicalQueue(perLanguage[language]);
        if (otherKey !== tsKey) {
          throw new Error(
            `queue/${spec.name}: ${language} sent ${otherKey}, expected ${tsKey}`,
          );
        }
      }
      recorded[spec.name] = perLanguage;
      process.stderr.write(
        `  recorded queue/${spec.name.padEnd(20)} ${perLanguage.typescript.map((r) => `${r.caller}:${r.queue}${r.payload ? `[${r.payload.join(",")}]` : ""}`).join(", ")}\n`,
      );
    }

    const outFile = path.join(kindDir("queue"), "recorded.json");
    fs.writeFileSync(outFile, `${JSON.stringify(recorded, null, 2)}\n`);
    process.stderr.write(`Wrote ${outFile}\n`);
  } finally {
    server.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function canonicalTable(entries: readonly RecordedTableAccess[]): string {
  return JSON.stringify(
    [...entries].sort((a, b) =>
      `${a.caller}|${a.access}|${a.table}|${(a.filters ?? []).join(",")}`.localeCompare(
        `${b.caller}|${b.access}|${b.table}|${(b.filters ?? []).join(",")}`,
      ),
    ),
  );
}

function startDynamoRecorderServer(): Promise<{
  server: http.Server;
  take: () => ObservedTable[];
}> {
  const received: ObservedTable[] = [];
  const READ_OPS = new Set(["GetItem", "Query", "Scan", "BatchGetItem"]);
  const WRITE_OPS = new Set([
    "PutItem",
    "UpdateItem",
    "DeleteItem",
    "BatchWriteItem",
  ]);
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const targetHeader = String(req.headers["x-amz-target"] ?? "");
      const op = targetHeader.split(".").at(-1) ?? "";
      const access: "read" | "write" = WRITE_OPS.has(op)
        ? "write"
        : READ_OPS.has(op)
          ? "read"
          : (() => {
              throw new Error(`Unexpected DynamoDB target: ${targetHeader}`);
            })();
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        TableName?: string;
        Key?: Record<string, unknown>;
      };
      const table = body.TableName ?? "";
      const filters = Object.keys(body.Key ?? {}).sort();
      received.push({ access, table, filters });
      res.writeHead(200, { "content-type": "application/x-amz-json-1.0" });
      res.end("{}");
    });
  });

  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(DYNAMO_RECORD_PORT, RECORD_HOST, () => {
      resolve({
        server,
        take: () => received.splice(0, received.length),
      });
    });
  });
}

async function ensureNodeWithDynamoDb(scratch: string): Promise<string> {
  const work = path.join(scratch, "ts-dynamo");
  fs.mkdirSync(work, { recursive: true });
  fs.writeFileSync(
    path.join(work, "package.json"),
    JSON.stringify({
      name: "dynamo-recorder",
      private: true,
      type: "module",
    }),
  );
  await runChecked(
    "npm",
    [
      "install",
      "--no-audit",
      "--no-fund",
      "--silent",
      "@aws-sdk/client-dynamodb",
      "@aws-sdk/lib-dynamodb",
    ],
    work,
  );
  return work;
}

async function ensurePythonWithSqlAlchemy(scratch: string): Promise<string> {
  const probe = spawnSync("python3", ["-c", "import sqlalchemy"], {
    stdio: "ignore",
  });
  if (probe.status === 0) {
    return "python3";
  }
  const venv = path.join(scratch, "py-sa-venv");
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
      "sqlalchemy",
    ],
    scratch,
  );
  return py;
}

function createRubyPgStandIn(scratch: string): string {
  const libDir = path.join(scratch, "rb-pg-lib");
  fs.mkdirSync(libDir, { recursive: true });
  fs.writeFileSync(
    path.join(libDir, "pg.rb"),
    [
      "module PG",
      "  class Connection",
      "    def exec(sql)",
      "      $seen_sql << sql.to_s",
      "      []",
      "    end",
      "    def exec_params(sql, _params = [])",
      "      $seen_sql << sql.to_s",
      "      []",
      "    end",
      "  end",
      "  def self.connect(*)",
      "    Connection.new",
      "  end",
      "end",
      "",
    ].join("\n"),
  );
  return libDir;
}

async function invokeTableTypeScript(
  dynamoWork: string,
  caseName: string,
  dir: string,
  invocation: CallerInvocation,
): Promise<void> {
  const runDir = path.join(dynamoWork, `case-${caseName}`);
  fs.mkdirSync(runDir, { recursive: true });
  for (const file of fs.readdirSync(dir)) {
    if (file.endsWith(".ts")) {
      fs.copyFileSync(path.join(dir, file), path.join(runDir, file));
    }
  }
  const argsJson = JSON.stringify(invocation.args ?? []);
  const mainPath = JSON.stringify(path.join(runDir, "main.ts"));
  const driver = [
    "(async () => {",
    `  const mod = await import(${mainPath});`,
    `  const fn = (mod as Record<string, (...a: unknown[]) => unknown>)[${JSON.stringify(invocation.caller)}];`,
    `  if (typeof fn !== "function") throw new Error("missing export " + ${JSON.stringify(invocation.caller)});`,
    `  await fn(...${argsJson});`,
    "})().catch((err) => { console.error(err); process.exit(1); });",
  ].join("\n");
  await runChecked(TSX_BIN, ["-e", driver], runDir, { STAGE: RECORD_STAGE });
}

async function invokeTablePython(
  pythonBin: string,
  dir: string,
  invocation: CallerInvocation,
): Promise<ObservedTable[]> {
  const fnName = toSnakeCase(invocation.caller);
  const argsJson = JSON.stringify(invocation.args ?? []);
  const driver = [
    "import json, sys",
    "from sqlalchemy import event",
    "from sqlalchemy.exc import OperationalError",
    `sys.path.insert(0, ${JSON.stringify(dir)})`,
    "import main",
    "engines = []",
    'if hasattr(main, "engine"): engines.append(main.engine)',
    'if "helper" in sys.modules and hasattr(sys.modules["helper"], "engine"): engines.append(sys.modules["helper"].engine)',
    "seen = []",
    "for eng in engines:",
    '    @event.listens_for(eng, "before_cursor_execute")',
    "    def on_exec(conn, cursor, statement, parameters, context, executemany):",
    "        seen.append(str(statement))",
    "try:",
    `    getattr(main, ${JSON.stringify(fnName)})(*json.loads(${JSON.stringify(argsJson)}))`,
    "except OperationalError as err:",
    '    if "no such table" not in str(err): raise',
    "print(json.dumps(seen))",
  ].join("\n");
  const out = await runChecked(pythonBin, ["-B", "-c", driver], dir, {
    PYTHONDONTWRITEBYTECODE: "1",
    STAGE: RECORD_STAGE,
  });
  const statements = JSON.parse(
    out.trim().split("\n").at(-1) ?? "[]",
  ) as string[];
  return sqlAccesses(statements).map((a) => ({
    access: a.access,
    table: a.table,
    filters: a.filters,
  }));
}

async function invokeTableRuby(
  pgLibDir: string,
  dir: string,
  invocation: CallerInvocation,
): Promise<ObservedTable[]> {
  const fnName = toSnakeCase(invocation.caller);
  const argsJson = JSON.stringify(invocation.args ?? []);
  const driver = [
    'require "json"',
    "$seen_sql = []",
    `require_relative ${JSON.stringify(path.join(dir, "main"))}`,
    `args = JSON.parse(${JSON.stringify(argsJson)})`,
    `App.public_send(${JSON.stringify(fnName)}, *args)`,
    "puts JSON.generate($seen_sql)",
  ].join("\n");
  const out = await runChecked("ruby", ["-I", pgLibDir, "-e", driver], dir, {
    STAGE: RECORD_STAGE,
    DATABASE_URL: "postgres://127.0.0.1/recorded",
  });
  const statements = JSON.parse(
    out.trim().split("\n").at(-1) ?? "[]",
  ) as string[];
  return sqlAccesses(statements).map((a) => ({
    access: a.access,
    table: a.table,
    filters: a.filters,
  }));
}

async function recordTable(): Promise<void> {
  const scratch = fs.mkdtempSync(
    path.join(os.tmpdir(), "suss-record-table-helpers-"),
  );
  const { server, take } = await startDynamoRecorderServer();
  try {
    const dynamoWork = await ensureNodeWithDynamoDb(scratch);
    const pythonBin = await ensurePythonWithSqlAlchemy(scratch);
    const pgLibDir = createRubyPgStandIn(scratch);
    const recorded: Record<
      string,
      Record<HelperLanguage, RecordedTableAccess[]>
    > = {};

    for (const spec of TABLE_HELPER_CASES) {
      const perLanguage: Record<HelperLanguage, RecordedTableAccess[]> = {
        typescript: [],
        python: [],
        ruby: [],
      };
      for (const language of HELPER_LANGUAGES) {
        const dir = caseDir("table", spec.name, language);
        const list: RecordedTableAccess[] = [];
        for (const invocation of spec.invocations) {
          let observed: ObservedTable[];
          if (language === "typescript") {
            take();
            await invokeTableTypeScript(dynamoWork, spec.name, dir, invocation);
            observed = take();
          } else if (language === "python") {
            observed = await invokeTablePython(pythonBin, dir, invocation);
          } else {
            observed = await invokeTableRuby(pgLibDir, dir, invocation);
          }
          if (observed.length === 0) {
            throw new Error(
              `table/${spec.name} (${language}) caller ${invocation.caller} recorded no table accesses.`,
            );
          }
          for (const op of observed) {
            list.push({
              caller: invocation.caller,
              access: op.access,
              table: op.table,
              ...(invocation.recordFilters ? { filters: op.filters } : {}),
              ...(invocation.partialSuffix === undefined
                ? {}
                : { partialSuffix: invocation.partialSuffix }),
              ...(invocation.unknown ? { unknown: true as const } : {}),
              ...(invocation.mayBeUnread ? { mayBeUnread: true as const } : {}),
            });
          }
        }
        perLanguage[language] = list;
      }

      const tsKey = canonicalTable(perLanguage.typescript);
      for (const language of ["python", "ruby"] as const) {
        const otherKey = canonicalTable(perLanguage[language]);
        if (otherKey !== tsKey) {
          throw new Error(
            `table/${spec.name}: ${language} accessed ${otherKey}, expected ${tsKey}`,
          );
        }
      }
      recorded[spec.name] = perLanguage;
      process.stderr.write(
        `  recorded table/${spec.name.padEnd(20)} ${perLanguage.typescript.map((r) => `${r.caller}:${r.access} ${r.table}${r.filters ? `[${r.filters.join(",")}]` : ""}`).join(", ")}\n`,
      );
    }

    const outFile = path.join(kindDir("table"), "recorded.json");
    fs.writeFileSync(outFile, `${JSON.stringify(recorded, null, 2)}\n`);
    process.stderr.write(`Wrote ${outFile}\n`);
  } finally {
    server.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

async function recordHttp(): Promise<void> {
  const scratch = fs.mkdtempSync(
    path.join(os.tmpdir(), "suss-record-http-helpers-"),
  );
  const { server, take } = await startRecorderServer();
  try {
    const pythonBin = await ensurePythonWithHttpx(scratch);
    const rubyEnv = await ensureRubyEnvWithFaraday(scratch);
    const recorded: Record<
      string,
      Record<HelperLanguage, RecordedHttpRequest[]>
    > = {};

    for (const spec of HTTP_HELPER_CASES) {
      const perLanguage: Record<HelperLanguage, RecordedHttpRequest[]> = {
        typescript: [],
        python: [],
        ruby: [],
      };
      for (const language of HELPER_LANGUAGES) {
        const dir = caseDir("http", spec.name, language);
        const list: RecordedHttpRequest[] = [];
        for (const invocation of spec.invocations) {
          take();
          if (language === "typescript") {
            await invokeHttpTypeScript(dir, invocation);
          } else if (language === "python") {
            await invokeHttpPython(pythonBin, dir, invocation);
          } else {
            await invokeHttpRuby(rubyEnv, dir, invocation);
          }
          const observed = take();
          if (observed.length === 0) {
            throw new Error(
              `http/${spec.name} (${language}) caller ${invocation.caller} sent no HTTP requests.`,
            );
          }
          for (const req of observed) {
            list.push({
              caller: invocation.caller,
              method: req.method,
              path: req.path,
              ...(invocation.unknown ? { unknown: true as const } : {}),
              ...(invocation.mayBeUnread ? { mayBeUnread: true as const } : {}),
            });
          }
        }
        perLanguage[language] = list;
      }

      const tsKey = canonicalHttp(perLanguage.typescript);
      for (const language of ["python", "ruby"] as const) {
        const otherKey = canonicalHttp(perLanguage[language]);
        if (otherKey !== tsKey) {
          throw new Error(
            `http/${spec.name}: ${language} sent ${otherKey}, expected ${tsKey}`,
          );
        }
      }
      recorded[spec.name] = perLanguage;
      process.stderr.write(
        `  recorded http/${spec.name.padEnd(20)} ${perLanguage.typescript.map((r) => `${r.caller}:${r.method} ${r.path}`).join(", ")}\n`,
      );
    }

    const outFile = path.join(kindDir("http"), "recorded.json");
    fs.writeFileSync(outFile, `${JSON.stringify(recorded, null, 2)}\n`);
    process.stderr.write(`Wrote ${outFile}\n`);
  } finally {
    server.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

async function recordEnv(): Promise<void> {
  const recorded: Record<
    string,
    Record<HelperLanguage, RecordedEnvRead[]>
  > = {};

  for (const spec of ENV_HELPER_CASES) {
    const perLanguage: Record<HelperLanguage, RecordedEnvRead[]> = {
      typescript: [],
      python: [],
      ruby: [],
    };
    for (const language of HELPER_LANGUAGES) {
      const dir = caseDir("env", spec.name, language);
      const list: RecordedEnvRead[] = [];
      for (const invocation of spec.invocations) {
        const observed =
          language === "typescript"
            ? await invokeEnvTypeScript(dir, invocation)
            : language === "python"
              ? await invokeEnvPython(dir, invocation)
              : await invokeEnvRuby(dir, invocation);
        if (observed.length === 0) {
          throw new Error(
            `env/${spec.name} (${language}) caller ${invocation.caller} read no environment variables.`,
          );
        }
        for (const variable of observed) {
          list.push({
            caller: invocation.caller,
            variable,
            ...(invocation.unknown ? { unknown: true as const } : {}),
            ...(invocation.mayBeUnread ? { mayBeUnread: true as const } : {}),
          });
        }
      }
      perLanguage[language] = list;
    }

    const tsKey = canonicalEnv(perLanguage.typescript);
    for (const language of ["python", "ruby"] as const) {
      const otherKey = canonicalEnv(perLanguage[language]);
      if (otherKey !== tsKey) {
        throw new Error(
          `env/${spec.name}: ${language} read ${otherKey}, expected ${tsKey}`,
        );
      }
    }
    recorded[spec.name] = perLanguage;
    process.stderr.write(
      `  recorded env/${spec.name.padEnd(20)} ${perLanguage.typescript.map((r) => `${r.caller}:${r.variable}`).join(", ")}\n`,
    );
  }

  const outFile = path.join(kindDir("env"), "recorded.json");
  fs.writeFileSync(outFile, `${JSON.stringify(recorded, null, 2)}\n`);
  process.stderr.write(`Wrote ${outFile}\n`);
}

interface ObservedGraphql {
  readonly operationType: "query" | "mutation" | "subscription";
  readonly operationName: string;
  readonly fields: readonly string[];
  readonly variables: readonly string[];
}

function buildStubData(
  selectionSet: SelectionSetNode,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const selection of selectionSet.selections) {
    if (selection.kind === Kind.FIELD) {
      const name = selection.alias?.value ?? selection.name.value;
      if (name === "__typename") {
        result[name] = "Stub";
      } else if (selection.selectionSet !== undefined) {
        result[name] = buildStubData(selection.selectionSet);
      } else {
        result[name] = "1";
      }
    }
  }
  return result;
}

function ensureApolloInstall(): string {
  const dir = path.join(os.tmpdir(), "suss-helper-apollo");
  const pkg = path.join(
    dir,
    "node_modules",
    "@apollo",
    "client",
    "package.json",
  );
  const reactPkg = path.join(dir, "node_modules", "react", "package.json");
  if (!fs.existsSync(pkg) || !fs.existsSync(reactPkg)) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "suss-helper-apollo", private: true }),
    );
    const install = spawnSync(
      "npm",
      [
        "install",
        "--no-audit",
        "--no-fund",
        "@apollo/client@3.13.8",
        "graphql@16.10.0",
        "react@19.1.0",
      ],
      { cwd: dir, encoding: "utf8", timeout: 120_000 },
    );
    if (install.status !== 0) {
      throw new Error(
        `Failed to install @apollo/client for recording:\n${install.stderr}${install.stdout}`,
      );
    }
  }
  return dir;
}

function startGraphqlServer(): Promise<{
  server: http.Server;
  drain: () => ObservedGraphql[];
}> {
  const observed: ObservedGraphql[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const parsed = JSON.parse(raw) as {
        query?: string;
        operationName?: string;
        variables?: Record<string, unknown>;
      };
      const query = parsed.query ?? "";
      const ast = parse(query);
      let data: Record<string, unknown> = {};
      for (const def of ast.definitions) {
        if (def.kind === Kind.OPERATION_DEFINITION) {
          const opName = parsed.operationName ?? def.name?.value ?? "Anonymous";
          observed.push({
            operationType: def.operation,
            operationName: opName,
            fields: graphqlDocumentFields(query),
            variables: Object.keys(parsed.variables ?? {}).sort(),
          });
          data = buildStubData(def.selectionSet);
        }
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data }));
    });
  });
  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(GRAPHQL_RECORD_PORT, RECORD_HOST, () => {
      resolve({
        server,
        drain: () => observed.splice(0, observed.length),
      });
    });
  });
}

async function invokeGraphqlTypeScript(
  dir: string,
  invocation: CallerInvocation,
  apolloDir: string,
): Promise<void> {
  const runDir = fs.mkdtempSync(path.join(apolloDir, "run-"));
  try {
    fs.cpSync(dir, runDir, {
      recursive: true,
      filter: (entry) => path.basename(entry) !== "package.json",
    });
    const mainFile = path.join(runDir, "main.ts");
    const argsJson = JSON.stringify(invocation.args ?? []);
    const runner = path.join(runDir, "invoke_graphql.mts");
    const script = invocation.runtimeDocArg
      ? `import * as mod from ${JSON.stringify(mainFile)};\nawait (mod as Record<string, (...a: unknown[]) => unknown>)[${JSON.stringify(invocation.caller)}]((mod as Record<string, unknown>).RUNTIME_DOC);\n`
      : `import * as mod from ${JSON.stringify(mainFile)};\nawait (mod as Record<string, (...a: unknown[]) => unknown>)[${JSON.stringify(invocation.caller)}](...${argsJson});\n`;
    fs.writeFileSync(runner, script);
    await runChecked(TSX_BIN, [runner], runDir);
  } finally {
    fs.rmSync(runDir, { recursive: true, force: true });
  }
}

async function recordGraphql(): Promise<void> {
  const apolloDir = ensureApolloInstall();
  const { server, drain } = await startGraphqlServer();
  try {
    const recorded: Record<string, { typescript: RecordedGraphqlOperation[] }> =
      {};
    for (const spec of GRAPHQL_HELPER_CASES) {
      const dir = caseDir("graphql", spec.name, "typescript");
      const list: RecordedGraphqlOperation[] = [];
      for (const invocation of spec.invocations) {
        drain();
        await invokeGraphqlTypeScript(dir, invocation, apolloDir);
        const observed = drain();
        if (observed.length === 0) {
          throw new Error(
            `graphql/${spec.name} (typescript) caller ${invocation.caller} sent no GraphQL operations.`,
          );
        }
        for (const op of observed) {
          list.push({
            caller: invocation.caller,
            operationType: op.operationType,
            operationName: op.operationName,
            fields: op.fields,
            ...(invocation.recordVariables ? { variables: op.variables } : {}),
            ...(invocation.unknown ? { unknown: true as const } : {}),
            ...(invocation.mayBeUnread ? { mayBeUnread: true as const } : {}),
          });
        }
      }
      recorded[spec.name] = { typescript: list };
      process.stderr.write(
        `  recorded graphql/${spec.name.padEnd(20)} ${list.map((r) => `${r.caller}:${r.operationType} ${r.operationName}[${r.fields.join(",")}]`).join(", ")}\n`,
      );
    }

    const outFile = path.join(kindDir("graphql"), "recorded.json");
    fs.writeFileSync(outFile, `${JSON.stringify(recorded, null, 2)}\n`);
    process.stderr.write(`Wrote ${outFile}\n`);
  } finally {
    server.close();
  }
}

interface ObservedBucket {
  readonly access: "read" | "write";
  readonly bucket: string;
  readonly prefixes: readonly string[];
}

interface ObservedTopic {
  readonly topic: string;
  readonly payload: readonly string[];
}

function ensureS3Install(): string {
  const dir = path.join(os.tmpdir(), "suss-helper-aws-s3");
  const pkg = path.join(
    dir,
    "node_modules",
    "@aws-sdk",
    "client-s3",
    "package.json",
  );
  if (!fs.existsSync(pkg)) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "suss-helper-aws-s3", private: true }),
    );
    const install = spawnSync(
      "npm",
      ["install", "--no-audit", "--no-fund", "@aws-sdk/client-s3@^3.700.0"],
      { cwd: dir, encoding: "utf8", timeout: 120_000 },
    );
    if (install.status !== 0) {
      throw new Error(
        `Failed to install @aws-sdk/client-s3 for recording:\n${install.stderr}${install.stdout}`,
      );
    }
  }
  return dir;
}

function startS3Server(): Promise<{
  server: http.Server;
  drain: () => ObservedBucket[];
}> {
  const observed: ObservedBucket[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const url = new URL(
        req.url ?? "/",
        `http://${RECORD_HOST}:${S3_RECORD_PORT}`,
      );
      const segments = url.pathname.replace(/^\/+/, "").split("/");
      const bucket = decodeURIComponent(segments[0] ?? "");
      const key = segments.slice(1).map(decodeURIComponent).join("/");
      const prefix = url.searchParams.get("prefix");
      const method = (req.method ?? "GET").toUpperCase();
      const access: "read" | "write" =
        method === "PUT" || method === "POST" || method === "DELETE"
          ? "write"
          : "read";
      const prefixes = prefix !== null ? [prefix] : key !== "" ? [key] : [];
      if (bucket !== "") {
        observed.push({ access, bucket, prefixes });
      }
      if (url.searchParams.has("list-type")) {
        res.writeHead(200, {
          "content-type": "application/xml",
          connection: "close",
        });
        res.end(
          `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>${bucket}</Name><IsTruncated>false</IsTruncated></ListBucketResult>`,
        );
      } else if (access === "write") {
        res.writeHead(200, { etag: '"1"', connection: "close" });
        res.end("");
      } else {
        res.writeHead(200, {
          "content-type": "application/json",
          connection: "close",
        });
        res.end("{}");
      }
    });
  });
  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(S3_RECORD_PORT, RECORD_HOST, () => {
      resolve({
        server,
        drain: () => observed.splice(0, observed.length),
      });
    });
  });
}

async function invokeBucketTypeScript(
  dir: string,
  invocation: CallerInvocation,
  s3Dir: string,
): Promise<void> {
  const runDir = fs.mkdtempSync(path.join(s3Dir, "run-"));
  try {
    fs.cpSync(dir, runDir, {
      recursive: true,
      filter: (entry) => path.basename(entry) !== "package.json",
    });
    const mainFile = path.join(runDir, "main.ts");
    const argsJson = JSON.stringify(invocation.args ?? []);
    const runner = path.join(runDir, "invoke_bucket.mts");
    fs.writeFileSync(
      runner,
      `import * as mod from ${JSON.stringify(mainFile)};\nawait (mod as Record<string, (...a: unknown[]) => unknown>)[${JSON.stringify(invocation.caller)}](...${argsJson});\n`,
    );
    await runChecked(TSX_BIN, [runner], runDir, { STAGE: RECORD_STAGE });
  } finally {
    fs.rmSync(runDir, { recursive: true, force: true });
  }
}

async function recordBucket(): Promise<void> {
  const s3Dir = ensureS3Install();
  const { server, drain } = await startS3Server();
  try {
    const recorded: Record<string, { typescript: RecordedBucketAccess[] }> = {};
    for (const spec of BUCKET_HELPER_CASES) {
      const dir = caseDir("bucket", spec.name, "typescript");
      const list: RecordedBucketAccess[] = [];
      for (const invocation of spec.invocations) {
        drain();
        await invokeBucketTypeScript(dir, invocation, s3Dir);
        const observed = drain();
        if (observed.length === 0) {
          throw new Error(
            `bucket/${spec.name} (typescript) caller ${invocation.caller} sent no S3 requests.`,
          );
        }
        for (const item of observed) {
          list.push({
            caller: invocation.caller,
            access: item.access,
            bucket: item.bucket,
            ...(invocation.recordFilters ? { prefixes: item.prefixes } : {}),
            ...(invocation.partialSuffix === undefined
              ? {}
              : { partialSuffix: invocation.partialSuffix }),
            ...(invocation.unknown ? { unknown: true as const } : {}),
            ...(invocation.mayBeUnread ? { mayBeUnread: true as const } : {}),
          });
        }
      }
      recorded[spec.name] = { typescript: list };
      process.stderr.write(
        `  recorded bucket/${spec.name.padEnd(20)} ${list.map((r) => `${r.caller}:${r.access} ${r.bucket}${r.prefixes ? `[${r.prefixes.join(",")}]` : ""}`).join(", ")}\n`,
      );
    }

    const outFile = path.join(kindDir("bucket"), "recorded.json");
    fs.writeFileSync(outFile, `${JSON.stringify(recorded, null, 2)}\n`);
    process.stderr.write(`Wrote ${outFile}\n`);
  } finally {
    server.close();
  }
}

function startSnsServer(): Promise<{
  server: http.Server;
  drain: () => ObservedTopic[];
}> {
  const observed: ObservedTopic[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const params = new URLSearchParams(raw);
      const topicArn = params.get("TopicArn") ?? params.get("TargetArn") ?? "";
      const message = params.get("Message") ?? "{}";
      const topic = topicArn.startsWith(SNS_TOPIC_PREFIX)
        ? topicArn.slice(SNS_TOPIC_PREFIX.length)
        : topicArn;
      let payload: string[] = [];
      try {
        const parsed = JSON.parse(message) as unknown;
        if (
          parsed !== null &&
          typeof parsed === "object" &&
          !Array.isArray(parsed)
        ) {
          payload = Object.keys(parsed as Record<string, unknown>).sort();
        }
      } catch {
        payload = [];
      }
      if (topic !== "") {
        observed.push({ topic, payload });
      }
      res.writeHead(200, {
        "content-type": "text/xml",
        connection: "close",
      });
      res.end(
        '<PublishResponse xmlns="http://sns.amazonaws.com/doc/2010-03-31/"><PublishResult><MessageId>1</MessageId></PublishResult></PublishResponse>',
      );
    });
  });
  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(SNS_RECORD_PORT, RECORD_HOST, () => {
      resolve({
        server,
        drain: () => observed.splice(0, observed.length),
      });
    });
  });
}

async function invokeTopicTypeScript(
  dir: string,
  invocation: CallerInvocation,
  scratch: string,
): Promise<void> {
  const mainFile = path.join(dir, "main.ts");
  const argsJson = JSON.stringify(invocation.args ?? []);
  const runner = path.join(scratch, "invoke_topic.mts");
  fs.writeFileSync(
    runner,
    `import * as mod from ${JSON.stringify(mainFile)};\nawait (mod as Record<string, (...a: unknown[]) => unknown>)[${JSON.stringify(invocation.caller)}](...${argsJson});\n`,
  );
  await runChecked(TSX_BIN, [runner], dir, { STAGE: RECORD_STAGE });
}

async function recordTopic(): Promise<void> {
  const { server, drain } = await startSnsServer();
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "suss-record-sns-"));
  try {
    const recorded: Record<string, { typescript: RecordedTopicPublish[] }> = {};
    for (const spec of TOPIC_HELPER_CASES) {
      const dir = caseDir("topic", spec.name, "typescript");
      const list: RecordedTopicPublish[] = [];
      for (const invocation of spec.invocations) {
        drain();
        await invokeTopicTypeScript(dir, invocation, scratch);
        const observed = drain();
        if (observed.length === 0) {
          throw new Error(
            `topic/${spec.name} (typescript) caller ${invocation.caller} sent no SNS publishes.`,
          );
        }
        for (const item of observed) {
          list.push({
            caller: invocation.caller,
            topic: item.topic,
            ...(invocation.recordPayload ? { payload: item.payload } : {}),
            ...(invocation.partialSuffix === undefined
              ? {}
              : { partialSuffix: invocation.partialSuffix }),
            ...(invocation.unknown ? { unknown: true as const } : {}),
            ...(invocation.mayBeUnread ? { mayBeUnread: true as const } : {}),
          });
        }
      }
      recorded[spec.name] = { typescript: list };
      process.stderr.write(
        `  recorded topic/${spec.name.padEnd(20)} ${list.map((r) => `${r.caller}:${r.topic}${r.payload ? `[${r.payload.join(",")}]` : ""}`).join(", ")}\n`,
      );
    }

    const outFile = path.join(kindDir("topic"), "recorded.json");
    fs.writeFileSync(outFile, `${JSON.stringify(recorded, null, 2)}\n`);
    process.stderr.write(`Wrote ${outFile}\n`);
  } finally {
    server.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

const kindFlagIdx = process.argv.indexOf("--kind");
const requested =
  kindFlagIdx === -1
    ? [...HELPER_KINDS]
    : [process.argv[kindFlagIdx + 1] as HelperKind];

for (const kind of requested) {
  if (!HELPER_KINDS.includes(kind)) {
    throw new Error(
      `Unknown --kind "${String(kind)}". Expected one of: ${HELPER_KINDS.join(", ")}`,
    );
  }
  if (kind === "http") {
    await recordHttp();
  } else if (kind === "env") {
    await recordEnv();
  } else if (kind === "queue") {
    await recordQueue();
  } else if (kind === "table") {
    await recordTable();
  } else if (kind === "graphql") {
    await recordGraphql();
  } else if (kind === "bucket") {
    await recordBucket();
  } else if (kind === "topic") {
    await recordTopic();
  }
}
