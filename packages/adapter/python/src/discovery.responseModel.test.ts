import { describe, expect, it } from "vitest";

import {
  handlerNamed,
  handlersOf,
  sentBody,
} from "./__fixtures__/modelRoutes.js";

import type { TypeShape } from "@suss/behavioral-ir";

const TEXT: TypeShape = { type: "text" };

const PARCEL: TypeShape = { type: "record", properties: { code: TEXT } };

const APP = `from typing import Optional, Union

from fastapi import FastAPI

app = FastAPI()


class Parcel:
    code: str


class Lost:
    reason: str

`;

/** What a route whose decorator says this response model sends. */
async function sentUnder(
  responseModel: string,
  returns = "",
): Promise<TypeShape | null> {
  const handlers = await handlersOf({
    "main.py": `${APP}
@app.get("/parcels", response_model=${responseModel})
def show()${returns}:
    pass
`,
  });
  return sentBody(handlerNamed(handlers, "show"));
}

describe("a response model is read as the type it is written as", () => {
  it("reads a class by its name", async () => {
    expect(await sentUnder("Parcel")).toEqual(PARCEL);
  });

  it("reads a list and a dictionary of a class", async () => {
    expect(await sentUnder("list[Parcel]")).toEqual({
      type: "array",
      items: PARCEL,
    });
    expect(await sentUnder("dict[str, Parcel]")).toEqual({
      type: "dictionary",
      values: PARCEL,
    });
  });

  it("reads Optional and the two ways of writing a union", async () => {
    const orNull: TypeShape = {
      type: "union",
      variants: [PARCEL, { type: "null" }],
    };
    expect(await sentUnder("Optional[Parcel]")).toEqual(orNull);
    expect(await sentUnder("Parcel | None")).toEqual(orNull);
    expect(await sentUnder("Union[Parcel, Lost]")).toEqual({
      type: "union",
      variants: [PARCEL, { type: "record", properties: { reason: TEXT } }],
    });
  });

  it("reads the alias a project gives a type", async () => {
    const handlers = await handlersOf({
      "main.py": `${APP}
Parcels = list[Parcel]


@app.get("/parcels", response_model=Parcels)
def show():
    pass
`,
    });
    expect(sentBody(handlerNamed(handlers, "show"))).toEqual({
      type: "array",
      items: PARCEL,
    });
  });

  it("reads the return annotation when the model is None, which turns it off", async () => {
    expect(await sentUnder("None", " -> Parcel")).toEqual(PARCEL);
  });

  it("takes Any as a body that is unknown, and doesn't mark the model unread", async () => {
    const handlers = await handlersOf({
      "main.py": `${APP}
from typing import Any


@app.get("/parcels", response_model=Any)
def show() -> Parcel:
    pass
`,
    });
    const show = handlerNamed(handlers, "show");
    expect(sentBody(show)).toEqual({ type: "unknown" });
    expect(show.gaps).toEqual([]);
  });

  it("reads the return annotation, and says why, when the model isn't a type it reads", async () => {
    const handlers = await handlersOf({
      "main.py": `${APP}
@app.get("/parcels", response_model=pick_model())
def show() -> Parcel:
    pass
`,
    });
    const show = handlerNamed(handlers, "show");
    expect(sentBody(show)).toEqual(PARCEL);
    expect(show.gaps.map((gap) => gap.description).join("\n")).toContain(
      "isn't a type suss reads",
    );
  });
});

describe("a route's types are read with the project's facts", () => {
  it("settles an enum member whose value is another module's constant", async () => {
    const handlers = await handlersOf({
      "labels.py": 'DELIVERED = "delivered"\n',
      "main.py": `from enum import Enum

from fastapi import FastAPI
from labels import DELIVERED

app = FastAPI()


class ParcelState(str, Enum):
    waiting = "waiting"
    delivered = DELIVERED


class Parcel:
    state: ParcelState


@app.get("/parcels")
def show() -> Parcel:
    pass
`,
    });
    expect(sentBody(handlerNamed(handlers, "show"))).toEqual({
      type: "record",
      properties: {
        state: {
          type: "union",
          variants: [
            { type: "literal", value: "waiting" },
            { type: "literal", value: "delivered" },
          ],
        },
      },
    });
  });
});
