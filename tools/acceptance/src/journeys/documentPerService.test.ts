// Three services that all have GET /health, each with its own openapi.yaml.
// Two are TypeScript and one is Python, which has no package name for suss
// to tell it apart by.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { runSuss, workspace } from "../harness.js";

function write(root: string, file: string, text: string): void {
  const full = path.join(root, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
}

function specWith(field: string): string {
  return JSON.stringify({
    openapi: "3.0.0",
    info: { title: field, version: "1" },
    paths: {
      "/health": {
        get: {
          responses: {
            200: {
              description: "ok",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    additionalProperties: false,
                    required: [field],
                    properties: { [field]: { type: "string" } },
                  },
                },
              },
            },
          },
        },
      },
    },
  });
}

const TSCONFIG = JSON.stringify({
  compilerOptions: {
    strict: true,
    module: "esnext",
    moduleResolution: "bundler",
    lib: ["es2022", "dom"],
  },
  include: ["src"],
});

function clientReading(field: string): string {
  return [
    "export const load = async () => {",
    '  const res = await fetch("/health");',
    '  if (!res.ok) { throw new Error("down"); }',
    `  return (await res.json()).${field};`,
    "};",
    "",
  ].join("\n");
}

/** An Express service whose handler sends `field`, with a client of its own and a document. */
function writeExpressService(root: string, name: string, field: string): void {
  const folder = `services/${name}`;
  write(
    root,
    `${folder}/package.json`,
    JSON.stringify({ name, dependencies: { express: "4" } }),
  );
  write(root, `${folder}/tsconfig.json`, TSCONFIG);
  write(
    root,
    `${folder}/src/app.ts`,
    [
      'import express from "express";',
      "const app = express();",
      `app.get("/health", (req, res) => { res.status(200).json({ ${field}: "up" }); });`,
      "export default app;",
      "",
    ].join("\n"),
  );
  write(root, `${folder}/src/client.ts`, clientReading(field));
  write(root, `${folder}/openapi.json`, specWith(field));
}

function writeProject(root: string): void {
  write(
    root,
    "package.json",
    '{"name":"root","private":true,"workspaces":["services/*"]}',
  );
  writeExpressService(root, "billing", "name");
  writeExpressService(root, "ledger", "uptime");
  write(root, "services/reports/requirements.txt", "fastapi\n");
  write(
    root,
    "services/reports/main.py",
    [
      "from fastapi import FastAPI",
      "",
      "app = FastAPI()",
      "",
      "",
      '@app.get("/health")',
      "def health():",
      '    return {"rows": "12"}',
      "",
    ].join("\n"),
  );
  write(root, "services/reports/openapi.json", specWith("total"));
  write(root, "services/web/package.json", '{"name":"web"}');
  write(root, "services/web/tsconfig.json", TSCONFIG);
  write(root, "services/web/src/client.ts", clientReading("name"));
}

interface Side {
  summary: string;
}

interface Report {
  findings: Array<{
    kind: string;
    provider: Side;
    consumer: Side;
    description: string;
  }>;
  pairs: Array<{ provider: string; consumer: string }>;
}

describe("services that each describe the same path", () => {
  const project = path.join(workspace("document-per-service"), "shop");
  const summaries = workspace("document-per-service-summaries");

  beforeAll(() => {
    writeProject(project);
    execFileSync("git", ["init", "--quiet"], { cwd: project });
    for (const name of ["billing", "ledger", "web"]) {
      const read = runSuss(
        [
          "extract",
          ...["--dir", `services/${name}`, "-f", "express", "-f", "fetch"],
          ...["-o", path.join(summaries, `${name}.json`)],
        ],
        { cwd: project },
      );
      expect(read.status, read.stderr).toBe(0);
    }
    const python = runSuss(
      [
        "extract",
        ...["--dir", "services/reports", "-f", "fastapi"],
        ...["-o", path.join(summaries, "reports.json")],
      ],
      { cwd: project },
    );
    expect(python.status, python.stderr).toBe(0);
    for (const name of ["billing", "ledger", "reports"]) {
      const read = runSuss(
        [
          "contract",
          ...["--from", "openapi", `services/${name}/openapi.json`],
          ...["-o", path.join(summaries, `${name}-spec.json`)],
        ],
        { cwd: project },
      );
      expect(read.status, read.stderr).toBe(0);
    }
  });

  it.each([
    ["check --dir", ["check", "--dir", summaries, "--json"]],
    ["a bare check", ["check", "--json"]],
  ])("compares each with its own document in %s", (_, command) => {
    const run = runSuss(command, { cwd: project });
    const { findings, pairs } = JSON.parse(run.stdout) as Report;

    const withDocument = pairs
      .map(({ provider, consumer }) => `${provider} <-> ${consumer}`)
      .filter((pair) => pair.includes("openapi:"))
      .sort();
    expect(withDocument).toEqual([
      "billing::src/app.ts::get#GET /health <-> openapi:services/billing/openapi.json::GET /health",
      "ledger::src/app.ts::get#GET /health <-> openapi:services/ledger/openapi.json::GET /health",
      "main.py::health <-> openapi:services/reports/openapi.json::GET /health",
      "openapi:services/billing/openapi.json::GET /health <-> billing::src/client.ts::load",
      "openapi:services/ledger/openapi.json::GET /health <-> ledger::src/client.ts::load",
    ]);

    expect(findings.map(({ kind }) => kind).sort()).toEqual([
      "ambiguousProvider",
      "providerContractViolation",
    ]);
    const violation = findings.find(
      ({ kind }) => kind === "providerContractViolation",
    );
    expect(violation?.provider.summary).toBe("main.py::health");
    expect(violation?.consumer.summary).toBe(
      "openapi:services/reports/openapi.json::GET /health",
    );
    const ambiguous = findings.find(({ kind }) => kind === "ambiguousProvider");
    expect(ambiguous?.consumer.summary).toBe("src/client.ts::load");
    expect(run.status).toBe(1);
  });
});
