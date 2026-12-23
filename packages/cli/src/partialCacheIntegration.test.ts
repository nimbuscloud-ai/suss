/**
 * A partial run after an edit, through the built binary, writes what a
 * run without the cache writes over the same tree, and reuses what the
 * edit could not have changed. The binary loads the adapter from its
 * bundle, so the on-disk cache is on here the way it is for a user.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { parseSummaries } from "@suss/behavioral-ir";

const BIN = path.resolve(__dirname, "../dist/bin.js");

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-partial-cache-"));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function write(relPath: string, lines: string[]): void {
  const full = path.join(tmpDir, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, `${lines.join("\n")}\n`);
}

/**
 * Exported functions and no discovery pack, so every function is a root
 * the node pack contributes rather than a unit a pack discovered.
 */
function configProject(): void {
  write("package.json", [JSON.stringify({ name: "orders-config" })]);
  write("tsconfig.json", [
    JSON.stringify({
      compilerOptions: { strict: true, module: "esnext" },
      include: ["src"],
    }),
  ]);
  write("src/config.ts", [
    "export function readPort(): number {",
    '  return Number(process.env.PORT ?? "3000");',
    "}",
  ]);
  write("src/orders.ts", [
    'import { readPort } from "./config";',
    "",
    "export function ordersUrl(): string {",
    '  return "http://localhost:" + String(readPort()) + "/orders";',
    "}",
  ]);
  write("src/totals.ts", [
    "export function formatTotal(cents: number): string {",
    "  return (cents / 100).toFixed(2);",
    "}",
  ]);
}

interface Run {
  written: string;
  summaries: Array<{ identity: { id?: string } }>;
  cacheLine: string;
}

function extract(label: string, extra: string[] = [], framework = "node"): Run {
  const out = path.join(tmpDir, "out", `${label}.json`);
  const result = spawnSync(
    process.execPath,
    [
      BIN,
      "extract",
      "-p",
      path.join(tmpDir, "tsconfig.json"),
      "-f",
      framework,
      "--timing",
      ...extra,
      "-o",
      out,
    ],
    { encoding: "utf8", timeout: 120_000 },
  );
  expect(result.status, result.stderr).toBe(0);
  const written = fs.readFileSync(out, "utf8");
  return {
    written,
    summaries: JSON.parse(written),
    cacheLine:
      result.stderr.split("\n").find((line) => line.includes("cache:")) ?? "",
  };
}

describe("a partial run of the extraction cache", () => {
  it("reuses what a recognizer-only pack's exports reach after an edit elsewhere", () => {
    configProject();
    extract("cold");

    write("src/totals.ts", [
      "export function formatTotal(cents: number): string {",
      "  if (cents < 0) {",
      '    throw new Error("negative total");',
      "  }",
      "  return (cents / 100).toFixed(2);",
      "}",
    ]);
    const partial = extract("partial");
    const fresh = extract("fresh", ["--no-cache"]);

    // readPort and ordersUrl belong to files the edit left alone.
    expect(partial.cacheLine).toContain("2 summaries reused");
    expect(partial.written).toBe(fresh.written);
  });

  it("writes the summaries in a cold run's order after an edit to the first file", () => {
    configProject();
    extract("cold");

    // The reused summaries come from files after config.ts, so a merge
    // that put them first would write them before readPort.
    write("src/config.ts", [
      "export function readPort(): number {",
      "  if (process.env.PORT === undefined) {",
      "    return 3000;",
      "  }",
      "  return Number(process.env.PORT);",
      "}",
    ]);
    const partial = extract("partial");
    const fresh = extract("fresh", ["--no-cache"]);

    expect(partial.cacheLine).toContain("cache: partial");
    expect(partial.written).toBe(fresh.written);
  });

  it("follows an unchanged caller into what its edited callee now calls", () => {
    configProject();
    write("src/store.ts", [
      "export function loadOrders(): string[] {",
      "  return [];",
      "}",
    ]);
    write("src/report.ts", [
      'import { loadOrders } from "./store";',
      "",
      "export function orderReport(): number {",
      "  return loadOrders().length;",
      "}",
    ]);
    extract("cold");

    write("src/store.ts", [
      "function audit(): void {",
      '  console.log(process.env.AUDIT_LOG ?? "off");',
      "}",
      "",
      "export function loadOrders(): string[] {",
      "  audit();",
      "  return [];",
      "}",
    ]);
    const partial = extract("partial");
    const fresh = extract("fresh", ["--no-cache"]);

    expect(names(partial)).toContain("audit");
    expect(partial.written).toBe(fresh.written);
  });

  it("drops a deleted file's records from the cache", () => {
    configProject();
    write("src/audit.ts", [
      "export function audit(): string {",
      '  return process.env.AUDIT_LOG ?? "off";',
      "}",
    ]);
    write("src/report.ts", [
      'import { audit } from "./audit";',
      "",
      "export function orderReport(): string {",
      "  return audit();",
      "}",
    ]);
    extract("cold");
    expect(recordedFiles()).toContain(path.join(tmpDir, "src", "audit.ts"));

    fs.rmSync(path.join(tmpDir, "src", "audit.ts"));
    write("src/report.ts", [
      "export function orderReport(): string {",
      '  return "none";',
      "}",
    ]);
    const partial = extract("partial");
    const fresh = extract("fresh", ["--no-cache"]);

    expect(recordedFiles()).not.toContain(path.join(tmpDir, "src", "audit.ts"));
    expect(partial.written).toBe(fresh.written);
  });

  it("reads an unchanged file's call again once another file writes the library's default base, and once it stops", () => {
    configProject();
    const unwritten = [
      'import axios from "axios";',
      "",
      "export function configure(): void {}",
    ];
    write("src/setup.ts", unwritten);
    write("src/teams.ts", [
      'import axios from "axios";',
      "",
      "export function teams() {",
      '  return axios.get("/teams");',
      "}",
    ]);
    const axios = ["-f", "axios"];
    extract("cold", axios);

    write("src/setup.ts", [
      'import axios from "axios";',
      "",
      "export function configure(): void {",
      "  axios.defaults.baseURL = process.env.TEAMS_API_URL;",
      "}",
    ]);
    const written = extract("written", axios);
    const writtenFresh = extract("written-fresh", [...axios, "--no-cache"]);

    expect(written.written).toContain('"urlPartUnread":true');
    expect(written.written).toBe(writtenFresh.written);

    write("src/setup.ts", unwritten);
    const removed = extract("removed", axios);
    const removedFresh = extract("removed-fresh", [...axios, "--no-cache"]);

    expect(removed.written).not.toContain('"urlPartUnread"');
    expect(removed.written).toBe(removedFresh.written);
  });

  const ROUTE = [
    "const app = express();",
    "",
    'app.get("/phase", (_req, res) => {',
    "  res.json({ current: phase });",
    "});",
  ];

  /** The file that declares `phase`, where `finish` writes it again or does nothing. */
  function declaresPhase(writes: boolean): string[] {
    return [
      'export let phase = "pending";',
      "",
      "export function finish(): void {",
      ...(writes ? ['  phase = "done";'] : []),
      "}",
    ];
  }

  it.each([
    {
      place: "the file the route is in",
      edited: "src/server.ts",
      source: (writes: boolean) => [
        'import express from "express";',
        "",
        ...declaresPhase(writes),
        "",
        ...ROUTE,
      ],
      unedited: [],
    },
    {
      place: "a file the route imports it from",
      edited: "src/phase.ts",
      source: declaresPhase,
      unedited: [
        'import express from "express";',
        "",
        'import { phase } from "./phase";',
        "",
        ...ROUTE,
      ],
    },
  ])(
    "reads a route's body again once another function writes the name in $place, and once it stops",
    ({ edited, source, unedited }) => {
      configProject();
      if (unedited.length > 0) {
        write("src/server.ts", unedited);
      }
      write(edited, source(false));
      const express = ["-f", "express"];
      const bodyOfPhase = (run: Run) =>
        /"current":(\{[^{}]*\})/.exec(run.written)?.[1];
      const cold = extract("cold", express);
      expect(bodyOfPhase(cold)).toContain('"pending"');

      write(edited, source(true));
      const written = extract("written", express);
      const writtenFresh = extract("written-fresh", [...express, "--no-cache"]);

      expect(bodyOfPhase(written)).not.toContain('"pending"');
      expect(written.written).toBe(writtenFresh.written);

      write(edited, source(false));
      const removed = extract("removed", express);
      const removedFresh = extract("removed-fresh", [...express, "--no-cache"]);

      expect(bodyOfPhase(removed)).toContain('"pending"');
      expect(removed.written).toBe(removedFresh.written);
    },
  );
});

/** A NestJS route whose `catch` throws again what an `AppError` test matches, with `AppError` behind a re-export. */
function caughtProject(appError: string, fallback = "none"): void {
  write("package.json", [JSON.stringify({ name: "items-api" })]);
  write("tsconfig.json", [
    JSON.stringify({
      compilerOptions: {
        experimentalDecorators: true,
        module: "esnext",
        moduleResolution: "bundler",
      },
      include: ["src"],
    }),
  ]);
  write("node_modules/@nestjs/common/index.d.ts", [
    "export declare const applyDecorators: (...args: unknown[]) => ClassDecorator;",
    "export declare const Controller: (...args: unknown[]) => ClassDecorator;",
    "export declare const Get: (...args: unknown[]) => MethodDecorator;",
    "export declare class HttpException extends Error {}",
    "export declare class NotFoundException extends HttpException {}",
  ]);
  write("src/errors/appError.ts", [appError]);
  write("src/errors/index.ts", ['export { AppError } from "./appError";']);
  write("src/items.controller.ts", [
    'import { Controller, Get, NotFoundException } from "@nestjs/common";',
    'import { AppError } from "./errors";',
    "",
    '@Controller("items")',
    "export class ItemsController {",
    "  @Get()",
    "  view(id: string) {",
    "    try {",
    '      if (id === "gone") {',
    "        throw new NotFoundException();",
    "      }",
    "      return id;",
    "    } catch (error) {",
    "      if (error instanceof AppError) {",
    "        throw error;",
    "      }",
    `      return "${fallback}";`,
    "    }",
    "  }",
    "}",
  ]);
  write("src/totals.ts", [
    "export function formatTotal(cents: number): string {",
    "  return (cents / 100).toFixed(2);",
    "}",
  ]);
}

function statusesOf(run: Run): unknown[] {
  return parseSummaries(JSON.parse(run.written))
    .filter((summary) => summary.kind === "handler")
    .flatMap((summary) => summary.transitions)
    .flatMap(({ output }) =>
      output.type === "response" && output.statusCode?.type === "literal"
        ? [output.statusCode.value]
        : [],
    );
}

describe("a cached run over a NestJS route whose catch tests a class", () => {
  const REEXPORTED =
    'export { HttpException as AppError } from "@nestjs/common";';
  const OWN = "export class AppError extends Error {}";

  it("writes the cold run's output on a warm run", () => {
    caughtProject(REEXPORTED);
    const cold = extract("cold", [], "nestjs-rest");
    const warm = extract("warm", [], "nestjs-rest");

    expect(warm.cacheLine).toContain("cache: hit");
    expect(statusesOf(cold)).toContain(404);
    expect(warm.written).toBe(cold.written);
  });

  it("writes what a run without the cache writes after the route's own file changes", () => {
    caughtProject(REEXPORTED);
    extract("cold", [], "nestjs-rest");
    caughtProject(REEXPORTED, "nothing");
    const partial = extract("partial", [], "nestjs-rest");
    const fresh = extract("fresh", ["--no-cache"], "nestjs-rest");

    expect(partial.cacheLine).toContain("cache: partial");
    expect(partial.written).toBe(fresh.written);
  });

  it("writes what a run without the cache writes after the tested class changes in another file", () => {
    caughtProject(REEXPORTED);
    extract("cold", [], "nestjs-rest");
    write("src/errors/appError.ts", [OWN]);
    const partial = extract("partial", [], "nestjs-rest");
    const fresh = extract("fresh", ["--no-cache"], "nestjs-rest");

    expect(statusesOf(fresh)).not.toContain(404);
    expect(partial.written).toBe(fresh.written);
  });
});

describe("a cached run over a controller under the project's own decorator", () => {
  const wrapper = (path: string): string[] => [
    'import { applyDecorators, Controller } from "@nestjs/common";',
    'import { PREFIX } from "./prefix";',
    "",
    "export function Api(path: string) {",
    `  return applyDecorators(Controller(${path}));`,
    "}",
  ];

  function pathsIn(run: Run): unknown[] {
    const summaries: Array<{
      kind: string;
      identity: { boundaryBinding: { semantics: { path?: string } } | null };
    }> = JSON.parse(run.written);
    return summaries
      .filter((summary) => summary.kind === "handler")
      .map((summary) => summary.identity.boundaryBinding?.semantics.path);
  }

  it.each<[string, string, string[], string]>([
    [
      "the decorator changes",
      "src/api.ts",
      wrapper('PREFIX + "/v2/" + path'),
      "/api/v2/cats/:id",
    ],
    [
      "a constant the decorator reads changes",
      "src/prefix.ts",
      ['export const PREFIX = "internal";'],
      "/internal/cats/:id",
    ],
  ])(
    "writes what a run without the cache writes after %s",
    (_title, file, lines, path) => {
      caughtProject("export class AppError extends Error {}");
      write("src/prefix.ts", ['export const PREFIX = "api";']);
      write("src/api.ts", wrapper('PREFIX + "/" + path'));
      write("src/cats.controller.ts", [
        'import { Get } from "@nestjs/common";',
        'import { Api } from "./api";',
        "",
        '@Api("cats")',
        "export class CatsController {",
        '  @Get(":id")',
        "  find(id: string) {",
        "    return id;",
        "  }",
        "}",
      ]);
      expect(pathsIn(extract("cold", [], "nestjs-rest"))).toContain(
        "/api/cats/:id",
      );

      write(file, lines);
      const partial = extract("partial", [], "nestjs-rest");
      const fresh = extract("fresh", ["--no-cache"], "nestjs-rest");

      expect(partial.cacheLine).toContain("cache: partial");
      expect(pathsIn(fresh)).toContain(path);
      expect(partial.written).toBe(fresh.written);
    },
  );
});

describe("a cached run over two controllers whose pipe checks one class", () => {
  const made = (path: string): string[] => [
    'import { Body, Controller, Post } from "@nestjs/common";',
    'import { CHECK } from "./checks";',
    'import { CreateItem } from "./createItem";',
    "",
    `@Controller("${path}")`,
    "export class MadeController {",
    "  @Post()",
    "  make(@Body(CHECK) item: CreateItem) {",
    "    return item.name;",
    "  }",
    "}",
  ];
  const checks = (options: string): string[] => [
    'import { ValidationPipe } from "@nestjs/common";',
    `export const CHECK = new ValidationPipe({ ${options} });`,
  ];
  const item = (rule: string): string[] => [
    'import { IsString } from "class-validator";',
    'import { Base } from "./base";',
    `export class CreateItem extends Base { ${rule} name = ""; }`,
  ];
  const base = (rule: string): string[] => [
    'import { IsString } from "class-validator";',
    `export class Base { ${rule} id = ""; }`,
  ];

  it.each<[string, string, string[], number]>([
    [
      "a field of the class gets a rule",
      "src/createItem.ts",
      item("@IsString()"),
      422,
    ],
    ["its base class gets one", "src/base.ts", base("@IsString()"), 422],
    [
      "the pipe's options change",
      "src/checks.ts",
      checks("forbidUnknownValues: true"),
      400,
    ],
  ])(
    "writes what a run without the cache writes after %s",
    (_title, file, lines, status) => {
      caughtProject("export class AppError extends Error {}");
      write("src/checks.ts", checks("errorHttpStatusCode: 422"));
      write("src/createItem.ts", item(""));
      write("src/base.ts", base(""));
      write("src/first.controller.ts", made("first"));
      write("src/second.controller.ts", made("second"));
      const cold = extract("cold", [], "nestjs-rest");
      expect(statusesOf(cold)).not.toContain(status);

      write(file, lines);
      const partial = extract("partial", [], "nestjs-rest");
      const fresh = extract("fresh", ["--no-cache"], "nestjs-rest");

      expect(partial.cacheLine).toContain("cache: partial");
      expect(statusesOf(fresh).filter((one) => one === status)).toHaveLength(2);
      expect(partial.written).toBe(fresh.written);
    },
  );
});

function names(run: Run): string[] {
  return run.summaries.map(
    (summary) => (summary as { identity: { name: string } }).identity.name,
  );
}

/** The files the cache kept closure records for. */
function recordedFiles(): string[] {
  const cacheDir = path.join(tmpDir, ".suss", "cache");
  const files: string[] = [];
  const entries = fs
    .readdirSync(cacheDir)
    .filter((name) => name.startsWith("key-"));
  for (const entry of entries) {
    // Each checkout that shares the entry keeps a manifest of its own.
    const checkouts = path.join(cacheDir, entry, "checkouts");
    for (const checkout of fs.readdirSync(checkouts)) {
      const manifest = JSON.parse(
        fs.readFileSync(
          path.join(checkouts, checkout, "manifest.json"),
          "utf8",
        ),
      ) as { depPaths?: string[]; units?: Array<{ file: number }> };
      for (const unit of manifest.units ?? []) {
        files.push(manifest.depPaths?.[unit.file] ?? "");
      }
    }
  }
  return files;
}
