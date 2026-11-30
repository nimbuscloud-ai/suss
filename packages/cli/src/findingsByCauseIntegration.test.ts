/**
 * Findings one cause explains, printed once, read end to end from
 * made-up projects in each language: a body several handlers return
 * against one OpenAPI document, a status a client helper leaves
 * unhandled at every call through it, and the fields of one store no
 * query reads. A finding that shares nothing with the rest still
 * prints on its own, and a value suss could not evaluate against an
 * enum stays an error marked low confidence.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { runCli } from "./run.js";

import type { Finding } from "@suss/behavioral-ir";

async function quietly(argv: string[]): Promise<number> {
  const swallow = (() => true) as typeof process.stdout.write;
  const origOut = process.stdout.write.bind(process.stdout);
  const origErr = process.stderr.write.bind(process.stderr);
  process.stdout.write = swallow;
  process.stderr.write = swallow;
  try {
    return await runCli(argv);
  } finally {
    process.stdout.write = origOut;
    process.stderr.write = origErr;
  }
}

function project(prefix: string, files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  return root;
}

interface Checked {
  text: string;
  findings: Array<Finding & { group?: { key: string; size: number } }>;
}

/** Extracts each read into one folder, then checks it as text and as JSON. */
async function checked(root: string, reads: string[][]): Promise<Checked> {
  const out = path.join(root, ".out");
  fs.mkdirSync(out);
  for (const [at, read] of reads.entries()) {
    const file = path.join(out, `${at}.json`);
    const [command, ...rest] = read as [string, ...string[]];
    const args =
      command === "contract"
        ? [command, ...rest.map((a) => a.replace("@", root)), "-o", file]
        : [command, ...rest, "--dir", root, "--no-cache", "-o", file];
    expect(await quietly(args)).toBe(0);
  }
  const textFile = path.join(root, "check.txt");
  const jsonFile = path.join(root, "check.json");
  await quietly(["check", "--dir", out, "-o", textFile]);
  await quietly(["check", "--dir", out, "--json", "-o", jsonFile]);
  return {
    text: fs.readFileSync(textFile, "utf8"),
    findings: JSON.parse(fs.readFileSync(jsonFile, "utf8")).findings,
  };
}

const PARCEL_SPEC = `openapi: 3.0.3
info: { title: parcels, version: "1" }
paths:
  /parcels/{id}:
    get:
      operationId: showParcel
      parameters: [{ name: id, in: path, required: true, schema: { type: integer } }]
      responses:
        "200": { description: ok, content: { application/json: { schema: { $ref: "#/components/schemas/Parcel" } } } }
  /depots/{id}/parcel:
    get:
      operationId: depotParcel
      parameters: [{ name: id, in: path, required: true, schema: { type: integer } }]
      responses:
        "200": { description: ok, content: { application/json: { schema: { $ref: "#/components/schemas/Parcel" } } } }
  /couriers/{id}/parcel:
    get:
      operationId: courierParcel
      parameters: [{ name: id, in: path, required: true, schema: { type: integer } }]
      responses:
        "200": { description: ok, content: { application/json: { schema: { $ref: "#/components/schemas/Parcel" } } } }
components:
  schemas:
    Courier:
      type: object
      required: [id]
      properties: { id: { type: integer } }
    Parcel:
      type: object
      required: [id]
      properties:
        id: { type: integer }
        courier: { $ref: "#/components/schemas/Courier" }
        label: { type: string }
`;

const NULL_WHERE_OPTIONAL =
  "cause: the code may return null at properties the declared schema marks optional and never null";

/** One group for the body every handler returns, naming its fields, and the undeclared 409 on its own. */
function expectOneBodyGroupAndTheConflictAlone(result: Checked): void {
  const bodies = result.findings.filter((f) =>
    f.description.includes("does not match the declared schema"),
  );
  expect(bodies).toHaveLength(3);
  for (const body of bodies) {
    expect(body.description).toContain("courier:");
    expect(body.description).toContain("label:");
    expect(body.group?.size).toBe(3);
  }
  expect(result.text).toContain(
    "[ERROR] providerContractViolation at 3 boundaries",
  );
  expect(result.text).toContain(NULL_WHERE_OPTIONAL);

  const conflict = result.findings.find((f) =>
    f.description.startsWith("Handler produces status 409"),
  );
  expect(conflict?.group).toBeUndefined();
  expect(result.text).toMatch(
    /\[ERROR\] providerContractViolation\n {2}Handler produces status 409 which the openapi document does not declare/,
  );
}

describe("findings one cause explains", () => {
  it("prints a body three FastAPI handlers return against the document as one group, and a 409 on its own", async () => {
    const root = project("suss-cause-py-", {
      "pyproject.toml":
        '[project]\nname = "parcels"\ndependencies = ["fastapi"]\n',
      "openapi.yaml": PARCEL_SPEC,
      "app/main.py": [
        "from typing import Optional",
        "",
        "from fastapi import FastAPI, HTTPException",
        "from pydantic import BaseModel",
        "",
        "app = FastAPI()",
        "",
        "class Courier(BaseModel):",
        "    id: int",
        "",
        "class Parcel(BaseModel):",
        "    id: int",
        "    courier: Optional[Courier] = None",
        "    label: Optional[str] = None",
        "",
        '@app.get("/parcels/{id}", response_model=Parcel)',
        "def show_parcel(id: int) -> Parcel:",
        "    return Parcel(id=id)",
        "",
        '@app.get("/depots/{id}/parcel", response_model=Parcel)',
        "def depot_parcel(id: int) -> Parcel:",
        "    if id < 0:",
        "        raise HTTPException(status_code=409)",
        "    return Parcel(id=id)",
        "",
        '@app.get("/couriers/{id}/parcel", response_model=Parcel)',
        "def courier_parcel(id: int) -> Parcel:",
        "    return Parcel(id=id)",
        "",
      ].join("\n"),
    });

    const result = await checked(root, [
      ["extract", "--lang", "python", "-f", "fastapi"],
      ["contract", "--from", "openapi", "@/openapi.yaml"],
    ]);

    expectOneBodyGroupAndTheConflictAlone(result);
  });

  it("prints a body three Rails actions render against the document as one group, and a 409 on its own", async () => {
    const root = project("suss-cause-rb-", {
      "Gemfile.lock":
        "GEM\n  remote: https://rubygems.org/\n  specs:\n    rails (7.1.0)\n\nDEPENDENCIES\n  rails\n",
      "openapi.yaml": PARCEL_SPEC,
      "config/routes.rb": [
        "Rails.application.routes.draw do",
        '  get "/parcels/:id", to: "parcels#show"',
        '  get "/depots/:id/parcel", to: "parcels#depot"',
        '  get "/couriers/:id/parcel", to: "parcels#courier"',
        "end",
        "",
      ].join("\n"),
      "app/controllers/parcels_controller.rb": [
        "class ParcelsController < ApplicationController",
        "  def show",
        "    render json: { id: 1, courier: nil, label: nil }",
        "  end",
        "",
        "  def depot",
        "    if params[:id].to_i < 0",
        "      head :conflict",
        "      return",
        "    end",
        "    render json: { id: 2, courier: nil, label: nil }",
        "  end",
        "",
        "  def courier",
        "    render json: { id: 3, courier: nil, label: nil }",
        "  end",
        "end",
        "",
      ].join("\n"),
    });

    const result = await checked(root, [
      ["extract", "--lang", "ruby", "-f", "rails"],
      ["contract", "--from", "openapi", "@/openapi.yaml"],
    ]);

    expectOneBodyGroupAndTheConflictAlone(result);
  });

  it("prints a body three Express handlers send against the document as one group, and a 409 on its own", async () => {
    const root = project("suss-cause-ts-body-", {
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
        },
        include: ["src"],
      }),
      "openapi.yaml": PARCEL_SPEC,
      "src/server.ts": [
        'import express from "express";',
        "const app = express();",
        'app.get("/parcels/:id", (req, res) => {',
        "  res.json({ id: 1, courier: null, label: null });",
        "});",
        'app.get("/depots/:id/parcel", (req, res) => {',
        "  if (Number(req.params.id) < 0) {",
        '    res.status(409).json({ error: "conflict" });',
        "    return;",
        "  }",
        "  res.json({ id: 2, courier: null, label: null });",
        "});",
        'app.get("/couriers/:id/parcel", (req, res) => {',
        "  res.json({ id: 3, courier: null, label: null });",
        "});",
        "",
      ].join("\n"),
    });

    const result = await checked(root, [
      ["extract", "-p", path.join(root, "tsconfig.json"), "-f", "express"],
      ["contract", "--from", "openapi", "@/openapi.yaml"],
    ]);

    expectOneBodyGroupAndTheConflictAlone(result);
  });

  it("keeps an enum compared with a value suss could not evaluate an error, marked low", async () => {
    const root = project("suss-cause-rb-enum-", {
      "Gemfile.lock":
        "GEM\n  remote: https://rubygems.org/\n  specs:\n    rails (7.1.0)\n\nDEPENDENCIES\n  rails\n",
      "openapi.yaml": [
        "openapi: 3.0.3",
        'info: { title: labels, version: "1" }',
        "paths:",
        "  /labels/{id}:",
        "    get:",
        "      operationId: showLabel",
        "      parameters: [{ name: id, in: path, required: true, schema: { type: integer } }]",
        "      responses:",
        '        "200":',
        "          description: ok",
        "          content:",
        "            application/json:",
        "              schema:",
        "                type: object",
        "                required: [state]",
        "                properties:",
        "                  state: { type: string, enum: [queued, sent] }",
        "",
      ].join("\n"),
      "config/routes.rb":
        'Rails.application.routes.draw do\n  get "/labels/:id", to: "labels#show"\nend\n',
      "app/controllers/labels_controller.rb": [
        "class LabelsController < ApplicationController",
        "  def show",
        "    render json: { state: Label.find(params[:id]).state.to_s }",
        "  end",
        "end",
        "",
      ].join("\n"),
    });

    const result = await checked(root, [
      ["extract", "--lang", "ruby", "-f", "rails"],
      ["contract", "--from", "openapi", "@/openapi.yaml"],
    ]);

    const [label] = result.findings.filter((f) =>
      f.description.includes("does not match the declared schema"),
    );
    expect(label?.severity).toBe("error");
    expect(label?.confidence?.level).toBe("low");
    expect(label?.confidence?.reasons).toContain(
      "suss could not evaluate the value the code returns at state, so it may be one the declared schema allows",
    );
  });

  it("prints a status a TypeScript client helper leaves unhandled at every call through it as one group", async () => {
    const root = project("suss-cause-ts-", {
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
        },
        include: ["src"],
      }),
      "src/server.ts": [
        'import express from "express";',
        "const app = express();",
        'app.get("/parcels/:id", (req, res) => {',
        "  if (!req.params.id) {",
        '    res.status(404).json({ error: "missing" });',
        "    return;",
        "  }",
        "  res.status(200).json({ id: req.params.id });",
        "});",
        'app.get("/depots/:id", (req, res) => {',
        "  if (!req.params.id) {",
        '    res.status(404).json({ error: "missing" });',
        "    return;",
        "  }",
        "  res.status(200).json({ id: req.params.id });",
        "});",
        "",
      ].join("\n"),
      "src/client.ts": [
        "async function getJson(path: string) {",
        "  const res = await fetch(path);",
        "  if (res.status === 409) {",
        "    return null;",
        "  }",
        "  return res.json();",
        "}",
        "export function loadParcel(id: string) { return getJson(`/parcels/${id}`); }",
        "export function loadDepot(id: string) { return getJson(`/depots/${id}`); }",
        "",
      ].join("\n"),
    });

    const result = await checked(root, [
      [
        "extract",
        "-p",
        path.join(root, "tsconfig.json"),
        "-f",
        "express",
        "-f",
        "fetch",
      ],
    ]);

    const unhandled = result.findings.filter(
      (f) =>
        f.kind === "unhandledProviderCase" && f.description.includes("404"),
    );
    expect(unhandled).toHaveLength(2);
    expect(unhandled.map((f) => f.group?.size)).toEqual([2, 2]);
    expect(result.text).toContain(
      "[WARNING] unhandledProviderCase at 2 boundaries",
    );
    expect(result.text).toContain(
      "cause: every call through the client helper getJson (src/client.ts:1) shares its handling",
    );
  });

  it("prints the fields of a store no query reads as one group, and a field of another store on its own", async () => {
    const root = project("suss-cause-store-", {
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
        },
        include: ["src"],
      }),
      "prisma/schema.prisma": [
        'datasource db {\n  provider = "postgresql"\n  url = env("DATABASE_URL")\n}',
        "model LinkedAccount {\n  id Int @id @default(autoincrement())\n  accessToken String\n  refreshToken String\n}",
        "model Parcel {\n  id Int @id @default(autoincrement())\n  label String\n  note String\n}",
        "",
      ].join("\n\n"),
      "src/store.ts": [
        'import { PrismaClient } from "@prisma/client";',
        "const prisma = new PrismaClient();",
        "export async function saveTokens(accessToken: string, refreshToken: string) {",
        "  await prisma.linkedAccount.create({ data: { accessToken, refreshToken } });",
        "}",
        "export async function readLabel(id: number) {",
        "  return prisma.parcel.findUnique({ where: { id }, select: { label: true } });",
        "}",
        "export async function writeNote(id: number, note: string) {",
        "  await prisma.parcel.update({ where: { id }, data: { note } });",
        "}",
        "",
      ].join("\n"),
    });

    const result = await checked(root, [
      ["extract", "-p", path.join(root, "tsconfig.json"), "-f", "prisma"],
      ["contract", "--from", "prisma", "@/prisma/schema.prisma"],
    ]);

    const unused = result.findings.filter(
      (f) => f.kind === "boundaryFieldUnused",
    );
    const accounts = unused.filter((f) =>
      f.description.startsWith("LinkedAccount"),
    );
    expect(accounts.length).toBeGreaterThan(1);
    expect(new Set(accounts.map((f) => f.group?.key)).size).toBe(1);
    expect(result.text).toContain(
      `no query here reads ${accounts.length} of the fields LinkedAccount declares`,
    );
    const note = unused.find((f) => f.description.includes('"note"'));
    expect(note?.group).toBeUndefined();
  });
});
