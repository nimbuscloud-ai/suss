import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { extractPythonProject, findPythonFiles } from "@suss/adapter-python";
import { CATCH_ENTRY_TEXT, readWrapperMetadata } from "@suss/behavioral-ir";

import { fastapiFramework } from "./index.js";

import type { Predicate, Transition } from "@suss/behavioral-ir";

let dir: string | undefined;

afterEach(() => {
  if (dir !== undefined) {
    fs.rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  }
});

const SOURCES: Record<string, string> = {
  "app/__init__.py": "",
  "app/errors.py":
    "from fastapi import HTTPException\n\n\nclass Own(Exception):\n    pass\n\n\nAlias = HTTPException\nLISTED = (Own, HTTPException)\n",
  "app/again.py": "from fastapi import HTTPException\n",
  "app/helpers.py": `
from fastapi import HTTPException


def find(item):
    if item == "gone":
        raise HTTPException(404)
    return item


async def fetch(item):
    if item == "gone":
        raise HTTPException(404)
    return item


def find_or_none(item):
    try:
        return find(item)
    except HTTPException:
        return None


def find_again(item):
    try:
        return find(item)
    except Exception as error:
        if isinstance(error, HTTPException):
            raise
        return None
`,
};

/** What a route with this body responds with, each marked when a handler around it may stop it. */
async function responses(body: string): Promise<string[]> {
  return (await transitionsOf(body)).map(statusOf);
}

/** Each response, as in `responses`, beside the conditions on its path. */
async function outcomes(body: string): Promise<[string, Predicate[]][]> {
  return (await transitionsOf(body)).map((transition) => [
    statusOf(transition),
    transition.conditions,
  ]);
}

function statusOf(transition: Transition): string {
  const { output } = transition;
  const status =
    output.type === "response" && output.statusCode?.type === "literal"
      ? String(output.statusCode.value)
      : output.type;
  return readWrapperMetadata(transition)?.catchUncertain === true
    ? `${status} maybe`
    : status;
}

async function transitionsOf(body: string): Promise<Transition[]> {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-fastapi-raises-"));
  const indented = body
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n");
  const main = `
from fastapi import FastAPI, HTTPException

from app import again, errors
from app.errors import LISTED, Alias, Own
from app.helpers import fetch, find, find_again, find_or_none

app = FastAPI()


@app.get("/items")
async def view():
${indented}
`;
  for (const [relative, source] of Object.entries({
    ...SOURCES,
    "app/main.py": main,
  })) {
    const file = path.join(dir, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, source);
  }
  const { summaries } = await extractPythonProject({
    files: findPythonFiles(dir),
    packs: [fastapiFramework()],
    roots: [dir],
    workspaceRoot: dir,
  });
  const view = summaries.find((one) => one.identity.name === "view");
  return [...(view?.transitions ?? [])];
}

const under = (listed: string, call = "find(x)") =>
  `try:\n    return ${call}\nexcept ${listed}:\n    return None`;

describe("what a helper raises under a try in a FastAPI route", () => {
  it.each([
    ["return find(x)", ["200", "404"]],
    ["return find_or_none(x)", ["200"]],
    ["return find_again(x)", ["200", "404"]],
    [under("HTTPException"), ["200", "200"]],
    [under("Exception"), ["200", "200"]],
    [under("KeyError"), ["200", "200", "404"]],
    [under("Own"), ["200", "200", "404"]],
    [under("errors.Own"), ["200", "200", "404"]],
    [under("Alias"), ["200", "200"]],
    [under("errors.Alias"), ["200", "200"]],
    [under("LISTED"), ["200", "200"]],
    [under("errors.LISTED"), ["200", "200"]],
    [under("again.HTTPException"), ["200", "200"]],
    [under("request.error"), ["200", "200", "404 maybe"]],
    [under("HTTPException", "await fetch(x)"), ["200", "200"]],
    [under("HTTPException", "fetch(x)"), ["200", "200", "404"]],
    [under("HTTPException", "find_again(x)"), ["200", "200"]],
    [
      "try:\n    return find(x)\nexcept HTTPException:\n    raise",
      ["200", "404"],
    ],
    [
      "try:\n    return find(x)\nexcept HTTPException:\n    raise HTTPException(409)",
      ["200", "409"],
    ],
    [
      "try:\n    return find(x)\nexcept HTTPException as e:\n    if e.status_code == 404:\n        return None\n    raise",
      ["200", "200", "404 maybe"],
    ],
    [
      "try:\n    find(x)\nexcept HTTPException:\n    pass\nreturn find(y)",
      ["200", "200", "404"],
    ],
    [
      "err = None\ntry:\n    find(x)\nexcept HTTPException as e:\n    err = e\nif err:\n    raise err\nreturn None",
      ["throw", "throw", "200", "200", "404"],
    ],
    [
      "err = None\nfor one in x:\n    try:\n        find(one)\n    except HTTPException as e:\n        err = e\nif err is not None:\n    raise err\nreturn None",
      ["throw", "200", "404"],
    ],
    [
      "err = None\nfor one in x:\n    try:\n        find(one)\n    except HTTPException as e:\n        err = err or e\nif err is not None:\n    raise err\nreturn None",
      ["throw", "200", "404"],
    ],
    [
      "err = None\ntry:\n    find(x)\nexcept HTTPException as e:\n    err = e\nif x == 'quiet':\n    return None\nif err:\n    raise err\nreturn None",
      ["200", "200", "throw", "throw", "200", "200", "404 maybe"],
    ],
    [
      "err = None\ntry:\n    find(x)\nexcept HTTPException as e:\n    if x:\n        err = e\nif err:\n    raise err\nreturn None",
      ["throw", "throw", "200", "200", "404 maybe"],
    ],
    [under("(KeyError, *LISTED)"), ["200", "200"]],
  ])("reads %j", async (body, expected) => {
    expect(await responses(body)).toEqual(expected);
  });
});

describe("what a FastAPI route raises under a try of its own", () => {
  const raising = (listed: string, handler = "return None") =>
    `try:\n    if x:\n        raise HTTPException(404)\n    return x\nexcept ${listed}:\n    ${handler}`;
  const x: Predicate = {
    type: "truthinessCheck",
    subject: { type: "unresolved", sourceText: "x" },
    negated: false,
  };
  const notX: Predicate = { type: "negation", operand: x };
  // Every handler also opens on the path where something else in the try
  // body raised, beside the path from each raise that goes into it.
  const caught: Predicate = {
    type: "opaque",
    sourceText: CATCH_ENTRY_TEXT,
    reason: "complexExpression",
  };

  it.each<[string, [string, Predicate[]][]]>([
    [
      raising("HTTPException"),
      [
        ["200", [notX]],
        ["200", [caught]],
        ["200", [x]],
      ],
    ],
    [
      raising("Alias"),
      [
        ["200", [notX]],
        ["200", [caught]],
        ["200", [x]],
      ],
    ],
    [
      raising("KeyError"),
      [
        ["404", [x]],
        ["200", [notX]],
        ["200", [caught]],
      ],
    ],
    [
      raising("given()"),
      [
        ["404 maybe", [x]],
        ["200", [notX]],
        ["200", [caught]],
        ["200", [x]],
      ],
    ],
    [
      raising("HTTPException", "raise"),
      [
        ["404", [x]],
        ["200", [notX]],
      ],
    ],
    [
      raising("Exception", "raise HTTPException(500)"),
      [
        ["200", [notX]],
        ["500", [caught]],
        ["500", [x]],
      ],
    ],
  ])("reads %j", async (body, expected) => {
    expect(await outcomes(body)).toEqual(expected);
  });
});
