/**
 * A field that may be null, read end to end from made-up projects in
 * each language. An OpenAPI 3.0 document can't say whether a field
 * written as a bare `$ref` may be null, and a handler that returns null
 * there gets no body error. A 3.1 document can, and the same handler
 * keeps the error, as does a handler that returns null at a typed 3.0
 * property. A client that reads a field under an object that may be
 * null gets its findings about the object's fields, whether the document
 * leaves the null unstated or allows it.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { checkContractAgreement } from "@suss/checker";
import { openApiToSummaries } from "@suss/contract-openapi";

import { quietly } from "./__fixtures__/quietly.js";

import type { Finding } from "@suss/behavioral-ir";
import type { OpenApiSpec } from "@suss/contract-openapi";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function project(prefix: string, files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(root);
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  return root;
}

const ref = (name: string) => `{ $ref: "#/components/schemas/${name}" }`;

/** A GET route with an `id` in its path, as YAML lines under `paths`. */
function route(path: string, operationId: string, body: string): string[] {
  return [
    `  ${path}:`,
    "    get:",
    `      operationId: ${operationId}`,
    "      parameters: [{ name: id, in: path, required: true, schema: { type: integer } }]",
    "      responses:",
    `        "200": { description: ok, content: { application/json: { schema: ${body} } } }`,
  ];
}

/** Two routes return a parcel: `showParcel` with a null courier, `showDraft` with a null id too. */
function parcelDocument(version: string): string {
  return [
    `openapi: ${version}`,
    'info: { title: parcels, version: "1" }',
    "paths:",
    ...route("/parcels/{id}", "showParcel", ref("ParcelRead")),
    ...route("/drafts/{id}", "showDraft", ref("ParcelRead")),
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

/** The findings from checking the project's code against one document. */
async function findingsAgainst(
  root: string,
  extract: string[],
  text: string,
  version: string,
): Promise<Finding[]> {
  const out = path.join(root, `.out-${version}`);
  fs.mkdirSync(out);
  const document = path.join(root, `openapi-${version}.yaml`);
  fs.writeFileSync(document, text);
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
  return JSON.parse(fs.readFileSync(report, "utf8")).findings as Finding[];
}

type BodyErrors = Record<"showParcel" | "showDraft", Finding[]>;

/** The body errors against each document, by the operation they're about. */
async function bodyErrorsAgainst(
  root: string,
  extract: string[],
  version: string,
): Promise<BodyErrors> {
  const bodies = (
    await findingsAgainst(root, extract, parcelDocument(version), version)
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

/** A fetch client function that reads `read` off the 200 body of `${prefix}/{id}`. */
function reading(name: string, prefix: string, read: string): string {
  return [
    `export async function ${name}(id: number) {`,
    `  const res = await fetch(\`${prefix}/\${id}\`);`,
    "  if (res.status === 200) {",
    "    const body = await res.json();",
    `    return body.${read};`,
    "  }",
    "  return null;",
    "}",
    "",
  ].join("\n");
}

type FindingsAbout = (name: string) => string[][];

/** The kind, severity, confidence and description of each finding on a function of a made-up fetch client. */
async function clientFindings(
  functions: string[],
  document: string,
  version: string,
): Promise<FindingsAbout> {
  const root = project("suss-nullable-client-", {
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
    "src/client.ts": functions.join("\n"),
  });
  const extract = [
    "extract",
    "-p",
    path.join(root, "tsconfig.json"),
    "-f",
    "fetch",
  ];
  const findings = await findingsAgainst(root, extract, document, version);
  return (name) =>
    findings
      .filter((f) => f.consumer.summary.endsWith(`::${name}`))
      .map((f) => [
        f.kind,
        f.severity,
        f.confidence?.level ?? "high",
        f.description,
      ]);
}

/** A read of a field the 200 body lacks, reported by the misread check and against the contract. */
function expectLabelReported(about: FindingsAbout, name: string): void {
  const label = about(name);
  expect(label.map(([kind, , level]) => [kind, level]).sort()).toEqual([
    ["consumerContractViolation", "high"],
    ["misreadProviderResponse", "high"],
  ]);
  for (const [, , , description] of label) {
    expect(description).toContain('"label"');
  }
}

describe("a client reading a response the document writes as a bare $ref", () => {
  it("gets a finding for each field it reads that the document doesn't promise, and says which", async () => {
    const about = await clientFindings(
      [
        reading("parcelId", "/parcels", "id"),
        reading("courierName", "/parcels", "courier.name"),
        reading("draftLabel", "/drafts", "label"),
      ],
      parcelDocument("3.0.3"),
      "3.0.3",
    );

    expect(about("parcelId")).toEqual([]);
    expect(about("courierName")).toEqual([
      [
        "consumerContractViolation",
        "info",
        "high",
        'Consumer reads "courier" on status 200, but the provider declares it optional',
      ],
    ]);
    expectLabelReported(about, "draftLabel");
  });
});

type Version = "3.0.3" | "3.1.0";

/** How each version writes an object that may be null. */
const OR_NULL: Record<
  Version,
  { ref: (name: string) => string; inline: string }
> = {
  "3.0.3": {
    ref: (name) => `{ nullable: true, allOf: [${ref(name)}] }`,
    inline: "type: object, nullable: true",
  },
  "3.1.0": {
    ref: (name) => `{ anyOf: [${ref(name)}, { type: "null" }] }`,
    inline: 'type: [object, "null"]',
  },
};

/**
 * A parcel whose courier and sender may be null and whose origin is a
 * bare `$ref`. `showDraft` returns the parcel or null.
 */
function nullableDocument(version: Version): string {
  const orNull = OR_NULL[version];
  return [
    `openapi: ${version}`,
    'info: { title: parcels, version: "1" }',
    "paths:",
    ...route("/parcels/{id}", "showParcel", ref("ParcelRead")),
    ...route("/drafts/{id}", "showDraft", orNull.ref("ParcelRead")),
    "components:",
    "  schemas:",
    "    CourierRead:",
    "      type: object",
    "      required: [name]",
    "      properties: { name: { type: string }, phone: { type: string } }",
    "    ParcelRead:",
    "      type: object",
    "      required: [id, courier, sender, origin]",
    "      properties:",
    "        id: { type: integer }",
    `        courier: ${orNull.ref("CourierRead")}`,
    `        sender: { ${orNull.inline}, required: [name], properties: { name: { type: string } } }`,
    `        origin: ${ref("CourierRead")}`,
    "",
  ].join("\n");
}

describe("a client reading an object the document allows to be null", () => {
  const checkedRead = (
    name: string,
    prefix: string,
    guard: string,
    read: string,
  ): string =>
    [
      `export async function ${name}(id: number) {`,
      `  const res = await fetch(\`${prefix}/\${id}\`);`,
      "  if (res.status === 200) {",
      "    const body = await res.json();",
      `    if (${guard}) {`,
      `      return body.${read};`,
      "    }",
      "  }",
      "  return null;",
      "}",
      "",
    ].join("\n");

  it.each<Version>(["3.0.3", "3.1.0"])(
    "gets its findings about the object's fields in %s",
    async (version) => {
      const about = await clientFindings(
        [
          reading("courierName", "/parcels", "courier.name"),
          checkedRead(
            "checkedCourierName",
            "/parcels",
            "body.courier !== null",
            "courier.name",
          ),
          reading("courierPhone", "/parcels", "courier.phone"),
          checkedRead(
            "checkedCourierPhone",
            "/parcels",
            "body.courier !== null",
            "courier.phone",
          ),
          reading("senderName", "/parcels", "sender.name"),
          reading("originName", "/parcels", "origin.name"),
          reading("draftId", "/drafts", "id"),
          checkedRead("checkedDraftId", "/drafts", "body !== null", "id"),
          reading("draftLabel", "/drafts", "label"),
          checkedRead(
            "definedCourierName",
            "/parcels",
            "body.courier !== undefined",
            "courier.name",
          ),
          reading("safeCourierName", "/parcels", "courier?.name"),
        ],
        nullableDocument(version),
        version,
      );
      const nullableRead = (description: string): string[] => [
        "misreadProviderResponse",
        "error",
        "low",
        description,
      ];

      expect(about("checkedCourierName")).toEqual([]);
      expect(about("checkedCourierPhone")).toEqual([
        [
          "consumerContractViolation",
          "info",
          "high",
          'Consumer reads "courier.phone" on status 200, but the provider declares it optional',
        ],
      ]);
      expect(about("checkedDraftId")).toEqual([]);
      expect(about("originName")).toEqual([]);
      expect(about("safeCourierName")).toEqual([]);

      expect(about("courierName")).toEqual([
        nullableRead(
          'This consumer branch reads "courier.name" off "courier" in the 200 body, which the provider allows to be null.',
        ),
      ]);
      // `!== undefined` lets a null courier through.
      expect(about("definedCourierName")).toEqual([
        nullableRead(
          'This consumer branch reads "courier.name" off "courier" in the 200 body, which the provider allows to be null.',
        ),
      ]);
      expect(about("courierPhone")).toEqual([
        nullableRead(
          'This consumer branch reads "courier.phone" off "courier" in the 200 body, which the provider allows to be null.',
        ),
        [
          "consumerContractViolation",
          "info",
          "high",
          'Consumer reads "courier.phone" on status 200, but the provider declares it optional',
        ],
      ]);
      expect(about("senderName")).toEqual([
        nullableRead(
          'This consumer branch reads "sender.name" off "sender" in the 200 body, which the provider allows to be null.',
        ),
      ]);
      expect(about("draftId")).toEqual([
        nullableRead(
          'This consumer branch reads "id" off the 200 body, which the provider allows to be null.',
        ),
      ]);
      expect(about("draftLabel")).toEqual([
        [
          "misreadProviderResponse",
          "error",
          "high",
          'This consumer branch reads "label", but the 200 body the provider sends does not include it, and neither does any other response.',
        ],
        nullableRead(
          'This consumer branch reads "label" off the 200 body, which the provider allows to be null.',
        ),
        [
          "consumerContractViolation",
          "warning",
          "high",
          'Consumer reads "label" on status 200, which the declared contract does not promise, so it relies on something the provider never agreed to keep',
        ],
      ]);
    },
  );
});

/** A route whose 200 body is a discriminated `oneOf` of two objects. */
function unionDocument(version: Version): string {
  return [
    `openapi: ${version}`,
    'info: { title: items, version: "1" }',
    "paths:",
    ...route("/items/{id}", "showItem", ref("ItemRead")),
    "components:",
    "  schemas:",
    "    NoteItem:",
    "      type: object",
    "      required: [kind, name]",
    "      properties:",
    '        kind: { type: string, enum: ["note"] }',
    "        name: { type: string }",
    "    LinkItem:",
    "      type: object",
    "      required: [kind, url]",
    "      properties:",
    '        kind: { type: string, enum: ["link"] }',
    "        url: { type: string }",
    "    ItemRead:",
    `      oneOf: [${ref("NoteItem")}, ${ref("LinkItem")}]`,
    "",
  ].join("\n");
}

describe("a client reading a response the document writes as a oneOf of objects", () => {
  it.each<Version>(["3.0.3", "3.1.0"])(
    "covers shared and narrowed fields, and flags un-narrowed partial reads in %s",
    async (version) => {
      const items = "/items";
      const narrowed = [
        "export async function narrowedItem(id: number) {",
        `  const res = await fetch(\`${items}/\${id}\`);`,
        "  if (res.status === 200) {",
        "    const body = await res.json();",
        '    if (body.kind === "link") {',
        "      return body.url;",
        "    }",
        "    return body.name;",
        "  }",
        "  return null;",
        "}",
        "",
      ].join("\n");

      // The read comes before the guard that narrows the body to a note.
      const readBeforeGuard = [
        "export async function readBeforeGuard(id: number) {",
        `  const res = await fetch(\`${items}/\${id}\`);`,
        "  if (res.status === 200) {",
        "    const body = await res.json();",
        "    const url = body.url;",
        '    if (body.kind === "note") {',
        "      return url;",
        "    }",
        "  }",
        "  return null;",
        "}",
        "",
      ].join("\n");

      const about = await clientFindings(
        [
          reading("itemKind", "/items", "kind"),
          narrowed,
          reading("itemUrl", "/items", "url"),
          reading("itemLabel", "/items", "label"),
          readBeforeGuard,
        ],
        unionDocument(version),
        version,
      );
      const someVariants = [
        [
          "misreadProviderResponse",
          "error",
          "low",
          'This consumer branch reads "url", which only some variants of the 200 body the provider sends include.',
        ],
        [
          "consumerContractViolation",
          "warning",
          "low",
          'Consumer reads "url" on status 200, which only some variants of the declared contract promise',
        ],
      ];

      expect(about("itemKind")).toEqual([]);
      expect(about("narrowedItem")).toEqual([]);
      expect(about("itemUrl")).toEqual(someVariants);
      expect(about("readBeforeGuard")).toEqual(someVariants);
      expectLabelReported(about, "itemLabel");
    },
  );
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
