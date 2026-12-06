import { describe, expect, it } from "vitest";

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
