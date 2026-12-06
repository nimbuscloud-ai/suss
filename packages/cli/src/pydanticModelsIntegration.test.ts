/**
 * A FastAPI route whose pydantic model sends keys that differ from its
 * attributes, checked against an OpenAPI document and against a
 * TypeScript client that reads the body. A document or a client with the
 * keys pydantic sends agrees with it, and one with the attribute names
 * doesn't.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { contract, python, typescript } from "./__fixtures__/missingRoute.js";
import { quietly } from "./__fixtures__/quietly.js";

import type { Finding } from "@suss/behavioral-ir";

const MODELS = `from typing import Any

from fastapi import FastAPI
from pydantic import BaseModel, ConfigDict, Field, RootModel, computed_field
from pydantic.alias_generators import to_camel

app = FastAPI()


class AppModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)


class ParcelRead(AppModel):
    tracking_code: str
    courier_name: str | None = Field(default=None, serialization_alias="courier")
    internal_note: str = Field(exclude=True)

    @computed_field
    @property
    def is_late(self) -> bool:
        return False


class ParcelList(RootModel[list[ParcelRead]]):
    pass

`;

let root = "";
let count = 0;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-pydantic-"));
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function written(files: Record<string, string>): string {
  count += 1;
  const app = path.join(root, `app-${count}`);
  for (const [name, text] of Object.entries(files)) {
    const full = path.join(app, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text);
  }
  return app;
}

/** The findings of a check over what each command wrote, run in the folder given with it. */
async function findingsOf(
  app: string,
  commands: [string, (out: string) => string[]][],
): Promise<Finding[]> {
  const summaries = path.join(app, ".summaries");
  fs.mkdirSync(summaries, { recursive: true });
  const before = process.cwd();
  try {
    for (const [at, [folder, argv]] of commands.entries()) {
      process.chdir(path.join(app, folder));
      const out = path.join(summaries, `${at}.json`);
      expect(await quietly(argv(out))).toBe(0);
    }
  } finally {
    process.chdir(before);
  }
  const report = path.join(app, "check.json");
  await quietly([
    "check",
    "--dir",
    summaries,
    "--json",
    "--fail-on",
    "none",
    "-o",
    report,
  ]);
  const { findings } = JSON.parse(fs.readFileSync(report, "utf-8")) as {
    findings: Finding[];
  };
  return findings;
}

/** The fields a client reads off the body of a route that is decorated this way, and is told the route doesn't send. */
async function toldOf(
  decorator: string,
  fields: readonly string[],
): Promise<string[]> {
  const findings = await misreadsOf(decorator, fields);
  return findings.flatMap(({ description }) =>
    fields.filter((name) => description.includes(`"${name}"`)),
  );
}

/** What a client that reads these fields off the body of a route decorated this way is told it misreads. */
async function misreadsOf(
  decorator: string,
  fields: readonly string[],
  models = MODELS,
): Promise<Finding[]> {
  const read = fields.map((name) => `\${body.${name}}`).join(" ");
  const app = written({
    "api/main.py": `${models}
@app.get("/parcels", ${decorator})
def show() -> Any:
    parcel = load()
    return parcel
`,
    "web/tsconfig.json": JSON.stringify({
      compilerOptions: {
        strict: true,
        target: "ES2022",
        lib: ["ES2022", "DOM"],
      },
      include: ["*.ts"],
    }),
    "web/client.ts": `export async function showParcel(): Promise<string> {
  const res = await fetch("/parcels");
  if (!res.ok) {
    return "";
  }
  const body = await res.json();
  return \`${read}\`;
}
`,
  });
  const findings = await findingsOf(app, [
    ["api", python("fastapi")],
    ["web", typescript("fetch")],
  ]);
  return findings.filter(({ kind }) => kind === "misreadProviderResponse");
}

/** What a document whose parcel has these properties is told of a route decorated this way. */
async function againstDocument(
  decorator: string,
  properties: Record<string, string>,
  isList = false,
): Promise<string[]> {
  const findings = await violationsOf(decorator, properties, isList);
  return findings.map(({ description }) => description);
}

/** The findings that a route decorated this way doesn't match a document whose parcel has these properties. */
async function violationsOf(
  decorator: string,
  properties: Record<string, string>,
  isList: boolean,
  models = MODELS,
): Promise<Finding[]> {
  const parcel = [
    "type: object",
    `required: [${Object.keys(properties).join(", ")}]`,
    "properties:",
    ...Object.entries(properties).flatMap(([name, type]) => [
      `  ${name}:`,
      `    type: ${type}`,
    ]),
  ];
  const schema = isList
    ? ["type: array", "items:", ...parcel.map((line) => `  ${line}`)]
    : parcel;
  const app = written({
    "api/main.py": `${models}
@app.get("/parcels", ${decorator})
def show() -> Any:
    parcel = load()
    return parcel
`,
    "api/openapi.yaml": `openapi: 3.1.0
info:
  title: Parcels
  version: "1"
paths:
  /parcels:
    get:
      operationId: show
      responses:
        "200":
          description: A parcel
          content:
            application/json:
              schema:
${schema.map((line) => `                ${line}`).join("\n")}
`,
  });
  const findings = await findingsOf(app, [
    ["api", python("fastapi")],
    ["api", contract("openapi", "openapi.yaml")],
  ]);
  return findings.filter(({ kind }) => kind === "providerContractViolation");
}

const SENT = {
  trackingCode: "string",
  courier: '["string", "null"]',
  isLate: "boolean",
};

describe("a document of what a pydantic model sends", () => {
  it("agrees with a route that sends the model under its aliases", async () => {
    expect(await againstDocument("response_model=ParcelRead", SENT)).toEqual(
      [],
    );
  }, 120_000);

  it("doesn't agree when it lists the attribute names", async () => {
    expect(
      await againstDocument("response_model=ParcelRead", {
        tracking_code: "string",
      }),
    ).toHaveLength(1);
  }, 120_000);

  it("agrees under the attribute names once the route turns aliases off", async () => {
    expect(
      await againstDocument(
        "response_model=ParcelRead, response_model_by_alias=False",
        { tracking_code: "string", is_late: "boolean" },
      ),
    ).toEqual([]);
  }, 120_000);

  it("doesn't agree when it requires a key the route leaves out when it is null", async () => {
    expect(
      await againstDocument(
        "response_model=ParcelRead, response_model_exclude_none=True",
        SENT,
      ),
    ).toHaveLength(1);
  }, 120_000);

  for (const decorator of [
    "response_model=list[ParcelRead]",
    "response_model=ParcelList",
  ]) {
    it(`agrees on each item of a route with ${decorator}, and not under the attribute names`, async () => {
      expect(await againstDocument(decorator, SENT, true)).toEqual([]);
      expect(
        await againstDocument(decorator, { tracking_code: "string" }, true),
      ).toHaveLength(1);
    }, 120_000);
  }
});

describe("a client that reads what a pydantic model sends", () => {
  const readAll = [
    "trackingCode",
    "tracking_code",
    "courier",
    "isLate",
    "internalNote",
  ];

  it("is told of an attribute name, and of a field the model leaves out", async () => {
    expect(await toldOf("response_model=ParcelRead", readAll)).toEqual([
      "tracking_code",
      "internalNote",
    ]);
  }, 120_000);

  it("is told of the aliases once the route turns them off", async () => {
    expect(
      await toldOf(
        "response_model=ParcelRead, response_model_by_alias=False",
        readAll,
      ),
    ).toEqual(["trackingCode", "courier", "isLate", "internalNote"]);
  }, 120_000);

  it("is told of a field the route leaves out", async () => {
    expect(
      await toldOf(
        'response_model=ParcelRead, response_model_exclude={"courier_name"}',
        ["trackingCode", "courier"],
      ),
    ).toEqual(["courier"]);
  }, 120_000);
});

const SHOUTED = `${MODELS}
def shouted(name: str) -> str:
    return name.upper()


class ShoutedParcel(BaseModel):
    model_config = ConfigDict(alias_generator=shouted)
    tracking_code: str

`;

const NOT_RUN =
  "the model's alias generator, `shouted`, is a function suss doesn't run";

describe("a model whose keys a generator the project wrote decides", () => {
  it("leaves a client's read an error, at low confidence with the reason", async () => {
    const findings = await misreadsOf(
      "response_model=ShoutedParcel",
      ["TRACKING_CODE"],
      SHOUTED,
    );
    expect(
      findings.map(({ severity, confidence }) => ({ severity, confidence })),
    ).toEqual([
      {
        severity: "error",
        confidence: {
          level: "low",
          reasons: [
            `suss couldn't settle the name of a key in ShoutedParcel, which may be "TRACKING_CODE": ${NOT_RUN}`,
          ],
        },
      },
    ]);
  }, 120_000);

  it("keeps a read of a key that settled at high confidence", async () => {
    const findings = await misreadsOf("response_model=ParcelRead", [
      "tracking_code",
    ]);
    expect(findings.map(({ confidence }) => confidence)).toEqual([
      { level: "high", reasons: [] },
    ]);
  }, 120_000);

  it("leaves a document's required key an error, at low confidence with the reason", async () => {
    const findings = await violationsOf(
      "response_model=ShoutedParcel",
      { TRACKING_CODE: "string" },
      false,
      SHOUTED,
    );
    expect(
      findings.map(({ severity, confidence }) => ({ severity, confidence })),
    ).toEqual([
      {
        severity: "error",
        confidence: {
          level: "low",
          reasons: [
            `suss couldn't settle the name of a key in ShoutedParcel, which may be "TRACKING_CODE": ${NOT_RUN}`,
          ],
        },
      },
    ]);
  }, 120_000);
});
