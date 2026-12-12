import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { extractPythonProject, findPythonFiles } from "@suss/adapter-python";
import { CATCH_ENTRY_TEXT, readWrapperMetadata } from "@suss/behavioral-ir";

import { flaskRestxFramework } from "./index.js";

import type { Predicate, Transition, ValueRef } from "@suss/behavioral-ir";

let dir: string | undefined;

afterEach(() => {
  if (dir !== undefined) {
    fs.rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  }
});

/** What a resource method with this body responds with, each marked when a handler around it may stop it. */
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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-flask-raises-"));
  const indented = body
    .split("\n")
    .map((line) => `        ${line}`)
    .join("\n");
  fs.writeFileSync(
    path.join(dir, "main.py"),
    `
from flask import Flask, abort
from flask_restx import Api, Namespace, Resource
from werkzeug.exceptions import HTTPException, NotFound

app = Flask(__name__)
api = Api(app)
ns = Namespace("orders", path="/orders")
api.add_namespace(ns)


def find(order):
    if order == "gone":
        abort(404)
    return order


def refuse(order, status):
    if order == "gone":
        abort(status)
    return order


@ns.route("/<order>")
class Order(Resource):
    def get(self, order):
${indented}
`,
  );
  const { summaries } = await extractPythonProject({
    files: findPythonFiles(dir),
    packs: [flaskRestxFramework()],
    roots: [dir],
    workspaceRoot: dir,
  });
  const order = summaries.find((one) => one.identity.name === "Order.get");
  return [...(order?.transitions ?? [])];
}

const under = (listed: string, call = "find(order)") =>
  `try:\n    return ${call}\nexcept ${listed}:\n    return None, 409`;

describe("what a helper aborts with under a try in a flask-restx resource", () => {
  it.each([
    ["return find(order)", ["200", "404"]],
    [under("HTTPException"), ["200", "409"]],
    [under("NotFound"), ["200", "409"]],
    [under("Exception"), ["200", "409"]],
    [under("KeyError"), ["200", "409", "404"]],
    [
      under("NotFound", "refuse(order, code())"),
      ["200", "409", "response maybe"],
    ],
    [under("HTTPException", "refuse(order, code())"), ["200", "409"]],
  ])("reads %j", async (body, expected) => {
    expect(await responses(body)).toEqual(expected);
  });
});

describe("what a flask-restx resource aborts with under a try of its own", () => {
  const aborting = (status: number) =>
    `try:\n    if order == 'x':\n        abort(${status})\n    return order\nexcept NotFound:\n    return None, 409`;
  const order: ValueRef = { type: "input", inputRef: "order", path: [] };
  const isX: Predicate = {
    type: "comparison",
    left: order,
    op: "eq",
    right: { type: "literal", value: "x" },
  };
  const given: Predicate = {
    type: "truthinessCheck",
    subject: order,
    negated: false,
  };
  // Every handler also opens on the path where something else in the try
  // body raised, beside the path from each abort that goes into it.
  const caught: Predicate = {
    type: "opaque",
    sourceText: CATCH_ENTRY_TEXT,
    reason: "complexExpression",
  };

  it.each<[string, [string, Predicate[]][]]>([
    [
      aborting(404),
      [
        ["200", [{ type: "negation", operand: isX }]],
        ["409", [caught]],
        ["409", [isX]],
      ],
    ],
    [
      aborting(410),
      [
        ["410", [isX]],
        ["200", [{ type: "negation", operand: isX }]],
        ["409", [caught]],
      ],
    ],
    [
      "try:\n    return order or abort(404)\nexcept NotFound:\n    return None, 409",
      [
        ["200", [given]],
        ["409", [caught]],
        ["409", [{ type: "negation", operand: given }]],
      ],
    ],
  ])("reads %j", async (body, expected) => {
    expect(await outcomes(body)).toEqual(expected);
  });
});
