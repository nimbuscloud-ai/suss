/**
 * Runs helper conformance programs offline, records what each caller actually
 * touches, verifies all the kind's languages agree for every case, and writes
 * `helpers/<kind>/recorded.json`. The environment programs need `go` and
 * `cargo` on the path.
 *
 * Usage:
 *   npm run -w @suss/conformance helpers:record
 *   npm run -w @suss/conformance helpers:record -- --kind env
 */

import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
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
  RESPONSE_HELPER_CASES,
  responseCaseDir,
  responseDir,
  S3_RECORD_PORT,
  SNS_RECORD_PORT,
  SNS_TOPIC_PREFIX,
  SQS_RECORD_PORT,
  TABLE_HELPER_CASES,
  TOPIC_HELPER_CASES,
  toSnakeCase,
} from "./helpers.js";
import { LANGUAGE_NAMES } from "./languages.js";
import { invokeEnvCompiled } from "./recordCompiledEnv.js";
import { sortedSet } from "./rows.js";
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
  RecordedJobOutcome,
  RecordedQueueSend,
  RecordedResponseCase,
  RecordedRouteOutcome,
  RecordedTableAccess,
  RecordedTopicPublish,
  ResponseHelperCaseSpec,
} from "./helpers.js";
import type { Language } from "./languages.js";

interface ObservedHttp {
  readonly method: string;
  readonly path: string;
  readonly body: Readonly<Record<string, unknown>>;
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

const HTTP_RESPONSE_BODIES: Readonly<
  Record<string, Readonly<Record<string, unknown>>>
> = {
  "/orders": { ok: true, orderId: "ord-1", total: 42, status: "open" },
  "/users": { ok: true, userId: "usr-1", email: "ada@example.com" },
  "/admin/orders": {
    ok: true,
    orderId: "ord-2",
    total: 99,
    status: "approved",
  },
};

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
    const body = HTTP_RESPONSE_BODIES[parsed.pathname] ?? { ok: true };
    received.push({
      method: (req.method ?? "GET").toUpperCase(),
      path: parsed.pathname,
      body,
    });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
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

function ensureNodeWithAxios(): string {
  const dir = path.join(os.tmpdir(), "suss-helper-http-ts");
  const pkg = path.join(dir, "node_modules", "axios", "package.json");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({
      name: "suss-helper-http-ts",
      private: true,
      type: "module",
    }),
  );
  if (!fs.existsSync(pkg)) {
    const install = spawnSync(
      "npm",
      [
        "install",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "axios@^1.7.0",
      ],
      { cwd: dir, encoding: "utf8", timeout: 120_000 },
    );
    if (install.status !== 0) {
      throw new Error(
        `Failed to install axios for recording:\n${install.stderr}${install.stdout}`,
      );
    }
  }
  return dir;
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

function verifiedBodyFields(
  returned: unknown,
  observed: readonly ObservedHttp[],
  label: string,
): string[] {
  if (
    returned === null ||
    typeof returned !== "object" ||
    Array.isArray(returned)
  ) {
    throw new Error(
      `${label} expected a body-fields object, got ${JSON.stringify(returned)}`,
    );
  }
  const entries = Object.entries(returned as Record<string, unknown>);
  if (entries.length === 0) {
    throw new Error(`${label} returned no body fields.`);
  }
  const body = observed[0]?.body ?? {};
  for (const [key, value] of entries) {
    if (body[key] !== value) {
      throw new Error(
        `${label} field ${key} returned ${JSON.stringify(value)}, expected ${JSON.stringify(body[key])}`,
      );
    }
  }
  return sortedSet(entries.map(([key]) => key));
}

async function invokeHttpTypeScript(
  axiosDir: string,
  dir: string,
  invocation: CallerInvocation,
): Promise<unknown> {
  const argsJson = JSON.stringify(invocation.args ?? []);
  const runDir = fs.mkdtempSync(path.join(axiosDir, "run-"));
  try {
    fs.cpSync(dir, runDir, {
      recursive: true,
      filter: (entry) => path.basename(entry) !== "package.json",
    });
    const mainPath = JSON.stringify(path.join(runDir, "main.ts"));
    const driver = [
      "(async () => {",
      `  const mod = await import(${mainPath});`,
      `  const fn = (mod as Record<string, (...a: unknown[]) => unknown>)[${JSON.stringify(invocation.caller)}];`,
      `  if (typeof fn !== "function") throw new Error("missing export " + ${JSON.stringify(invocation.caller)});`,
      `  const out = await fn(...${argsJson});`,
      ...(invocation.recordFields
        ? ["  process.stdout.write(JSON.stringify(out));"]
        : []),
      "})().catch((err) => { console.error(err); process.exit(1); });",
    ].join("\n");
    const stdout = await runChecked(TSX_BIN, ["-e", driver], runDir);
    return invocation.recordFields ? JSON.parse(stdout.trim()) : undefined;
  } finally {
    fs.rmSync(runDir, { recursive: true, force: true });
  }
}

async function invokeHttpPython(
  pythonBin: string,
  dir: string,
  invocation: CallerInvocation,
): Promise<unknown> {
  const fnName = toSnakeCase(invocation.caller);
  const argsJson = JSON.stringify(invocation.args ?? []);
  const driver = [
    "import json, sys",
    `sys.path.insert(0, ${JSON.stringify(dir)})`,
    "import main",
    `fn = getattr(main, ${JSON.stringify(fnName)})`,
    `out = fn(*json.loads(${JSON.stringify(argsJson)}))`,
    ...(invocation.recordFields ? ["print(json.dumps(out))"] : []),
  ].join("\n");
  const stdout = await runChecked(pythonBin, ["-B", "-c", driver], dir, {
    PYTHONDONTWRITEBYTECODE: "1",
  });
  return invocation.recordFields ? JSON.parse(stdout.trim()) : undefined;
}

async function invokeHttpRuby(
  rubyEnv: NodeJS.ProcessEnv,
  dir: string,
  invocation: CallerInvocation,
): Promise<unknown> {
  const fnName = toSnakeCase(invocation.caller);
  const argsJson = JSON.stringify(invocation.args ?? []);
  const driver = [
    'require "json"',
    `require_relative ${JSON.stringify(path.join(dir, "main"))}`,
    `args = JSON.parse(${JSON.stringify(argsJson)})`,
    `out = send(${JSON.stringify(fnName)}, *args)`,
    ...(invocation.recordFields ? ["puts JSON.generate(out)"] : []),
  ].join("\n");
  const stdout = await runChecked("ruby", ["-e", driver], dir, rubyEnv);
  return invocation.recordFields ? JSON.parse(stdout.trim()) : undefined;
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
    const axiosDir = ensureNodeWithAxios();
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
          let returned: unknown;
          if (language === "typescript") {
            returned = await invokeHttpTypeScript(axiosDir, dir, invocation);
          } else if (language === "python") {
            returned = await invokeHttpPython(pythonBin, dir, invocation);
          } else {
            returned = await invokeHttpRuby(rubyEnv, dir, invocation);
          }
          const observed = take();
          if (observed.length === 0) {
            throw new Error(
              `http/${spec.name} (${language}) caller ${invocation.caller} sent no HTTP requests.`,
            );
          }
          const fields = invocation.recordFields
            ? verifiedBodyFields(
                returned,
                observed,
                `http/${spec.name} (${language}) caller ${invocation.caller}`,
              )
            : undefined;
          for (const req of observed) {
            list.push({
              caller: invocation.caller,
              method: req.method,
              path: req.path,
              ...(fields !== undefined ? { fields } : {}),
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

const INVOKE_ENV: Record<
  Language,
  (dir: string, invocation: CallerInvocation) => Promise<string[]>
> = {
  typescript: invokeEnvTypeScript,
  python: invokeEnvPython,
  ruby: invokeEnvRuby,
  go: (dir, invocation) => invokeEnvCompiled("go", dir, invocation),
  rust: (dir, invocation) => invokeEnvCompiled("rust", dir, invocation),
};

async function recordEnv(): Promise<void> {
  const recorded: Record<string, Record<Language, RecordedEnvRead[]>> = {};

  for (const spec of ENV_HELPER_CASES) {
    const perLanguage: Record<Language, RecordedEnvRead[]> = {
      typescript: [],
      python: [],
      ruby: [],
      go: [],
      rust: [],
    };
    for (const language of LANGUAGE_NAMES) {
      const dir = caseDir("env", spec.name, language);
      const list: RecordedEnvRead[] = [];
      for (const invocation of spec.invocations) {
        if (invocation.only !== undefined && invocation.only !== language) {
          continue;
        }

        const observed = await INVOKE_ENV[language](dir, invocation);
        if ((observed.length === 0) !== (invocation.readsNothing === true)) {
          throw new Error(
            `env/${spec.name} (${language}) caller ${invocation.caller} read [${observed.join(", ")}].`,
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
    for (const language of LANGUAGE_NAMES) {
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

function jsonBodyWords(value: unknown): Record<string, string[]> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (
      typeof v === "string" ||
      typeof v === "number" ||
      typeof v === "boolean" ||
      v === null
    ) {
      out[k] = [JSON.stringify(v)];
    } else if (Array.isArray(v)) {
      out[k] = ["list"];
    } else {
      out[k] = ["record"];
    }
  }
  return out;
}

function mergeBodyWords(
  acc: Record<string, string[]>,
  next: Record<string, string[]> | undefined,
): void {
  if (next === undefined) {
    return;
  }
  for (const [k, vals] of Object.entries(next)) {
    acc[k] = sortedSet([...(acc[k] ?? []), ...vals]);
  }
}

function ensureResponseTsInstall(): string {
  const dir = path.join(os.tmpdir(), "suss-helper-response-ts");
  const expressPkg = path.join(dir, "node_modules", "express", "package.json");
  const bullmqPkg = path.join(dir, "node_modules", "bullmq", "package.json");
  if (!fs.existsSync(expressPkg) || !fs.existsSync(bullmqPkg)) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "suss-helper-response-ts", private: true }),
    );
    const install = spawnSync(
      "npm",
      ["install", "--no-audit", "--no-fund", "express@^5.0.0", "bullmq@^5.0.0"],
      { cwd: dir, encoding: "utf8", timeout: 180_000 },
    );
    if (install.status !== 0) {
      throw new Error(
        `Failed to install express+bullmq for recording:\n${install.stderr}${install.stdout}`,
      );
    }
  }
  return dir;
}

async function ensureResponsePyInstall(): Promise<string> {
  const venv = path.join(os.tmpdir(), "suss-helper-response-py");
  const py = path.join(venv, "bin", "python");
  const check = fs.existsSync(py)
    ? spawnSync(py, ["-c", "import fastapi, httpx, celery"], {
        encoding: "utf8",
      })
    : { status: 1 };
  if (check.status !== 0) {
    await runChecked("python3", ["-m", "venv", venv], os.tmpdir());
    await runChecked(
      py,
      [
        "-m",
        "pip",
        "install",
        "--quiet",
        "--disable-pip-version-check",
        "fastapi",
        "httpx",
        "celery",
      ],
      os.tmpdir(),
    );
  }
  return py;
}

function ensureResponseRbInstall(): string {
  const dir = path.join(os.tmpdir(), "suss-helper-response-rb");
  const lock = path.join(dir, "Gemfile.lock");
  if (!fs.existsSync(lock)) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "Gemfile"),
      [
        'source "https://rubygems.org"',
        'gem "actionpack"',
        'gem "activejob"',
        'gem "rack"',
        "",
      ].join("\n"),
    );
    const cfg = spawnSync(
      "bundle",
      ["config", "set", "--local", "path", "vendor/bundle"],
      { cwd: dir, encoding: "utf8" },
    );
    if (cfg.status !== 0) {
      throw new Error(`bundle config failed:\n${cfg.stderr}${cfg.stdout}`);
    }
    const inst = spawnSync("bundle", ["install", "--quiet"], {
      cwd: dir,
      encoding: "utf8",
      timeout: 180_000,
    });
    if (inst.status !== 0) {
      throw new Error(`bundle install failed:\n${inst.stderr}${inst.stdout}`);
    }
  }
  return dir;
}

async function freeLocalPort(): Promise<number> {
  const srv = net.createServer();
  await new Promise<void>((resolve, reject) => {
    srv.once("error", reject);
    srv.listen(0, RECORD_HOST, resolve);
  });
  const addr = srv.address();
  await new Promise((resolve) => srv.close(resolve));
  if (addr === null || typeof addr === "string") {
    throw new Error("Could not allocate local port");
  }
  return addr.port;
}

async function startTempRedis(): Promise<{
  port: number;
  stop: () => Promise<void>;
}> {
  const candidates = [
    "redis-server",
    "/opt/homebrew/bin/redis-server",
    "/usr/local/bin/redis-server",
  ];
  const bin = candidates.find(
    (c) => spawnSync(c, ["--version"], { encoding: "utf8" }).status === 0,
  );
  if (bin === undefined) {
    throw new Error("redis-server not found for BullMQ recording.");
  }
  const port = await freeLocalPort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-helper-redis-"));
  const child = spawn(
    bin,
    [
      "--port",
      String(port),
      "--bind",
      RECORD_HOST,
      "--save",
      "",
      "--appendonly",
      "no",
      "--dir",
      dir,
    ],
    { stdio: "ignore" },
  );
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const ok = await new Promise<boolean>((resolve) => {
      const s = net.connect(port, RECORD_HOST);
      s.once("connect", () => {
        s.destroy();
        resolve(true);
      });
      s.once("error", () => {
        s.destroy();
        resolve(false);
      });
    });
    if (ok) {
      break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return {
    port,
    stop: async () => {
      child.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 150));
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

interface RawRouteProbeResult {
  method: string;
  path: string;
  status: number;
  body: unknown;
}

interface RawJobProbeResult {
  job: string;
  error: string | null;
  value?: unknown;
}

function aggregateRoutes(
  spec: ResponseHelperCaseSpec,
  probes: readonly RawRouteProbeResult[],
): RecordedRouteOutcome[] {
  const unknownSet = new Set(spec.unknownStatusRoutes ?? []);
  const byKey = new Map<
    string,
    {
      method: string;
      path: string;
      statuses: number[];
      body: Record<string, string[]>;
    }
  >();
  for (const probe of probes) {
    const key = `${probe.method} ${probe.path}`;
    let entry = byKey.get(key);
    if (entry === undefined) {
      entry = {
        method: probe.method,
        path: probe.path,
        statuses: [],
        body: {},
      };
      byKey.set(key, entry);
    }
    entry.statuses.push(probe.status);
    if (spec.recordBody) {
      mergeBodyWords(entry.body, jsonBodyWords(probe.body));
    }
  }
  return [...byKey.values()]
    .sort((a, b) =>
      `${a.method} ${a.path}`.localeCompare(`${b.method} ${b.path}`),
    )
    .map((entry) => {
      const key = `${entry.method} ${entry.path}`;
      const sortedBody = Object.fromEntries(
        Object.entries(entry.body).sort(([a], [b]) => a.localeCompare(b)),
      );
      return {
        method: entry.method,
        path: entry.path,
        statuses: sortedSet(entry.statuses),
        ...(unknownSet.has(key) ? { unknownStatus: true as const } : {}),
        ...(spec.recordBody ? { body: sortedBody } : {}),
      };
    });
}

function aggregateJobs(
  spec: ResponseHelperCaseSpec,
  language: HelperLanguage,
  probes: readonly RawJobProbeResult[],
): RecordedJobOutcome[] {
  const byJob = new Map<
    string,
    { ends: string[]; returnBody: Record<string, string[]> }
  >();
  for (const probe of probes) {
    let entry = byJob.get(probe.job);
    if (entry === undefined) {
      entry = { ends: [], returnBody: {} };
      byJob.set(probe.job, entry);
    }
    entry.ends.push(probe.error === null ? "returns" : `raises ${probe.error}`);
    if (spec.recordBody && language !== "ruby" && probe.error === null) {
      mergeBodyWords(entry.returnBody, jsonBodyWords(probe.value));
    }
  }
  return [...byJob.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([job, entry]) => {
      const sortedReturn = Object.fromEntries(
        Object.entries(entry.returnBody).sort(([a], [b]) => a.localeCompare(b)),
      );
      return {
        job,
        ends: sortedSet(entry.ends),
        ...(spec.recordBody && language !== "ruby"
          ? { returnBody: sortedReturn }
          : {}),
      };
    });
}

async function recordResponseTypeScript(
  spec: ResponseHelperCaseSpec,
  tsDir: string,
  redisPort: number,
): Promise<RecordedResponseCase> {
  const dir = responseCaseDir(spec.name, "typescript");
  const runDir = fs.mkdtempSync(path.join(tsDir, "run-"));
  try {
    fs.cpSync(dir, runDir, {
      recursive: true,
      filter: (entry) => path.basename(entry) !== "package.json",
    });
    const mainFile = path.join(runDir, "main.ts");
    const runner = path.join(runDir, "invoke_response.mts");
    if (spec.subject === "route") {
      const probesJson = JSON.stringify(spec.routeProbes ?? []);
      fs.writeFileSync(
        runner,
        [
          `import { app } from ${JSON.stringify(mainFile)};`,
          `const probes = ${probesJson} as Array<{ method: string; path: string; query?: string }>;`,
          `const server = app.listen(0, "127.0.0.1");`,
          `await new Promise<void>((resolve) => server.once("listening", resolve));`,
          "const addr = server.address() as { port: number };",
          "const results = [];",
          "for (const p of probes) {",
          `  const qs = p.query ? "?" + p.query : "";`,
          '  const res = await fetch("http://127.0.0.1:" + addr.port + p.path + qs, { method: p.method });',
          "  const text = await res.text();",
          "  let body: unknown = null;",
          "  try { body = JSON.parse(text); } catch { body = null; }",
          "  results.push({ method: p.method, path: p.path, status: res.status, body });",
          "}",
          "await new Promise<void>((resolve) => server.close(() => resolve()));",
          "console.log(JSON.stringify(results));",
          "process.exit(0);",
        ].join("\n"),
      );
      const out = await runChecked(TSX_BIN, [runner], runDir);
      const raw = JSON.parse(
        out.trim().split("\n").at(-1) ?? "[]",
      ) as RawRouteProbeResult[];
      return { routes: aggregateRoutes(spec, raw) };
    }
    const probesJson = JSON.stringify(spec.jobProbes ?? []);
    fs.writeFileSync(
      runner,
      [
        `import { Queue } from "bullmq";`,
        `import type { Job, Worker } from "bullmq";`,
        `import { ordersWorker, usersWorker } from ${JSON.stringify(mainFile)};`,
        `const connection = { host: "127.0.0.1", port: Number(process.env.REDIS_PORT) };`,
        "const queues: Record<string, { queue: Queue; worker: Worker }> = {",
        `  processOrders: { queue: new Queue("process-orders", { connection }), worker: ordersWorker },`,
        `  processUsers: { queue: new Queue("process-users", { connection }), worker: usersWorker },`,
        "};",
        "await Promise.all([ordersWorker.waitUntilReady(), usersWorker.waitUntilReady()]);",
        `const probes = ${probesJson} as Array<{ job: string; args: unknown[] }>;`,
        "const results = [];",
        "for (const p of probes) {",
        "  const entry = queues[p.job];",
        "  const done = new Promise<{ error: string | null; value?: unknown }>((resolve) => {",
        "    const onFail = (_job: Job | undefined, err: Error) => {",
        `      entry.worker.off("failed", onFail);`,
        `      entry.worker.off("completed", onDone);`,
        "      resolve({ error: err.name || err.constructor.name });",
        "    };",
        "    const onDone = (_job: Job, value: unknown) => {",
        `      entry.worker.off("failed", onFail);`,
        `      entry.worker.off("completed", onDone);`,
        "      resolve({ error: null, value });",
        "    };",
        `    entry.worker.on("failed", onFail);`,
        `    entry.worker.on("completed", onDone);`,
        "  });",
        `  await entry.queue.add("run", p.args.length > 0 ? { fail: Boolean(p.args[0]) } : {});`,
        "  const outcome = await done;",
        "  results.push({ job: p.job, ...outcome });",
        "}",
        "await Promise.all([ordersWorker.close(), usersWorker.close(), queues.processOrders.queue.close(), queues.processUsers.queue.close()]);",
        "console.log(JSON.stringify(results));",
        "process.exit(0);",
      ].join("\n"),
    );
    const out = await runChecked(TSX_BIN, [runner], runDir, {
      REDIS_PORT: String(redisPort),
    });
    const raw = JSON.parse(
      out.trim().split("\n").at(-1) ?? "[]",
    ) as RawJobProbeResult[];
    return { jobs: aggregateJobs(spec, "typescript", raw) };
  } finally {
    fs.rmSync(runDir, { recursive: true, force: true });
  }
}

async function recordResponsePython(
  spec: ResponseHelperCaseSpec,
  pythonBin: string,
): Promise<RecordedResponseCase> {
  const dir = responseCaseDir(spec.name, "python");
  if (spec.subject === "route") {
    const probesJson = JSON.stringify(spec.routeProbes ?? []);
    const driver = [
      "import json, sys",
      `sys.path.insert(0, ${JSON.stringify(dir)})`,
      "from fastapi.testclient import TestClient",
      "import main",
      "client = TestClient(main.app, raise_server_exceptions=False)",
      `probes = json.loads(${JSON.stringify(probesJson)})`,
      "results = []",
      "for p in probes:",
      '    qs = ("?" + p["query"]) if p.get("query") else ""',
      '    res = client.request(p["method"], p["path"] + qs)',
      "    try:",
      "        body = res.json()",
      "    except Exception:",
      "        body = None",
      '    results.append({"method": p["method"], "path": p["path"], "status": res.status_code, "body": body})',
      "print(json.dumps(results))",
    ].join("\n");
    const out = await runChecked(pythonBin, ["-B", "-c", driver], dir, {
      PYTHONDONTWRITEBYTECODE: "1",
    });
    const raw = JSON.parse(
      out.trim().split("\n").at(-1) ?? "[]",
    ) as RawRouteProbeResult[];
    return { routes: aggregateRoutes(spec, raw) };
  }
  const probesJson = JSON.stringify(spec.jobProbes ?? []);
  const driver = [
    "import json, sys",
    `sys.path.insert(0, ${JSON.stringify(dir)})`,
    "import main",
    "main.celery_app.conf.task_always_eager = True",
    "main.celery_app.conf.task_eager_propagates = True",
    'tasks = {"processOrders": main.process_orders, "processUsers": main.process_users}',
    `probes = json.loads(${JSON.stringify(probesJson)})`,
    "results = []",
    "for p in probes:",
    '    task = tasks[p["job"]]',
    "    try:",
    '        res = task.apply(args=p["args"])',
    '        results.append({"job": p["job"], "error": None, "value": res.result})',
    "    except Exception as exc:",
    '        results.append({"job": p["job"], "error": type(exc).__name__})',
    "print(json.dumps(results))",
  ].join("\n");
  const out = await runChecked(pythonBin, ["-B", "-c", driver], dir, {
    PYTHONDONTWRITEBYTECODE: "1",
  });
  const raw = JSON.parse(
    out.trim().split("\n").at(-1) ?? "[]",
  ) as RawJobProbeResult[];
  return { jobs: aggregateJobs(spec, "python", raw) };
}

async function recordResponseRuby(
  spec: ResponseHelperCaseSpec,
  rbDir: string,
): Promise<RecordedResponseCase> {
  const dir = responseCaseDir(spec.name, "ruby");
  const bundleGemfile = path.join(rbDir, "Gemfile");
  if (spec.subject === "route") {
    const probesJson = JSON.stringify(spec.routeProbes ?? []);
    const driver = [
      'require "json"',
      'require "rack"',
      'require "action_controller"',
      'require "action_dispatch"',
      "route_set = ActionDispatch::Routing::RouteSet.new",
      "app_holder = Struct.new(:routes).new(route_set)",
      "module Rails; end",
      "Rails.define_singleton_method(:application) { app_holder }",
      `case_dir = ${JSON.stringify(dir)}`,
      'Dir[File.join(case_dir, "app/controllers/concerns/*.rb")].sort.each { |f| require f }',
      'require File.join(case_dir, "app/controllers/application_controller.rb")',
      'Dir[File.join(case_dir, "app/controllers/*_controller.rb")].sort.each { |f| require f unless f.end_with?("application_controller.rb") }',
      'require File.join(case_dir, "config/routes.rb")',
      "mock = Rack::MockRequest.new(route_set)",
      `probes = JSON.parse(${JSON.stringify(probesJson)})`,
      "results = probes.map do |p|",
      '  qs = p["query"] ? "?#{p["query"]}" : ""',
      '  res = mock.request(p["method"], "#{p["path"]}#{qs}")',
      "  body = begin; JSON.parse(res.body); rescue; nil; end",
      '  { method: p["method"], path: p["path"], status: res.status.to_i, body: body }',
      "end",
      "puts JSON.generate(results)",
    ].join("\n");
    const out = await runChecked(
      "bundle",
      ["exec", "ruby", "-e", driver],
      rbDir,
      { BUNDLE_GEMFILE: bundleGemfile },
    );
    const raw = JSON.parse(
      out.trim().split("\n").at(-1) ?? "[]",
    ) as RawRouteProbeResult[];
    return { routes: aggregateRoutes(spec, raw) };
  }
  const probesJson = JSON.stringify(spec.jobProbes ?? []);
  const driver = [
    'require "json"',
    'require "active_job"',
    "ActiveJob::Base.logger = nil",
    "ActiveJob::Base.queue_adapter = :test",
    `case_dir = ${JSON.stringify(dir)}`,
    'lib_dir = File.join(case_dir, "lib")',
    "$LOAD_PATH.unshift(lib_dir) if Dir.exist?(lib_dir)",
    'Dir[File.join(case_dir, "app/jobs/*.rb")].sort.each { |f| require f }',
    'jobs = { "processOrders" => ProcessOrdersJob, "processUsers" => ProcessUsersJob }',
    `probes = JSON.parse(${JSON.stringify(probesJson)})`,
    "results = probes.map do |p|",
    '  job_class = jobs.fetch(p["job"])',
    "  begin",
    '    job_class.perform_now(*p["args"])',
    '    { job: p["job"], error: nil }',
    "  rescue StandardError => e",
    '    { job: p["job"], error: e.class.name }',
    "  end",
    "end",
    "puts JSON.generate(results)",
  ].join("\n");
  const out = await runChecked(
    "bundle",
    ["exec", "ruby", "-e", driver],
    rbDir,
    { BUNDLE_GEMFILE: bundleGemfile },
  );
  const raw = JSON.parse(
    out.trim().split("\n").at(-1) ?? "[]",
  ) as RawJobProbeResult[];
  return { jobs: aggregateJobs(spec, "ruby", raw) };
}

async function recordResponse(): Promise<void> {
  const tsDir = ensureResponseTsInstall();
  const pyBin = await ensureResponsePyInstall();
  const rbDir = ensureResponseRbInstall();
  const redis = await startTempRedis();
  try {
    const recorded: Record<
      string,
      Record<HelperLanguage, RecordedResponseCase>
    > = {};
    for (const spec of RESPONSE_HELPER_CASES) {
      const ts = await recordResponseTypeScript(spec, tsDir, redis.port);
      const py = await recordResponsePython(spec, pyBin);
      const rb = await recordResponseRuby(spec, rbDir);
      const perLanguage: Record<HelperLanguage, RecordedResponseCase> = {
        typescript: ts,
        python: py,
        ruby: rb,
      };
      if (spec.subject === "route") {
        const tsKey = JSON.stringify(ts.routes);
        for (const lang of ["python", "ruby"] as const) {
          const otherKey = JSON.stringify(perLanguage[lang].routes);
          if (otherKey !== tsKey) {
            throw new Error(
              `response/${spec.name}: ${lang} recorded ${otherKey}, expected ${tsKey}`,
            );
          }
        }
      } else {
        const tsKey = JSON.stringify(ts.jobs);
        const pyKey = JSON.stringify(py.jobs);
        if (pyKey !== tsKey) {
          throw new Error(
            `response/${spec.name}: python recorded ${pyKey}, expected ${tsKey}`,
          );
        }
        const rbExpected = (ts.jobs ?? []).map(({ job, ends }) => ({
          job,
          ends,
        }));
        const rbKey = JSON.stringify(rb.jobs);
        if (rbKey !== JSON.stringify(rbExpected)) {
          throw new Error(
            `response/${spec.name}: ruby recorded ${rbKey}, expected ${JSON.stringify(rbExpected)}`,
          );
        }
      }
      recorded[spec.name] = perLanguage;
      const summary =
        spec.subject === "route"
          ? (ts.routes ?? [])
              .map(
                (r) =>
                  `${r.method} ${r.path}:[${r.statuses.join(",")}]${r.body ? JSON.stringify(r.body) : ""}`,
              )
              .join(", ")
          : (ts.jobs ?? [])
              .map(
                (j) =>
                  `${j.job}:[${j.ends.join(",")}]${j.returnBody ? JSON.stringify(j.returnBody) : ""}`,
              )
              .join(", ");
      process.stderr.write(
        `  recorded response/${spec.name.padEnd(22)} ${summary}\n`,
      );
    }

    const outFile = path.join(responseDir(), "recorded.json");
    fs.writeFileSync(outFile, `${JSON.stringify(recorded, null, 2)}\n`);
    process.stderr.write(`Wrote ${outFile}\n`);
  } finally {
    await redis.stop();
  }
}

type RecordableKind = HelperKind | "response";
const ALL_RECORDABLE_KINDS: readonly RecordableKind[] = [
  ...HELPER_KINDS,
  "response",
];

const kindFlagIdx = process.argv.indexOf("--kind");
const requested =
  kindFlagIdx === -1
    ? [...ALL_RECORDABLE_KINDS]
    : [process.argv[kindFlagIdx + 1] as RecordableKind];

for (const kind of requested) {
  if (!ALL_RECORDABLE_KINDS.includes(kind)) {
    throw new Error(
      `Unknown --kind "${String(kind)}". Expected one of: ${ALL_RECORDABLE_KINDS.join(", ")}`,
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
  } else if (kind === "response") {
    await recordResponse();
  }
}
