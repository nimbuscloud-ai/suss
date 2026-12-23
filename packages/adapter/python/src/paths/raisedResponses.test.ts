import { describe, expect, it } from "vitest";

import { anyOf, constructedFrom, returnedBy } from "@suss/recognize";

import { TEST_ROUTE_MODELS } from "../__fixtures__/modelLibrary.js";
import {
  handlerNamed,
  handlersOf,
  modelRoutePack,
  spelledOut,
} from "../__fixtures__/modelRoutes.js";

import type { TypeShape } from "@suss/behavioral-ir";

const pack = modelRoutePack({
  ...TEST_ROUTE_MODELS,
  responseConstructors: [
    { callee: "fastapi.Response", statusKeyword: "status_code" },
    {
      callee: "fastapi.responses.JSONResponse",
      statusKeyword: "status_code",
      bodyKeyword: "content",
      bodyArgument: 0,
    },
  ],
});

interface Sent {
  status: unknown;
  body: TypeShape | null;
}

/** The status and body of each response a route sends when its handler is these lines. */
async function sentBy(
  lines: readonly string[],
  decorator = "status_code=200",
): Promise<Sent[]> {
  const handlers = await handlersOf(
    {
      "main.py": `from fastapi import FastAPI, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel

app = FastAPI()


class Parcel(BaseModel):
    tracking_code: str


@app.get("/parcels", ${decorator})
def show():
${lines.map((line) => `    ${line}`).join("\n")}
`,
    },
    [pack],
  );
  const show = handlerNamed(handlers, "show");
  return show.transitions.flatMap(({ output }) =>
    output.type === "response"
      ? [
          {
            status: output.statusCode,
            body:
              output.body === null
                ? null
                : spelledOut(output.body, show.definitions ?? {}),
          },
        ]
      : [],
  );
}

const literal = (value: string | number): TypeShape => ({
  type: "literal",
  value,
});

const status = (value: number) => ({ type: "literal", value });

const MISSING: TypeShape = {
  type: "record",
  properties: { error: literal("missing") },
};

describe("the status a returned library response is sent with", () => {
  const ERRORS = constructedFrom({ from: ["errors"], named: ["Errors"] });
  const redirects = modelRoutePack({
    ...TEST_ROUTE_MODELS,
    responseClassKeyword: "response_class",
    responseStatusCalls: [
      {
        callee: "abort",
        on: anyOf(ERRORS, returnedBy("child", ERRORS)),
        statusArgument: 0,
        raises: true,
      },
    ],
    responseConstructors: [
      {
        callee: "fastapi.responses.JSONResponse",
        statusKeyword: "status_code",
        statusArgument: 1,
        defaultStatusCode: 200,
      },
      {
        callee: "fastapi.responses.RedirectResponse",
        statusKeyword: "status_code",
        statusArgument: 1,
        defaultStatusCode: 307,
      },
      {
        callee: "render",
        on: constructedFrom({ from: ["pages"], named: ["Pages"] }),
        statusKeyword: "status_code",
        statusOrders: [
          { text: 0, status: 2 },
          { text: 1, status: 3 },
        ],
        defaultStatusCode: 200,
      },
    ],
  });

  async function statusesOf(
    lines: readonly string[],
    decorator = "",
  ): Promise<unknown[]> {
    const handlers = await handlersOf(
      {
        "main.py": `from errors import Errors
from fastapi import FastAPI
from fastapi.responses import JSONResponse, RedirectResponse
from pages import Pages
from settings import page, values

app = FastAPI()
errors = Errors()
pages = Pages()


class Teapot(JSONResponse):
    def __init__(self, content):
        super().__init__(content, status_code=418)


class Open(JSONResponse):
    def __init__(self, content, **rest):
        super().__init__(content, **rest)


@app.get("/parcels"${decorator})
def show():
${lines.map((line) => `    ${line}`).join("\n")}
`,
      },
      [redirects],
    );
    return handlerNamed(handlers, "show").transitions.map(({ output }) =>
      output.type === "response" ? output.statusCode : output.type,
    );
  }

  it("reads the class's own default over the decorator's status, and the default of the decorator's class for a plain value", async () => {
    expect(
      await statusesOf(['return RedirectResponse("/x")'], ", status_code=201"),
    ).toEqual([status(307)]);
    expect(
      await statusesOf(['return "/x"'], ", response_class=RedirectResponse"),
    ).toEqual([status(307)]);
    expect(await statusesOf(['return "/x"'])).toEqual([status(200)]);
  });

  it("follows a project subclass to the library's constructor, and claims nothing when it spreads its keywords", async () => {
    expect(await statusesOf(["return Teapot({})"])).toEqual([status(418)]);
    expect(await statusesOf(["return Open({})"])).toEqual([null]);
    expect(await statusesOf(["return JSONResponse({}, **rest)"])).toEqual([
      null,
    ]);
  });

  it("claims a conditional's status only when both sides send the same", async () => {
    expect(
      await statusesOf([
        "return JSONResponse({}, 404) if a else RedirectResponse('/x', 404)",
      ]),
    ).toEqual([status(404)]);
    expect(
      await statusesOf(["return JSONResponse({}, 404) if a else {}"]),
    ).toEqual([null]);
  });

  it("ends the request at a method the pack lists, on an object from the origin it's listed with", async () => {
    for (const object of ["errors", 'errors.child("x")', "nested"]) {
      expect(
        await statusesOf([
          'nested = errors.child("y")',
          "if missing():",
          `    ${object}.abort(404)`,
          "return {}",
        ]),
      ).toEqual([status(404), status(200)]);
    }
    expect(
      await statusesOf(["if missing():", "    job.abort(404)", "return {}"]),
    ).toEqual([status(200)]);
  });

  it.each([
    ['pages.render("a.html", {}, 404)', 404],
    ['pages.render(request, "a.html", {}, 404)', 404],
    ['pages.render("a.html", {}, status_code=404)', 404],
    ['pages.render(request, "a.html", {}, status_code=404)', 404],
    ['pages.render("a.html", {})', 200],
    ['pages.render(request, "a.html", {})', 200],
    // `{}` can't be the text of the second order, so the first one applies.
    ["pages.render(page, {}, 404)", 404],
    ["pages.render(page, values)", 200],
  ])("picks the order of the arguments in %s", async (call, sent) => {
    expect(await statusesOf([`return ${call}`])).toEqual([status(sent)]);
  });

  it("claims no status when the arguments may be in either order", async () => {
    expect(
      await statusesOf(["return pages.render(page, values, 404)"]),
    ).toEqual([null]);
  });
});

describe("the body a returned library response sends", () => {
  it("reads the content a JSONResponse is given by keyword or by position", async () => {
    for (const line of [
      'return JSONResponse(status_code=404, content={"error": "missing"})',
      'return JSONResponse({"error": "missing"}, status_code=404)',
    ]) {
      expect([line, await sentBy([line])]).toEqual([
        line,
        [{ status: status(404), body: MISSING }],
      ]);
    }
  });

  it("reads the content through a local, and a response built before the return", async () => {
    expect(
      await sentBy([
        'body = {"error": "missing"}',
        "return JSONResponse(content=body, status_code=404)",
      ]),
    ).toEqual([{ status: status(404), body: MISSING }]);
    expect(
      await sentBy([
        'gone = JSONResponse(content={"error": "missing"}, status_code=404)',
        "return gone",
      ]),
    ).toEqual([{ status: status(404), body: MISSING }]);
  });

  it("claims no body for content it can't settle, or for a response the pack gives no body", async () => {
    expect(
      await sentBy([
        "if ready():",
        "    return JSONResponse(content=build(), status_code=404)",
        "return Response(status_code=204)",
      ]),
    ).toEqual([
      { status: status(404), body: null },
      { status: status(204), body: null },
    ]);
    expect(await sentBy(["return Response(status_code=204)"])).toEqual([
      { status: status(204), body: null },
    ]);
  });

  it("sends the response's own content on a route with a response model", async () => {
    const sent = await sentBy(
      [
        "if missing():",
        '    return JSONResponse(content={"error": "missing"}, status_code=404)',
        'return {"tracking_code": "a"}',
      ],
      "response_model=Parcel",
    );
    expect(sent.map(({ body }) => body)).toEqual([
      MISSING,
      { type: "record", properties: { tracking_code: { type: "text" } } },
    ]);
  });
});
