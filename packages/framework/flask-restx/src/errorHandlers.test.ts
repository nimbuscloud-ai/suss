/**
 * Which response a resource sends for an error it raises, by the object
 * the error handlers are registered on. flask-restx 1.3.2 on Flask 3.1.3
 * sent each status here for the same app.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { extractPythonProject, findPythonFiles } from "@suss/adapter-python";
import { readWrapperMetadata } from "@suss/behavioral-ir";

import { flaskRestxFramework } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function extracted(source: string): Promise<BehavioralSummary[]> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-restx-handlers-"));
  dirs.push(dir);
  fs.writeFileSync(path.join(dir, "main.py"), source);
  const { summaries } = await extractPythonProject({
    files: findPythonFiles(dir),
    packs: [flaskRestxFramework()],
    roots: [dir],
    workspaceRoot: dir,
  });
  return summaries;
}

/** What the resource at a path sends, each status marked when suss isn't certain of it. */
function sentAt(
  summaries: readonly BehavioralSummary[],
  route: string,
): string[] {
  const found = summaries.find((one) => {
    const semantics = one.identity.boundaryBinding?.semantics;
    return semantics?.name === "rest" && semantics.path === route;
  });
  expect(found, `no route ${route}`).toBeDefined();
  return (found?.transitions ?? []).flatMap((transition) => {
    const { output, confidence } = transition;
    if (output.type !== "response" || output.statusCode?.type !== "literal") {
      return [];
    }
    const unsure =
      confidence?.level === "low" ||
      readWrapperMetadata(transition)?.catchUncertain === true;
    return [`${output.statusCode.value}${unsure ? " maybe" : ""}`];
  });
}

const RESOURCES = `
from flask import Flask, abort
from flask_restx import Api, Namespace, Resource
from werkzeug.exceptions import HTTPException

ERRORS = {"no_id": ValueError("x")}
app = Flask(__name__)
api = Api(app)
ns = Namespace("things", path="/things")
other = Namespace("others", path="/others")


@ns.route("/abort400")
class Abort400(Resource):
    def get(self):
        abort(400)


@ns.route("/value")
class Value(Resource):
    def get(self):
        raise ValueError("x")


@ns.route("/broken")
class Broken(Resource):
    def get(self):
        raise RuntimeError("x")


@ns.route("/held/<kind>")
class Held(Resource):
    def get(self, kind):
        raise ERRORS[kind]


@other.route("/value")
class OtherValue(Resource):
    def get(self):
        raise ValueError("x")


api.add_namespace(ns)
api.add_namespace(other)

`;

/** A function that sends this status, under the decorator that registers it. */
const handler = (status: number, decorator: string): string => `
${decorator}
def handler_${status}(error):
    return {"error": "x"}, ${status}

`;

const OWN = { abort400: ["400"], value: [], broken: [] };

interface Case {
  name: string;
  handlers: string;
  sent: Record<string, string[]>;
}

const CASES: Case[] = [
  { name: "no handler", handlers: "", sent: OWN },
  {
    name: "one for Exception on the API, which gets an HTTP error too",
    handlers: handler(511, "@api.errorhandler(Exception)"),
    sent: { abort400: ["511"], value: ["511"], broken: ["511"] },
  },
  {
    name: "one without a class on the API, which gets everything but an HTTP error",
    handlers: handler(512, "@api.errorhandler"),
    sent: { ...OWN, value: ["512"], broken: ["512"] },
  },
  {
    name: "two on the API, where the first registered that lists the class takes it",
    handlers:
      handler(511, "@api.errorhandler(Exception)") +
      handler(514, "@api.errorhandler(ValueError)"),
    sent: { abort400: ["511"], value: ["511"], broken: ["511"] },
  },
  {
    name: "one on another namespace of the API",
    handlers: handler(518, "@other.errorhandler(ValueError)"),
    sent: { ...OWN, value: ["518"] },
  },
  {
    name: "one on a namespace for the class the API has one for, which takes its place",
    handlers:
      handler(517, "@ns.errorhandler(ValueError)") +
      handler(514, "@api.errorhandler(ValueError)"),
    sent: { ...OWN, value: ["517"] },
  },
  {
    name: "one without a class on a namespace, which never runs",
    handlers: handler(519, "@ns.errorhandler"),
    sent: OWN,
  },
  {
    name: "one on the Flask app, which runs only under some settings and never for an HTTP error",
    handlers: handler(521, "@app.errorhandler(Exception)"),
    sent: { ...OWN, value: ["521 maybe"], broken: ["521 maybe"] },
  },
  {
    name: "one on the Flask app behind one on the API",
    handlers:
      handler(521, "@app.errorhandler(Exception)") +
      handler(514, "@api.errorhandler(ValueError)"),
    sent: { ...OWN, value: ["514"], broken: ["521 maybe"] },
  },
];

describe("what a flask-restx resource sends for an error it raises", () => {
  it.each(CASES)("with $name", async ({ handlers, sent }) => {
    const summaries = await extracted(RESOURCES + handlers);
    const said = Object.fromEntries(
      Object.keys(sent).map((route) => [
        route,
        sentAt(summaries, `/things/${route}`),
      ]),
    );
    expect(said).toEqual(sent);
  });

  it("leaves a gap for an error whose class suss can't tell", async () => {
    const summaries = await extracted(
      RESOURCES + handler(514, "@api.errorhandler(ValueError)"),
    );
    const held = summaries.find((one) => one.identity.name === "Held.get");
    expect(sentAt(summaries, "/things/held/{kind}")).toEqual([]);
    expect(held?.gaps.map((gap) => gap.description)).toEqual([
      "suss couldn't tell which error is raised on line 34, so it doesn't know what status this route sends for it",
    ]);
  });
});

describe("the error handlers of namespaces on two APIs", () => {
  const summaries = (): Promise<BehavioralSummary[]> =>
    extracted(`
from flask import Blueprint, Flask
from flask_restx import Api, Namespace, Resource

app = Flask(__name__)
one = Blueprint("one", __name__, url_prefix="/one")
two = Blueprint("two", __name__, url_prefix="/two")
first = Api(one)
second = Api(two)
both = Namespace("things", path="/things")
only_first = Namespace("extras", path="/extras")
made = second.namespace("made")


@both.route("/value")
class Value(Resource):
    def get(self):
        raise ValueError("x")


@both.route("/key")
class Key(Resource):
    def get(self):
        raise KeyError("x")


@only_first.route("/key")
class ExtraKey(Resource):
    def get(self):
        raise KeyError("x")


@made.route("/key")
class MadeKey(Resource):
    def get(self):
        raise KeyError("x")


@both.errorhandler(ValueError)
def of_both(error):
    return {"error": "x"}, 531


@only_first.errorhandler(KeyError)
def of_first(error):
    return {"error": "x"}, 532


first.add_namespace(both)
first.add_namespace(only_first)
second.add_namespace(both)
app.register_blueprint(one)
app.register_blueprint(two)
`);

  it("run for every route of each API the namespace is added to", async () => {
    const found = await summaries();
    expect(sentAt(found, "/one/things/value")).toEqual(["531"]);
    expect(sentAt(found, "/two/things/value")).toEqual(["531"]);
    expect(sentAt(found, "/one/extras/key")).toEqual(["532"]);
    expect(sentAt(found, "/two/made/key")).toEqual([]);
  });

  it("may run for a route only one of the APIs has the handler for", async () => {
    const found = await summaries();
    expect(sentAt(found, "/one/things/key")).toEqual(["532 maybe"]);
    expect(sentAt(found, "/two/things/key")).toEqual(["532 maybe"]);
  });
});
