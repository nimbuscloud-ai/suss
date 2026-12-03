import { describe, expect, it } from "vitest";

import { readUnsettledKeys } from "@suss/behavioral-ir";

import { TEST_ROUTE_MODELS } from "./__fixtures__/modelLibrary.js";
import {
  handlerNamed,
  handlersOf,
  modelRoutePack,
  spelledOut,
} from "./__fixtures__/modelRoutes.js";

import type { TypeShape } from "@suss/behavioral-ir";

const TEXT: TypeShape = { type: "text" };

const SENT: TypeShape = {
  type: "record",
  properties: { trackingCode: TEXT, note: TEXT },
};

interface Sent {
  bodies: TypeShape[];
  reasons: string[];
}

/** What a route sends when its handler ends this way, and why any of it didn't settle. */
async function sentBy(
  lines: readonly string[],
  decorator = "response_model=Parcel",
  parameters = "",
  files: Record<string, string> = {},
): Promise<Sent> {
  const handlers = await handlersOf(
    {
      ...files,
      "main.py": `from typing import Any

from fastapi import FastAPI, Response
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel

from store import find, moved, redirect, typed_redirect

app = FastAPI()


class Parcel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel)
    tracking_code: str
    note: str = ""


@app.get("/parcels", ${decorator})
def show(${parameters}):
${lines.map((line) => `    ${line}`).join("\n")}
`,
      "store.py": `from fastapi import Response
from fastapi.responses import RedirectResponse


def find():
    return load()


def redirect():
    return RedirectResponse("/elsewhere")


def typed_redirect(to) -> Response:
    return build(to)


def moved(gone):
    if gone:
        return RedirectResponse("/elsewhere")
    return load()
`,
    },
    [modelRoutePack(TEST_ROUTE_MODELS)],
  );
  const show = handlerNamed(handlers, "show");
  const unsettled = readUnsettledKeys(show);
  return {
    bodies: show.transitions.flatMap(({ output }) =>
      output.type === "response" && output.body !== null
        ? [spelledOut(output.body, show.definitions ?? {})]
        : [],
    ),
    reasons: unsettled.map(({ reason }) => reason),
  };
}

const settled = (body: TypeShape): Sent => ({ bodies: [body], reasons: [] });

describe("a returned value is sent as the route's response model", () => {
  it("sends a local, a lookup's result and a returned dictionary through the model", async () => {
    expect(await sentBy(["parcel = find()", "return parcel"])).toEqual(
      settled(SENT),
    );
    expect(await sentBy(["parcel = load()", "return parcel"])).toEqual(
      settled(SENT),
    );
    expect(await sentBy(['return {"trackingCode": "a", "extra": 1}'])).toEqual(
      settled(SENT),
    );
    expect(await sentBy(['return {"trackingCode": "a", **more}'])).toEqual(
      settled(SENT),
    );
  });

  it("sends each item of a returned list, and each side of a union, through the model", async () => {
    const list = await sentBy(
      ['return [{"trackingCode": "a"}]'],
      "response_model=list[Parcel]",
    );
    expect(list).toEqual(settled({ type: "array", items: SENT }));
    const orNull = await sentBy(
      ["if gone():", "    return None", "return parcel"],
      "response_model=Parcel | None",
    );
    const nullable: TypeShape = {
      type: "union",
      variants: [SENT, { type: "null" }],
    };
    expect(orNull).toEqual({ bodies: [nullable, nullable], reasons: [] });
    const named = await sentBy(
      ['return {"a": {"trackingCode": "b"}}'],
      "response_model=dict[str, Parcel]",
    );
    expect(named).toEqual(settled({ type: "dictionary", values: SENT }));
  });

  it("keeps a body the handler writes when the route has no model the library reads", async () => {
    const written: TypeShape = {
      type: "record",
      properties: { state: { type: "literal", value: "ok" } },
    };
    for (const decorator of [
      "status_code=200",
      "response_model=None",
      "response_model=dict[str, str]",
    ]) {
      expect([
        decorator,
        await sentBy(['return {"state": "ok"}'], decorator),
      ]).toEqual([decorator, settled(written)]);
    }
  });

  it("sends a response as it is, however it was built", async () => {
    const name = (text: string) => settled({ type: "ref", name: text });
    expect(await sentBy(["gone = JSONResponse({})", "return gone"])).toEqual(
      name("gone"),
    );
    expect(await sentBy(["gone = redirect()", "return gone"])).toEqual(
      name("gone"),
    );
    expect(await sentBy(["gone = typed_redirect(1)", "return gone"])).toEqual(
      name("gone"),
    );
    expect(
      await sentBy(
        ["return response"],
        "response_model=Parcel",
        "response: Response",
      ),
    ).toEqual(name("response"));
  });

  it("reads a response past an await and parentheses, and stops at functions that call each other", async () => {
    expect(await sentBy(["gone = await (redirect())", "return gone"])).toEqual(
      settled({ type: "ref", name: "gone" }),
    );
    expect(
      await sentBy(
        ["from loops import first", "parcel = first()", "return parcel"],
        undefined,
        "",
        {
          "loops.py":
            "def first():\n    return second()\n\n\ndef second():\n    return first()\n",
        },
      ),
    ).toEqual(settled(SENT));
  });

  it("keeps what the handler writes, with the reason, when it may be a response", async () => {
    const { bodies, reasons } = await sentBy([
      "parcel = moved(1)",
      "return parcel",
    ]);
    expect(bodies).toEqual([{ type: "ref", name: "parcel" }]);
    expect(reasons).toEqual([expect.stringContaining("may be a response")]);
  });

  it("keeps what the handler writes, with the reason, when the model doesn't accept it", async () => {
    const cases: [string, string][] = [
      ['return {"tracking_code": "a"}', "response_model=Parcel"],
      ["return None", "response_model=Parcel"],
      ["return []", "response_model=Parcel"],
      ['return "gone"', "response_model=Parcel"],
      ['return {"trackingCode": {"a": 1}}', "response_model=Parcel"],
      ['return {"trackingCode": "a"}', "response_model=list[Parcel]"],
      ["return [1]", "response_model=list[Parcel]"],
      ["return [1]", "response_model=dict[str, Parcel]"],
    ];
    for (const [line, decorator] of cases) {
      const { reasons } = await sentBy([line], decorator);
      expect([line, decorator, reasons]).toEqual([
        line,
        decorator,
        [expect.stringContaining("doesn't accept")],
      ]);
    }
  });
});
