import { describe, expect, it } from "vitest";

import { literals, shapeOf } from "./__fixtures__/typingShapes.js";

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
