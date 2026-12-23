/**
 * When a decorator has the library check a request before it calls the
 * function under it. The flask-restx pack's tests compare the same
 * reading with what flask-restx sends.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { constructedFrom } from "@suss/recognize";

import { flaskRestxTestPattern } from "./__fixtures__/flaskRestxPattern.js";
import { extractPythonProject, findPythonFiles } from "./project.js";

import type { PythonPack } from "./pack.js";

function library(...named: string[]): ReturnType<typeof constructedFrom> {
  return constructedFrom({ from: ["flask_restx"], named });
}

const checking: PythonPack = {
  name: "flask-restx",
  protocol: "http",
  discovery: [
    {
      ...flaskRestxTestPattern(),
      defaultStatusCode: 200,
      libraryExceptions: {
        "werkzeug.exceptions.BadRequest": { status: 400 },
      },
      checkingDecorators: [
        {
          method: "expect",
          on: library("Namespace"),
          keyword: "validate",
          checks: library("Model"),
          documents: library("Parser"),
          status: 400,
          raises: "werkzeug.exceptions.BadRequest",
        },
      ],
    },
  ],
};

let dir: string | undefined;

afterEach(() => {
  if (dir !== undefined) {
    fs.rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  }
});

/** Each status a method under these decorators sends, with the reason after one in doubt. */
async function statusesUnder(decorators: string): Promise<string[]> {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-checking-"));
  fs.writeFileSync(
    path.join(dir, "main.py"),
    `import os

from flask_restx import Model, Namespace, Parser, Resource

ns = Namespace("orders", path="/orders")
order = Model("Order", {})
parser = Parser()
orders = [order]
options = {"validate": True}


@ns.route("/")
class Orders(Resource):
    ${decorators}
    def post(self):
        return {"ok": True}
`,
  );
  const { summaries } = await extractPythonProject({
    files: findPythonFiles(dir),
    packs: [checking],
    roots: [dir],
    workspaceRoot: dir,
  });
  return (summaries[0]?.transitions ?? []).map(({ output, confidence }) => {
    const status =
      output.type === "response" && output.statusCode?.type === "literal"
        ? String(output.statusCode.value)
        : output.type;
    return confidence?.level === "low"
      ? `${status}: ${confidence.reason ?? ""}`
      : status;
  });
}

function doubted(unread: string): string {
  return `400: suss couldn't read \`${unread}\`, which decides whether \`expect\` checks the request`;
}

describe("a decorator that has the library check a request", () => {
  it.each([
    ["the setting is on", "@ns.expect(order, validate=True)"],
    [
      "one of the arguments is a model",
      "@ns.expect(parser, order, validate=1)",
    ],
    ["the model is alone in a list", "@ns.expect([order], validate=True)"],
    [
      "the outer of two turns it on",
      `@ns.expect(order, validate=True)
    @ns.expect(order)`,
    ],
  ])("adds the refusal when %s", async (_, decorators) => {
    expect(await statusesUnder(decorators)).toEqual(["400", "200"]);
  });

  it.each([
    ["the setting is off", "@ns.expect(order, validate=False)"],
    ["the decorator doesn't say", "@ns.expect(order)"],
    ["there is nothing to check against", "@ns.expect(validate=True)"],
    ["the argument is only documented", "@ns.expect(parser, validate=True)"],
    ["a list has two models", "@ns.expect([order, order], validate=True)"],
    [
      "the outer of two turns it off",
      `@ns.expect(order, validate=False)
    @ns.expect(order, validate=True)`,
    ],
    ["the decorator is another one", "@ns.doc(order, validate=True)"],
    ["the decorator isn't a call", "@staticmethod"],
  ])("adds nothing when %s", async (_, decorators) => {
    expect(await statusesUnder(decorators)).toEqual(["200"]);
  });

  it.each([
    ["the setting is computed", 'os.environ["CHECK"]', "order, validate="],
    ["the settings are unpacked", "validate", "order, **options"],
    ["an argument isn't followed", "load()", "load(), validate=True"],
    [
      "the arguments are unpacked",
      "ns.expect(*orders, validate=True)",
      "*orders, validate=True",
    ],
  ])("doubts the refusal when %s", async (_, unread, passed) => {
    const args = passed.endsWith("=") ? `${passed}${unread}` : passed;
    expect(await statusesUnder(`@ns.expect(${args})`)).toEqual([
      doubted(unread),
      "200",
    ]);
  });
});
