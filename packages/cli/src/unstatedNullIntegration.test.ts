/**
 * A field written as a bare `$ref`, read end to end from made-up
 * projects in each language. An OpenAPI 3.0 document can't say whether
 * such a field may be null, and a handler that returns null there gets
 * no body error. A 3.1 document can, and the same handler keeps the
 * error, as does a handler that returns null at a typed 3.0 property.
 * A client that reads the same responses gets its findings about the
 * fields it reads, as it would if the document stated nothing about null.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { checkContractAgreement } from "@suss/checker";
import { openApiToSummaries } from "@suss/contract-openapi";

import { runCli } from "./run.js";

import type { Finding } from "@suss/behavioral-ir";
import type { OpenApiSpec } from "@suss/contract-openapi";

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

/** Two routes return a parcel: `showParcel` with a null courier, `showDraft` with a null id too. */
function parcelDocument(version: string): string {
  const route = (path: string, operationId: string) => [
    `  ${path}:`,
    "    get:",
    `      operationId: ${operationId}`,
    "      parameters: [{ name: id, in: path, required: true, schema: { type: integer } }]",
    "      responses:",
    '        "200": { description: ok, content: { application/json: { schema: { $ref: "#/components/schemas/ParcelRead" } } } }',
  ];
  return [
    `openapi: ${version}`,
    'info: { title: parcels, version: "1" }',
    "paths:",
    ...route("/parcels/{id}", "showParcel"),
    ...route("/drafts/{id}", "showDraft"),
    "components:",
    "  schemas:",
    "    CourierRead:",
    "      type: object",
    "      required: [name]",
    "      properties: { name: { type: string } }",
    "    ParcelRead:",
    "      type: object",
    "      required: [id]",
    "      properties:",
    "        id: { type: integer }",
    '        courier: { $ref: "#/components/schemas/CourierRead" }',
    "",
  ].join("\n");
}

type BodyErrors = Record<"showParcel" | "showDraft", Finding[]>;

/** The body errors against each document, by the operation they're about. */
async function bodyErrorsAgainst(
  root: string,
  extract: string[],
  version: string,
): Promise<BodyErrors> {
  const out = path.join(root, `.out-${version}`);
  fs.mkdirSync(out);
  const document = path.join(root, `openapi-${version}.yaml`);
  fs.writeFileSync(document, parcelDocument(version));
  expect(
    await quietly([
      ...extract,
      "--dir",
      root,
      "--no-cache",
      "-o",
      path.join(out, "code.json"),
    ]),
  ).toBe(0);
  expect(
    await quietly([
      "contract",
      "--from",
      "openapi",
      document,
      "-o",
      path.join(out, "contract.json"),
    ]),
  ).toBe(0);
  const report = path.join(root, `check-${version}.json`);
  await quietly(["check", "--dir", out, "--json", "-o", report]);
  const bodies = (
    JSON.parse(fs.readFileSync(report, "utf8")).findings as Finding[]
  ).filter((f) => f.description.includes("does not match the declared schema"));
  const about = (operation: string) =>
    bodies.filter((f) => f.consumer.summary.endsWith(`::${operation}`));
  return { showParcel: about("showParcel"), showDraft: about("showDraft") };
}

async function expectUnstatedOnlyIn30(
  root: string,
  extract: string[],
): Promise<void> {
  const v30 = await bodyErrorsAgainst(root, extract, "3.0.3");
  const v31 = await bodyErrorsAgainst(root, extract, "3.1.0");

  expect(v30.showParcel).toEqual([]);
  expect(v30.showDraft).toHaveLength(1);
  expect(v30.showDraft[0]?.description).toContain("id:");
  expect(v30.showDraft[0]?.description).not.toContain("courier");

  expect(v31.showParcel).toHaveLength(1);
  expect(v31.showParcel[0]?.description).toContain("courier:");
  expect(v31.showDraft).toHaveLength(1);
  expect(v31.showDraft[0]?.description).toContain("courier:");

  // A null at a typed 3.0 property is still a claim, at the same severity.
  for (const draft of [v30.showDraft[0], v31.showDraft[0]]) {
    expect(draft?.severity).toBe("error");
    expect(draft?.confidence?.level).toBe("high");
  }
}

describe("a field the document writes as a bare $ref", () => {
  it("leaves a FastAPI handler's null alone in 3.0 and reports it in 3.1", async () => {
    const root = project("suss-unstated-py-", {
      "pyproject.toml":
        '[project]\nname = "parcels"\ndependencies = ["fastapi"]\n',
      "app/main.py": [
        "from typing import Optional",
        "",
        "from fastapi import FastAPI",
        "from pydantic import BaseModel",
        "",
        "app = FastAPI()",
        "",
        "class CourierRead(BaseModel):",
        "    name: str",
        "",
        "class ParcelRead(BaseModel):",
        "    id: int",
        "    courier: Optional[CourierRead] = None",
        "",
        "class DraftRead(BaseModel):",
        "    id: Optional[int] = None",
        "    courier: Optional[CourierRead] = None",
        "",
        '@app.get("/parcels/{id}", response_model=ParcelRead)',
        "def show_parcel(id: int) -> ParcelRead:",
        "    return ParcelRead(id=id)",
        "",
        '@app.get("/drafts/{id}", response_model=DraftRead)',
        "def show_draft(id: int) -> DraftRead:",
        "    return DraftRead()",
        "",
      ].join("\n"),
    });

    await expectUnstatedOnlyIn30(root, [
      "extract",
      "--lang",
      "python",
      "-f",
      "fastapi",
    ]);
  });

  it("leaves a Rails action's nil alone in 3.0 and reports it in 3.1", async () => {
    const root = project("suss-unstated-rb-", {
      "Gemfile.lock":
        "GEM\n  remote: https://rubygems.org/\n  specs:\n    rails (7.1.0)\n\nDEPENDENCIES\n  rails\n",
      "config/routes.rb": [
        "Rails.application.routes.draw do",
        '  get "/parcels/:id", to: "parcels#show"',
        '  get "/drafts/:id", to: "parcels#draft"',
        "end",
        "",
      ].join("\n"),
      "app/controllers/parcels_controller.rb": [
        "class ParcelsController < ApplicationController",
        "  def show",
        "    render json: { id: 1, courier: nil }",
        "  end",
        "",
        "  def draft",
        "    render json: { id: nil, courier: nil }",
        "  end",
        "end",
        "",
      ].join("\n"),
    });

    await expectUnstatedOnlyIn30(root, [
      "extract",
      "--lang",
      "ruby",
      "-f",
      "rails",
    ]);
  });

  it("leaves an Express handler's null alone in 3.0 and reports it in 3.1", async () => {
    const root = project("suss-unstated-ts-", {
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
        "  res.json({ id: 1, courier: null });",
        "});",
        'app.get("/drafts/:id", (req, res) => {',
        "  res.json({ id: null, courier: null });",
        "});",
        "",
      ].join("\n"),
    });

    await expectUnstatedOnlyIn30(root, [
      "extract",
      "-p",
      path.join(root, "tsconfig.json"),
      "-f",
      "express",
    ]);
  });
});

describe("a client reading a response the document writes as a bare $ref", () => {
  it("gets a finding for each field it reads that the document doesn't promise, and says which", async () => {
    const root = project("suss-unstated-client-", {
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          lib: ["ES2022", "DOM"],
          strict: true,
        },
        include: ["src"],
      }),
      "src/client.ts": [
        "export async function parcelId(id: number) {",
        "  const res = await fetch(`/parcels/${id}`);",
        "  if (res.status === 200) {",
        "    const body = await res.json();",
        "    return body.id;",
        "  }",
        "  return null;",
        "}",
        "",
        "export async function courierName(id: number) {",
        "  const res = await fetch(`/parcels/${id}`);",
        "  if (res.status === 200) {",
        "    const body = await res.json();",
        "    return body.courier.name;",
        "  }",
        "  return null;",
        "}",
        "",
        "export async function draftLabel(id: number) {",
        "  const res = await fetch(`/drafts/${id}`);",
        "  if (res.status === 200) {",
        "    const body = await res.json();",
        "    return body.label;",
        "  }",
        "  return null;",
        "}",
        "",
      ].join("\n"),
    });
    const out = path.join(root, ".out");
    fs.mkdirSync(out);
    const document = path.join(root, "openapi.yaml");
    fs.writeFileSync(document, parcelDocument("3.0.3"));
    expect(
      await quietly([
        "extract",
        "-p",
        path.join(root, "tsconfig.json"),
        "-f",
        "fetch",
        "--no-cache",
        "-o",
        path.join(out, "code.json"),
      ]),
    ).toBe(0);
    expect(
      await quietly([
        "contract",
        "--from",
        "openapi",
        document,
        "-o",
        path.join(out, "contract.json"),
      ]),
    ).toBe(0);
    const report = path.join(root, "check.json");
    await quietly(["check", "--dir", out, "--json", "-o", report]);
    const findings = JSON.parse(fs.readFileSync(report, "utf8"))
      .findings as Finding[];
    const about = (name: string) =>
      findings
        .filter((f) => f.consumer.summary.endsWith(`::${name}`))
        .map((f) => [f.kind, f.severity, f.description]);

    expect(about("parcelId")).toEqual([]);
    expect(about("courierName")).toEqual([
      [
        "consumerContractViolation",
        "info",
        'Consumer reads "courier" on status 200, but the provider declares it optional',
      ],
    ]);
    const label = about("draftLabel");
    expect(label).toHaveLength(2);
    expect(label.map(([kind]) => kind).sort()).toEqual([
      "consumerContractViolation",
      "misreadProviderResponse",
    ]);
    for (const [, , description] of label) {
      expect(description).toContain('"label"');
    }
  });
});

describe("two documents for one route", () => {
  /** One document's 200 body for GET /parcels/{id}, with `courier` written as given. */
  function document(
    version: string,
    operationId: string,
    courier: unknown,
  ): OpenApiSpec {
    return {
      openapi: version,
      paths: {
        "/parcels/{id}": {
          get: {
            operationId,
            responses: {
              "200": {
                description: "ok",
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      required: ["courier"],
                      properties: { courier },
                    },
                  },
                },
              },
            },
          },
        },
      },
      components: {
        schemas: {
          CourierRead: { type: "object", properties: {} },
        },
      },
    } as OpenApiSpec;
  }

  const courier = { $ref: "#/components/schemas/CourierRead" };
  const v30 = document("3.0.3", "showParcelV30", courier);
  const nullable31 = document("3.1.0", "showParcelV31", {
    anyOf: [courier, { type: "null" }],
  });
  const never31 = document("3.1.0", "showParcelV31", courier);

  const disagreements = (...documents: OpenApiSpec[]) =>
    checkContractAgreement(
      documents.flatMap((one) => openApiToSummaries(one)),
    ).filter((f) => f.description.includes("body shape"));

  it("don't disagree when one leaves null unstated and the other allows it", () => {
    expect(disagreements(v30, nullable31)).toEqual([]);
    expect(disagreements(nullable31, v30)).toEqual([]);
  });

  it("don't disagree when one leaves null unstated and the other says never null", () => {
    expect(disagreements(v30, never31)).toEqual([]);
    expect(disagreements(never31, v30)).toEqual([]);
  });
});
