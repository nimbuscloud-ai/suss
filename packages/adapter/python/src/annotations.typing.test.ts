import { describe, expect, it } from "vitest";

import { literals, shapeOf } from "./__fixtures__/typingShapes.js";

import type { TypeShape } from "@suss/behavioral-ir";

const PARCEL_STATUS = `from enum import StrEnum
from typing import Literal, Optional

class ParcelStatus(StrEnum):
    waiting = "waiting"
    sent = "sent"`;

describe("a Literal annotation reads as the values it lists", () => {
  it("reads strings, numbers, bools and None as a union of them", async () => {
    expect(await shapeOf(PARCEL_STATUS, 'Literal["waiting", "sent"]')).toEqual(
      literals("waiting", "sent"),
    );
    expect(await shapeOf(PARCEL_STATUS, "Literal[1, -2, True, None]")).toEqual({
      type: "union",
      variants: [
        { type: "literal", value: 1 },
        { type: "literal", value: -2 },
        { type: "literal", value: true },
        { type: "null" },
      ],
    });
  });

  it("reads an enum member as the value it serializes to", async () => {
    expect(await shapeOf(PARCEL_STATUS, "Literal[ParcelStatus.sent]")).toEqual(
      literals("sent"),
    );
  });

  it("reads a Literal nested in another, behind an alias, or written through typing", async () => {
    expect(
      await shapeOf(PARCEL_STATUS, 'Literal[Literal["waiting"], "sent"]'),
    ).toEqual(literals("waiting", "sent"));
    expect(
      await shapeOf(
        `${PARCEL_STATUS}\n\nWaiting = Literal["waiting"]`,
        'Literal[Waiting, "sent"]',
      ),
    ).toEqual(literals("waiting", "sent"));
    expect(
      await shapeOf("import typing\n\nX = 1", 'typing.Literal["sent"]'),
    ).toEqual(literals("sent"));
  });

  it("reads Optional[Literal[...]] as the values or null", async () => {
    expect(
      await shapeOf(PARCEL_STATUS, 'Optional[Literal["waiting", "sent"]]'),
    ).toEqual({
      type: "union",
      variants: [literals("waiting", "sent"), { type: "null" }],
    });
  });

  it("reads a Literal with an argument Python does not allow there as unknown", async () => {
    expect(await shapeOf(PARCEL_STATUS, "Literal[1.5]")).toEqual({
      type: "unknown",
    });
  });
});

const optional = (shape: TypeShape): TypeShape => ({
  type: "union",
  variants: [shape, { type: "undefined" }],
});

const INTEGER: TypeShape = { type: "integer" };
const TEXT: TypeShape = { type: "text" };

describe("a TypedDict reads with the keys a value may leave out", () => {
  it("makes every key optional under total=False", async () => {
    expect(
      await shapeOf(
        `from typing import TypedDict

class ParcelSummary(TypedDict, total=False):
    id: int
    note: str`,
        "ParcelSummary",
      ),
    ).toEqual({
      type: "record",
      properties: { id: optional(INTEGER), note: optional(TEXT) },
    });
  });

  it("lets NotRequired and Required override the class's total, past Annotated and ReadOnly", async () => {
    expect(
      await shapeOf(
        `from typing import Annotated, NotRequired, TypedDict
from typing_extensions import ReadOnly

class ParcelSummary(TypedDict):
    id: int
    note: NotRequired[str]
    label: Annotated[NotRequired[str], "shown"]
    code: ReadOnly[NotRequired[str]]`,
        "ParcelSummary",
      ),
    ).toEqual({
      type: "record",
      properties: {
        id: INTEGER,
        note: optional(TEXT),
        label: optional(TEXT),
        code: optional(TEXT),
      },
    });
    expect(
      await shapeOf(
        `from typing import Required, TypedDict

class ParcelPatch(TypedDict, total=False):
    id: Required[int]
    note: str`,
        "ParcelPatch",
      ),
    ).toEqual({
      type: "record",
      properties: { id: INTEGER, note: optional(TEXT) },
    });
  });

  it("keeps each base's own total for the keys it declares", async () => {
    expect(
      await shapeOf(
        `from typing import TypedDict

class ParcelNotes(TypedDict, total=False):
    note: str

class ParcelRead(ParcelNotes):
    id: int`,
        "ParcelRead",
      ),
    ).toEqual({
      type: "record",
      properties: { note: optional(TEXT), id: INTEGER },
    });
    expect(
      await shapeOf(
        `from parcels import ParcelBase

class ParcelPatch(ParcelBase, total=False):
    note: str`,
        "ParcelPatch",
        {
          "parcels.py":
            "import typing_extensions\n\nclass ParcelBase(typing_extensions.TypedDict):\n    id: int\n",
        },
      ),
    ).toEqual({
      type: "record",
      properties: { id: INTEGER, note: optional(TEXT) },
    });
  });

  it("follows TypedDict through a project module that re-exports it", async () => {
    expect(
      await shapeOf(
        `from compat import TypedDict

class ParcelSummary(TypedDict, total=False):
    id: int`,
        "ParcelSummary",
        { "compat.py": "from typing_extensions import TypedDict\n" },
      ),
    ).toEqual({ type: "record", properties: { id: optional(INTEGER) } });
  });

  it("reads a project class called TypedDict as a plain record", async () => {
    expect(
      await shapeOf(
        `class TypedDict:
    pass

class ParcelSummary(TypedDict, total=False):
    id: int`,
        "ParcelSummary",
      ),
    ).toEqual({ type: "record", properties: { id: INTEGER } });
  });
});

describe("a tuple reads as an array of every type it lists", () => {
  it("reads tuple[int, str] as an array of either", async () => {
    expect(await shapeOf("X = 1", "tuple[int, str]")).toEqual({
      type: "array",
      items: { type: "union", variants: [INTEGER, TEXT] },
    });
  });

  it("reads tuple[int, ...] and a tuple of one type as an array of that type", async () => {
    expect(await shapeOf("X = 1", "tuple[int, ...]")).toEqual({
      type: "array",
      items: INTEGER,
    });
    expect(
      await shapeOf("from typing import Tuple", "Tuple[int, int]"),
    ).toEqual({ type: "array", items: INTEGER });
  });
});

describe("a NewType reads as the type it wraps", () => {
  it("reads a NewType declared in the file, in another module, or through typing", async () => {
    expect(
      await shapeOf(
        'from typing import NewType\n\nUserId = NewType("UserId", int)',
        "UserId",
      ),
    ).toEqual(INTEGER);
    expect(
      await shapeOf("from ids import UserId", "UserId", {
        "ids.py": 'import typing\n\nUserId = typing.NewType("UserId", int)\n',
      }),
    ).toEqual(INTEGER);
  });

  it("reads a NewType over a project class as that class", async () => {
    const shape = await shapeOf(
      `from typing import NewType
from pydantic import BaseModel

class Parcel(BaseModel):
    id: int

SealedParcel = NewType("SealedParcel", Parcel)`,
      "SealedParcel",
    );
    expect(shape).toEqual({ type: "record", properties: { id: INTEGER } });
  });
});
