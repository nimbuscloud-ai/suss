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
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import {
  caseDir,
  ENV_HELPER_CASES,
  HELPER_KINDS,
  HELPER_LANGUAGES,
  HTTP_HELPER_CASES,
  kindDir,
  RECORD_HOST,
  RECORD_PORT,
  toSnakeCase,
} from "./helpers.js";

import type {
  CallerInvocation,
  HelperKind,
  HelperLanguage,
  RecordedEnvRead,
  RecordedHttpRequest,
} from "./helpers.js";

interface ObservedHttp {
  readonly method: string;
  readonly path: string;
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
  }
}
