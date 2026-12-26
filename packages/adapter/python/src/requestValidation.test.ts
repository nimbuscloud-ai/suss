/**
 * Which declared inputs can fail a library's validation, under a pack
 * that states the checks. The FastAPI pack's tests compare the same rules
 * with what FastAPI does.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { readRefusedInputs } from "@suss/behavioral-ir";

import {
  fastapiTestRoutes,
  fastapiTestWrappers,
} from "./__fixtures__/fastapiPattern.js";
import { extractPythonProject, findPythonFiles } from "./project.js";

import type { PythonPack } from "./pack.js";

const validating: PythonPack = {
  name: "fastapi",
  protocol: "http",
  discovery: [
    {
      type: "decoratedFunctionRoute",
      importModule: ["fastapi"],
      routes: fastapiTestRoutes({ get: "GET" }),
      pathParamSyntax: "braces",
      annotatedClassIsRequestBody: true,
      injectedParameterCallees: ["Depends"],
      parameterSources: {
        Query: { role: "queryParams" },
        Body: { role: "requestBody" },
      },
      defaultStatusCode: 200,
      validationFailureStatus: 422,
      requestChecks: {
        constraintKeywords: ["max_length"],
        versionedConstraints: { max_items: "Version 1 enforces it" },
        defaultKeywords: ["default"],
        narrowTypes: ["checks.Email"],
        pathConverters: { int: ["integer"] },
        dependencyKeyword: "dependency",
        checkedDependencies: { "fastapi.security.LoginForm": "requestBody" },
        uncheckedDependencyModules: ["fastapi.security"],
      },
      wrappers: fastapiTestWrappers(),
    },
  ],
};

const SOURCE = [
  "import uuid",
  "from typing import Annotated, Any, Optional",
  "from fastapi import Body, Depends, FastAPI, Query",
  "from fastapi.security import Bearer, LoginForm",
  "from checks import Checked, Email, Other, outside",
  "",
  "app = FastAPI()",
  "bearer = Bearer()",
  "",
  "class Limits:",
  "    def __init__(self, limit: int = 10):",
  "        self.limit = limit",
  "",
  "class Settings:",
  "    limit: int = 10",
  "",
  "LimitsDep = Annotated[Limits, Depends()]",
  "",
  "def search(q: str = ''):",
  "    return q",
  "",
  "def looped(q=Depends(looped)):",
  "    return q",
  "",
  "def nested(q=Depends(lookup)):",
  "    return q",
  "",
  "def lookup(q: str):",
  "    return q",
  "",
];

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** The confidence of the route's 422, or null when it has none, and the gaps it reports. */
function refusalOf(signature: string, at = '"/orders"') {
  return refusalIn([
    `@app.get(${at})`,
    `def orders(${signature}):`,
    "    return {}",
  ]);
}

async function refusalIn(written: readonly string[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "validation-"));
  tempDirs.push(dir);
  fs.writeFileSync(
    path.join(dir, "main.py"),
    [...SOURCE, ...written, ""].join("\n"),
  );
  const { summaries } = await extractPythonProject({
    files: findPythonFiles(dir),
    roots: [dir],
    packs: [validating],
    workspaceRoot: dir,
  });
  const route = summaries.find(({ identity }) => identity.name === "orders");
  const refused = route?.transitions.find(
    ({ output }) =>
      output.type === "response" &&
      output.statusCode?.type === "literal" &&
      output.statusCode.value === 422,
  );
  return {
    refused:
      refused === undefined ? null : (refused.confidence?.reason ?? "certain"),
    gaps: route?.gaps.map((gap) => gap.description),
    inputs: refused === undefined ? undefined : readRefusedInputs(refused),
  };
}

describe("the response a library sends when an input doesn't validate", () => {
  it.each([
    ["id: str", '"/x/{id}"'],
    ["id: Any", '"/x/{id}"'],
    ["id: int", '"/x/{id:int}"'],
    ["id", '"/x/{id:int}"'],
    ["q: str = 'a'", undefined],
    ["q: Optional[str] = Query(None)", undefined],
    ["q: str = Query(default='a')", undefined],
    ["q: list[str] = Query([])", undefined],
    ["db=Depends(search)", undefined],
    ["db=Depends(looped)", undefined],
  ])(
    "is left out when every input takes any text: %s",
    async (signature, at) => {
      expect(await refusalOf(signature, at)).toEqual({
        refused: null,
        gaps: [],
      });
    },
  );

  it("leaves out the 422 and notes the unread dependency for a security bearer instance", async () => {
    expect(await refusalOf("token=Depends(bearer)")).toEqual({
      refused: null,
      gaps: [
        "The dependency bearer runs before this route's handler and may respond first. suss didn't read it, so any response it sends is missing from this summary",
      ],
    });
  });

  it.each([
    ["id: int", '"/x/{id}"'],
    ["id: uuid.UUID", '"/x/{id}"'],
    ["id: Email", '"/x/{id}"'],
    ["id: str", '"/x/{id:int}"'],
    ["q: str", undefined],
    ["q: str = Query(...)", undefined],
    ["q: str = Query('a', max_length=3)", undefined],
    ["q: Annotated[str, Checked(max_length=3)] = 'a'", undefined],
    ["q: dict = None", undefined],
    ["name: str = Body('a')", undefined],
    ["settings: Settings", undefined],
    ["q=Depends(nested)", undefined],
    ["limits: Limits = Depends()", undefined],
    ["limits: LimitsDep", undefined],
    ["form: LoginForm = Depends()", undefined],
  ])("is certain when one can be refused: %s", async (signature, at) => {
    expect((await refusalOf(signature, at)).refused).toBe("certain");
  });

  it.each([
    [
      "q: Other = 'a'",
      undefined,
      "The input `q` has a type suss couldn't read",
    ],
    [
      "q: Annotated[Settings, Query()] = None",
      undefined,
      "The input `q` has a type suss couldn't read",
    ],
    [
      "q: Annotated[str, Checked()] = 'a'",
      undefined,
      "The input `q` is checked by `Checked`, and suss doesn't know what that refuses",
    ],
    [
      "q: str = Query('a', **options)",
      undefined,
      "The input `q` is declared with keywords suss couldn't read",
    ],
    [
      "q: str = Query('a', max_items=3)",
      undefined,
      "The input `q` sets `max_items`. Version 1 enforces it. suss doesn't know which version runs",
    ],
    [
      "id: str",
      "build_path()",
      "The input `id` may be a query parameter the request can leave out, or a part of the path, which suss couldn't read",
    ],
  ])(
    "has low confidence and a reason when suss can't tell: %s",
    async (signature, at, why) => {
      expect((await refusalOf(signature, at)).refused).toBe(why);
    },
  );

  it.each([
    ["x=Depends(outside)", "outside"],
    ["x: Settings = Depends()", "Settings"],
    ["x=Depends()", "Depends()"],
  ])(
    "has low confidence when suss can't read a dependency: %s",
    async (signature, name) => {
      expect((await refusalOf(signature)).refused).toBe(
        `suss couldn't read which inputs the dependency \`${name}\` takes from the request`,
      );
    },
  );

  it("is certain when another input can be refused beside a dependency suss can't read", async () => {
    expect((await refusalOf("q: int, x=Depends(outside)")).refused).toBe(
      "certain",
    );
  });

  it.each([
    ["id: int", ["pathParams"]],
    ["id: int, q: str = 'a'", ["pathParams"]],
    ["id: int, db=Depends(search)", ["pathParams"]],
    ["id: str, q: int", ["queryParams"]],
    ["id: str, name: str = Body('a')", ["requestBody"]],
    ["id: int, q: int = 1", ["pathParams", "queryParams"]],
    ["id: int, name: str = Body('a')", ["pathParams", "requestBody"]],
    ["id: int, q=Depends(nested)", ["pathParams", "queryParams"]],
    ["id: int, form: LoginForm = Depends()", ["pathParams", "requestBody"]],
    ["id: Other", ["unread"]],
    ["id: int, q: Other = 'a'", ["pathParams", "unread"]],
    ["id: int, x=Depends(outside)", ["pathParams", "unread"]],
    [
      "id: int, x=Depends(outside), q=Depends(nested)",
      ["pathParams", "unread", "queryParams"],
    ],
  ])(
    "says which parts of the request can cause it, and that suss couldn't read one: %s",
    async (signature, inputs) => {
      expect((await refusalOf(signature, '"/x/{id}"')).inputs).toEqual(inputs);
    },
  );

  it("leaves self out of a class-based view, and has low confidence for what the class itself takes", async () => {
    const view = [
      "class Orders:",
      '    @app.get("/orders")',
      "    def orders(self, q: str = 'a'):",
      "        return {}",
    ];

    expect((await refusalIn(view)).refused).toBe(
      "suss couldn't read which inputs the dependency `Orders` takes from the request",
    );
  });
});
