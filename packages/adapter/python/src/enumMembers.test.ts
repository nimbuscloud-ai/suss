import { describe, expect, it } from "vitest";

import { literals, typingProject } from "./__fixtures__/typingShapes.js";

import type { TypeShape } from "@suss/behavioral-ir";

/** The shape `probe(value: <annotation>)` reads as, in a main.py that starts with `source`. */
async function shapeOf(
  source: string,
  annotation: string,
  files: Record<string, string> = {},
): Promise<TypeShape> {
  const project = await typingProject({
    ...files,
    "main.py": `${source}\n\ndef probe(value: ${annotation}):\n    pass\n`,
  });
  return project.probe().shape;
}

describe("an enum class reads as the values its members serialize to", () => {
  it("reads a StrEnum as its members' strings", async () => {
    const shape = await shapeOf(
      `from enum import StrEnum

class ParcelStatus(StrEnum):
    waiting = "waiting"
    sent = "sent"`,
      "ParcelStatus",
    );

    expect(shape).toEqual(literals("waiting", "sent"));
  });

  it("follows a project base in another file to the enum module", async () => {
    const shape = await shapeOf(
      `from statuses import BaseStatus

class Stage(BaseStatus):
    packed = "packed"
    shipped = "shipped"`,
      "Stage",
      {
        "statuses.py": `from enum import StrEnum

class BaseStatus(StrEnum):
    pass
`,
      },
    );

    expect(shape).toEqual(literals("packed", "shipped"));
  });

  it("reads a str mixin over Enum, written through the module too", async () => {
    expect(
      await shapeOf(
        `from enum import Enum

class Kind(str, Enum):
    box = "box"
    letter = "letter"`,
        "Kind",
      ),
    ).toEqual(literals("box", "letter"));
    expect(
      await shapeOf(
        `import enum

class Kind(str, enum.Enum):
    box = "box"`,
        "Kind",
      ),
    ).toEqual(literals("box"));
  });

  it("reads an IntEnum as its members' integers", async () => {
    const shape = await shapeOf(
      `from enum import IntEnum

class Priority(IntEnum):
    low = 1
    high = 2`,
      "Priority",
    );

    expect(shape).toEqual(literals(1, 2));
  });

  it("gives auto() the lower-cased name in a StrEnum and a count elsewhere", async () => {
    expect(
      await shapeOf(
        `from enum import StrEnum, auto

class Speed(StrEnum):
    FAST = auto()
    SLOW = auto()`,
        "Speed",
      ),
    ).toEqual(literals("fast", "slow"));
    expect(
      await shapeOf(
        `from enum import Enum, auto

class Step(Enum):
    first = auto()
    second = auto()
    tenth = 10
    eleventh = auto()`,
        "Step",
      ),
    ).toEqual(literals(1, 2, 10, 11));
    expect(
      await shapeOf(
        `from enum import Enum, auto

class Step(str, Enum):
    first = auto()
    second = auto()`,
        "Step",
      ),
    ).toEqual(literals("1", "2"));
  });

  it("reads a member set from another module's constant through the facts", async () => {
    const files = { "codes.py": 'SENT_CODE = "sent"\n' };
    const source = `from enum import Enum
from codes import SENT_CODE

class Delivery(str, Enum):
    waiting = "waiting"
    sent = SENT_CODE`;
    const project = await typingProject({
      ...files,
      "main.py": `${source}\n\ndef probe(value: Delivery):\n    pass\n`,
    });

    expect(project.probe().shape).toEqual(literals("waiting", "sent"));
    expect(project.probe({ facts: false }).shape).toEqual({ type: "text" });
  });

  it("widens to the mixin's type, or to unknown, when a member's value does not settle", async () => {
    expect(
      await shapeOf(
        `from enum import Enum

def computed():
    return input()

class Delivery(str, Enum):
    waiting = "waiting"
    other = computed()`,
        "Delivery",
      ),
    ).toEqual({ type: "text" });
    expect(
      await shapeOf(
        `from enum import Enum

class Delivery(Enum):
    waiting = "waiting"
    other = computed()`,
        "Delivery",
      ),
    ).toEqual({ type: "unknown" });
  });

  it("reads a Flag and an IntFlag as an integer, since a value can combine members", async () => {
    expect(
      await shapeOf(
        `from enum import Flag, auto

class Access(Flag):
    read = auto()
    write = auto()`,
        "Access",
      ),
    ).toEqual({ type: "integer" });
    expect(
      await shapeOf(
        `from enum import IntFlag

class Access(IntFlag):
    read = 1
    write = 2`,
        "Access",
      ),
    ).toEqual({ type: "integer" });
  });

  it("reads a project class called Enum as a record, the same as before", async () => {
    expect(
      await shapeOf(
        `class Enum:
    pass

class Shade(Enum):
    light = "light"`,
        "Shade",
      ),
    ).toEqual({ type: "record", properties: {} });
    expect(
      await shapeOf(
        `from lookalike import Enum

class Shade(Enum):
    light = "light"`,
        "Shade",
        { "lookalike.py": "class Enum:\n    pass\n" },
      ),
    ).toEqual({ type: "record", properties: {} });
  });

  it("leaves out the names Python does not make members", async () => {
    const shape = await shapeOf(
      `from enum import Enum, member, nonmember

def helper(value):
    return value

class Size(str, Enum):
    """The sizes a parcel comes in."""

    _ignore_ = ["scratch"]
    _order_ = "small large"
    __slots__ = ()
    __hidden = "hidden"
    scratch = "scratch"
    limit: int
    small = "small"
    large = "large"
    biggest = large
    wrapped = member("wrapped")
    skipped = nonmember("skipped")
    label = property(lambda self: self.value)
    shout = staticmethod(helper)
    lower = lambda self: self.value

    def describe(self):
        return self.value

    class Meta:
        kind = "meta"`,
      "Size",
    );

    expect(shape).toEqual(literals("small", "large", "wrapped"));
  });

  it("widens when the body does not settle which names are members or what they are", async () => {
    const widened = [
      `class Kind(str, Enum):
    if READY:
        box = "box"`,
      `class Kind(str, Enum):
    box, letter = "box", "letter"`,
      `class Kind(str, Enum):
    box = "box"

    def __new__(cls, value):
        member = str.__new__(cls, value.upper())
        member._value_ = value.upper()
        return member`,
      `class Kind(str, Enum):
    def _generate_next_value_(name, start, count, last_values):
        return name.upper()

    box = auto()`,
      `class Kind(str, Enum):
    pass`,
    ];
    for (const body of widened) {
      expect(
        await shapeOf(`from enum import Enum, auto\n\n${body}`, "Kind"),
        body,
      ).toEqual({ type: "text" });
    }
  });

  it("files the enum in the definitions table where a model's field refers to it", async () => {
    const project = await typingProject({
      "main.py": `from enum import StrEnum
from pydantic import BaseModel

class ParcelStatus(StrEnum):
    waiting = "waiting"
    sent = "sent"

class ParcelRead(BaseModel):
    id: int
    status: ParcelStatus

def probe(value: ParcelRead):
    pass
`,
    });
    const read = project.probe();

    expect(read.shape).toEqual({
      type: "record",
      properties: {
        id: { type: "integer" },
        status: expect.objectContaining({ type: "ref", name: "ParcelStatus" }),
      },
    });
    expect(read.definitions.ParcelStatus).toEqual(literals("waiting", "sent"));
  });
});
