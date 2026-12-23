/**
 * Which error handlers a route gets, by the object each is registered on,
 * and what each is recorded as catching. The packs' own tests compare the
 * statuses with what the running frameworks send.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { readWrapperMetadata } from "@suss/behavioral-ir";

import {
  fastapiTestRoutes,
  fastapiTestWrappers,
} from "./__fixtures__/fastapiPattern.js";
import {
  APP_HANDLER_DOUBT,
  flaskRestxTestRoutes,
  flaskRestxTestWrappers,
} from "./__fixtures__/flaskRestxPattern.js";
import { extractPythonProject, findPythonFiles } from "./project.js";

import type { BehavioralSummary, WrapperReference } from "@suss/behavioral-ir";
import type { PythonPack } from "./pack.js";

const STARLETTE_HTTP = "starlette.exceptions.HTTPException";
const WERKZEUG_HTTP = "werkzeug.exceptions.HTTPException";

const fastapi: PythonPack = {
  name: "fastapi",
  protocol: "http",
  discovery: [
    {
      type: "decoratedFunctionRoute",
      importModule: ["fastapi"],
      routes: fastapiTestRoutes(),
      pathParamSyntax: "braces",
      defaultStatusCode: 200,
      responseStatusCalls: [
        {
          callee: "fastapi.HTTPException",
          statusKeyword: "status_code",
          statusArgument: 0,
        },
      ],
      libraryExceptions: {
        [STARLETTE_HTTP]: { statusAttribute: "status_code" },
        "fastapi.HTTPException": { extends: STARLETTE_HTTP },
      },
      handledByLibrary: { classes: [STARLETTE_HTTP], turn: "nearestClass" },
      wrappers: fastapiTestWrappers(),
    },
  ],
};

const flaskRestx: PythonPack = {
  name: "flask-restx",
  protocol: "http",
  discovery: [
    {
      type: "decoratedClassRoute",
      importModule: ["flask_restx"],
      routes: flaskRestxTestRoutes(),
      pathParamSyntax: "flaskConverters",
      defaultStatusCode: 200,
      statusFromReturnedTuple: true,
      responseStatusCalls: [
        {
          callee: "flask.abort",
          statusArgument: 0,
          raisedClass: WERKZEUG_HTTP,
          raisesOnlyListed: {},
        },
      ],
      libraryExceptions: { [WERKZEUG_HTTP]: { statusAttribute: "code" } },
      handledByLibrary: { classes: [WERKZEUG_HTTP], turn: "beforeDefault" },
      wrappers: flaskRestxTestWrappers(),
    },
  ],
};

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function extracted(
  pack: PythonPack,
  files: Record<string, string>,
): Promise<BehavioralSummary[]> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-error-handlers-"));
  dirs.push(dir);
  for (const [name, source] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), source);
  }
  const { summaries } = await extractPythonProject({
    files: findPythonFiles(dir),
    packs: [pack],
    roots: [dir],
    projectRoot: dir,
    cacheDir: null,
  });
  return summaries;
}

function unitNamed(
  summaries: readonly BehavioralSummary[],
  name: string,
): BehavioralSummary {
  const found = summaries.find((one) => one.identity.name === name);
  expect(found, `no unit ${name}`).toBeDefined();
  return found as BehavioralSummary;
}

function handlersOf(
  summaries: readonly BehavioralSummary[],
  route: string,
): WrapperReference[] {
  const applied = readWrapperMetadata(unitNamed(summaries, route))?.applied;
  return (applied ?? []).filter((one) => one.onThrow === true);
}

/** Each handler the route lists, by name, with why it may not run or null. */
const listedOn = (
  summaries: readonly BehavioralSummary[],
  route: string,
): Record<string, string | null> =>
  Object.fromEntries(
    handlersOf(summaries, route).map((one) => [
      one.name,
      one.mayNotRun ?? null,
    ]),
  );

/** The statuses a route sends besides its own 200, each marked when suss isn't certain of it. */
const sentBy = (
  summaries: readonly BehavioralSummary[],
  route: string,
): string[] =>
  unitNamed(summaries, route).transitions.flatMap(({ output, confidence }) =>
    output.type === "response" &&
    output.statusCode?.type === "literal" &&
    output.statusCode.value !== 200
      ? [
          `${output.statusCode.value}${confidence?.level === "low" ? " low" : ""}`,
        ]
      : [],
  );

const fastapiHandler = (
  name: string,
  listed: string,
  status: number,
  on = "app",
): string => `
@${on}.exception_handler(${listed})
async def ${name}(request, error):
    raise HTTPException(status_code=${status})
`;

describe("the error handlers of a FastAPI app", () => {
  const appWith = (name: string, handlers: string, body = ""): string => `
from fastapi import FastAPI, HTTPException
from shared import router

app = FastAPI()
app.include_router(router)


@app.get("/${name}")
def ${name}():
    raise ValueError("x")

${handlers}
${body}`;
  const SHARED = `
from fastapi import APIRouter

router = APIRouter()
loose = APIRouter()


@router.get("/shared")
def shared():
    raise ValueError("x")


@loose.get("/loose")
def loose_route():
    raise ValueError("x")
`;

  it("reach the routes served from that app, and the ones two apps serve with a reason", async () => {
    const summaries = await extracted(fastapi, {
      "shared.py": SHARED,
      "orders.py": appWith("orders", fastapiHandler("bad", "ValueError", 411)),
      "stock.py": appWith("stock", fastapiHandler("worse", "ValueError", 412)),
    });
    expect(listedOn(summaries, "orders")).toEqual({ bad: null });
    expect(listedOn(summaries, "stock")).toEqual({ worse: null });
    const alsoWithout = (at: string) =>
      `this route is also served without this error handler, which is registered on the \`FastAPI\` at ${at}`;
    expect(listedOn(summaries, "shared")).toEqual({
      bad: alsoWithout("orders.py:5"),
      worse: alsoWithout("stock.py:5"),
    });
  });

  it("may reach a route no app is known to serve when the run has two apps, and do when it has one", async () => {
    const orders = appWith("orders", fastapiHandler("bad", "ValueError", 411));
    const two = await extracted(fastapi, {
      "shared.py": SHARED,
      "orders.py": orders,
      "stock.py": appWith("stock", ""),
    });
    expect(listedOn(two, "loose_route")).toEqual({
      bad: "suss couldn't tell whether this route is served through the `FastAPI` at orders.py:5, which this error handler is registered on",
    });
    const one = await extracted(fastapi, {
      "shared.py": SHARED,
      "orders.py": orders,
    });
    expect(listedOn(one, "loose_route")).toEqual({ bad: null });
  });

  it("keep the later of two for one class or one status, and count one function for each class it's registered for", async () => {
    const summaries = await extracted(fastapi, {
      "shared.py": SHARED,
      "orders.py": appWith(
        "orders",
        [
          fastapiHandler("first", "ValueError", 411),
          fastapiHandler("second", "ValueError", 412),
          fastapiHandler("first_404", "404", 413),
          fastapiHandler("second_404", "404", 414),
          fastapiHandler("for_409", "409", 415),
          "@app.exception_handler(KeyError)",
          fastapiHandler("both", "TypeError", 416).trim(),
        ].join("\n"),
      ),
    });
    expect(
      handlersOf(summaries, "orders").map((one) => [
        one.name,
        one.catches,
        one.catchesStatus?.status,
      ]),
    ).toEqual(
      expect.arrayContaining([
        ["second", ["builtins.ValueError"], undefined],
        ["second_404", [STARLETTE_HTTP], 404],
        ["for_409", [STARLETTE_HTTP], 409],
        ["both", ["builtins.KeyError"], undefined],
        ["both", ["builtins.TypeError"], undefined],
      ]),
    );
    expect(handlersOf(summaries, "orders")).toHaveLength(5);
  });

  it("read a status as nothing but a class suss can't place where the pack doesn't say what it means", async () => {
    const [pattern] = fastapi.discovery;
    const silent: PythonPack = {
      ...fastapi,
      discovery: [
        {
          ...pattern,
          wrappers: fastapiTestWrappers().map((form) =>
            form.type === "decoratedWrapper"
              ? { ...form, statusHandlers: undefined }
              : form,
          ),
        } as PythonPack["discovery"][number],
      ],
    };
    const summaries = await extracted(silent, {
      "shared.py": SHARED,
      "orders.py": appWith("orders", fastapiHandler("on_404", "404", 413)),
    });
    expect(handlersOf(summaries, "orders")).toMatchObject([
      { name: "on_404", catches: [], mayCatchAny: true },
    ]);
  });

  it("get an error of a class no pack lists by the class's path, and leave a gap for what a call to a function returns", async () => {
    const summaries = await extracted(fastapi, {
      "shared.py": SHARED,
      "orders.py": appWith(
        "orders",
        fastapiHandler("duplicate", "IntegrityError", 409),
        `
from sqlalchemy.exc import IntegrityError, wrap_error


@app.get("/direct")
def direct():
    raise IntegrityError("x", {}, None)


@app.get("/made")
def made():
    raise wrap_error("x")
`,
      ),
    });
    expect(unitNamed(summaries, "direct").gaps).toEqual([]);
    expect(
      unitNamed(summaries, "made").gaps.map((one) => one.description),
    ).toEqual([
      "suss couldn't tell which error is raised on line 29, so it doesn't know what status this route sends for it",
    ]);
  });
});

describe("the error handlers of a flask-restx API", () => {
  const APP = `
from flask import Flask
from flask_restx import Api, Namespace, Resource

app = Flask(__name__)
api = Api(app)
orders = Namespace("orders")
stock = Namespace("stock")
api.add_namespace(orders)
api.add_namespace(stock)


@orders.route("/")
class Orders(Resource):
    def get(self):
        raise ValueError("x")


@stock.route("/")
class Stock(Resource):
    def get(self):
        raise KeyError("x")
`;
  const on = (name: string, decorator: string, status: number): string => `

${decorator}
def ${name}(error):
    return {}, ${status}
`;

  it("include the ones a namespace registers, for the API's other namespaces too", async () => {
    const summaries = await extracted(flaskRestx, {
      "main.py":
        APP +
        on("from_api", "@api.errorhandler(ValueError)", 411) +
        on("from_orders", "@orders.errorhandler(ValueError)", 412) +
        on("lookup", "@orders.errorhandler(LookupError)", 413) +
        on("never", "@orders.errorhandler", 414),
    });
    expect(sentBy(summaries, "Orders.get")).toEqual(["412"]);
    expect(sentBy(summaries, "Stock.get")).toEqual(["413"]);
    expect(listedOn(summaries, "Stock.get")).toEqual({
      from_orders: null,
      lookup: null,
    });
  });

  it("come before the Flask app's own, which need a setting to run", async () => {
    const summaries = await extracted(flaskRestx, {
      "main.py":
        APP +
        on("from_app", "@app.errorhandler(LookupError)", 415) +
        on("from_api", "@api.errorhandler(ValueError)", 411),
    });
    expect(sentBy(summaries, "Orders.get")).toEqual(["411"]);
    expect(sentBy(summaries, "Stock.get")).toEqual(["415 low"]);
    expect(listedOn(summaries, "Stock.get")).toEqual({
      from_api: null,
      from_app: APP_HANDLER_DOUBT,
    });
  });
});
