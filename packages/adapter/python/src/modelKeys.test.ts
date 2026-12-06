import { describe, expect, it } from "vitest";

import { readUnsettledKeys } from "@suss/behavioral-ir";
import { bodyShapesMatch } from "@suss/ir-core";

import { TEST_ROUTE_MODELS } from "./__fixtures__/modelLibrary.js";
import {
  handlerNamed,
  handlersOf,
  modelRoutePack,
  sentBody,
  spelledOut,
} from "./__fixtures__/modelRoutes.js";

import type {
  BehavioralSummary,
  TypeShape,
  UnsettledKey,
} from "@suss/behavioral-ir";
import type { DecoratedFunctionRoute, PythonPack } from "./pack.js";

const TEXT: TypeShape = { type: "text" };
const INTEGER: TypeShape = { type: "integer" };
const BOOLEAN: TypeShape = { type: "boolean" };
const UNKNOWN: TypeShape = { type: "unknown" };
const TEXT_OR_NULL: TypeShape = {
  type: "union",
  variants: [TEXT, { type: "null" }],
};

const optional = (shape: TypeShape): TypeShape => ({
  type: "union",
  variants: [
    ...(shape.type === "union" ? shape.variants : [shape]),
    { type: "undefined" },
  ],
});

const record = (properties: Record<string, TypeShape>): TypeShape => ({
  type: "record",
  properties,
});

const IMPORTS = `from typing import Annotated, Any, Optional

from fastapi import Depends, FastAPI, Response
from pydantic import (
    AliasChoices,
    AliasGenerator,
    AliasPath,
    BaseModel,
    ConfigDict,
    Field,
    PlainSerializer,
    RootModel,
    computed_field,
    field_serializer,
    model_serializer,
)
from pydantic.alias_generators import to_camel, to_pascal

app = FastAPI()

`;

interface RouteRead {
  request: TypeShape | null;
  response: TypeShape | null;
  /** What didn't settle, as the class and direction, the key and the reason. */
  unsettled: UnsettledKey[];
  handler: BehavioralSummary;
}

interface RouteSource {
  /** The decorator's keywords after the path. */
  options?: string;
  /** The class the route takes as its body and returns. */
  model?: string;
  files?: Record<string, string>;
  packs?: readonly PythonPack[];
  imports?: string;
}

const withModels = (added: Partial<DecoratedFunctionRoute> = {}): PythonPack =>
  modelRoutePack({ ...TEST_ROUTE_MODELS, ...added });

/** What a route that takes `Parcel` and responds with it reads as. */
async function readRoute(
  models: string,
  source: RouteSource = {},
): Promise<RouteRead> {
  const { model = "Parcel", options = `response_model=${model}` } = source;
  const handlers = await handlersOf(
    {
      ...source.files,
      "main.py": `${source.imports ?? IMPORTS}
${models}

@app.post("/parcels", ${options})
def save(parcel: Parcel):
    pass
`,
    },
    source.packs ?? [withModels()],
  );
  const handler = handlerNamed(handlers, "save");
  const definitions = handler.definitions ?? {};
  const request = Object.keys(definitions).find(
    (key) => key.startsWith("Parcel@") && key.endsWith(":request"),
  );
  return {
    request:
      request === undefined
        ? null
        : spelledOut(
            { type: "ref", name: "Parcel", def: request },
            definitions,
          ),
    response: sentBody(handler),
    unsettled: readUnsettledKeys(handler),
    handler,
  };
}

const reasonsOf = (read: RouteRead, direction: string): UnsettledKey[] =>
  read.unsettled.filter((each) => each.definition?.includes(`:${direction}`));

const APP_MODEL = `class AppModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)

`;

const PARCEL = `${APP_MODEL}
class Parcel(AppModel):
    tracking_code: str
    courier_name: str | None = Field(default=None, serialization_alias="courier")
    internal_note: str = Field(exclude=True)

    @computed_field
    @property
    def is_late(self) -> bool:
        return False
`;

describe("a model has the keys its response is sent with", () => {
  it("uses the serialization alias, then the generator, with computed and without excluded fields", async () => {
    const read = await readRoute(PARCEL);
    expect(read.response).toEqual(
      record({ trackingCode: TEXT, courier: TEXT_OR_NULL, isLate: BOOLEAN }),
    );
    expect(read.unsettled).toEqual([]);
  });

  it("uses the attribute names when the route turns aliases off", async () => {
    const read = await readRoute(PARCEL, {
      options: "response_model=Parcel, response_model_by_alias=False",
    });
    expect(read.response).toEqual(
      record({
        tracking_code: TEXT,
        courier_name: TEXT_OR_NULL,
        is_late: BOOLEAN,
      }),
    );
  });

  it("makes a key that would be null optional, and never null, when the route leaves nulls out", async () => {
    const read = await readRoute(PARCEL, {
      options: "response_model=Parcel, response_model_exclude_none=True",
    });
    expect(read.response).toEqual(
      record({ trackingCode: TEXT, courier: optional(TEXT), isLate: BOOLEAN }),
    );
  });

  it("makes a key with a default optional when the route leaves unset or default values out", async () => {
    for (const keyword of ["unset", "defaults"]) {
      const read = await readRoute(PARCEL, {
        options: `response_model=Parcel, response_model_exclude_${keyword}=True`,
      });
      expect(read.response).toEqual(
        record({
          trackingCode: TEXT,
          courier: optional(TEXT_OR_NULL),
          isLate: BOOLEAN,
        }),
      );
    }
  });

  it("drops the attributes a route leaves out, and keeps those it lists", async () => {
    const without = await readRoute(PARCEL, {
      options: 'response_model=Parcel, response_model_exclude={"courier_name"}',
    });
    expect(without.response).toEqual(
      record({ trackingCode: TEXT, isLate: BOOLEAN }),
    );
    const only = await readRoute(
      `KEPT = {"tracking_code": True, "is_late": ...}\n${PARCEL}`,
      { options: "response_model=Parcel, response_model_include=KEPT" },
    );
    expect(only.response).toEqual(
      record({ trackingCode: TEXT, isLate: BOOLEAN }),
    );
  });

  it("drops attributes of a field's value, from the route and from the field", async () => {
    const models = `${APP_MODEL}
class Courier(AppModel):
    full_name: str
    phone_number: str
    home_depot: str


class Parcel(AppModel):
    courier: Courier = Field(exclude={"home_depot"})
    backup: list[Courier]
`;
    const read = await readRoute(models, {
      options:
        'response_model=Parcel, response_model_exclude={"courier": {"phone_number"}, "backup": {"__all__": {"phone_number"}}}',
    });
    expect(read.response).toEqual(
      record({
        courier: record({ fullName: TEXT, homeDepot: TEXT }),
        backup: {
          type: "array",
          items: record({ fullName: TEXT, homeDepot: TEXT }),
        },
      }),
    );
  });

  it("reads the model in its return annotation the same way", async () => {
    const handlers = await handlersOf(
      {
        "main.py": `${IMPORTS}
${PARCEL}

@app.get("/parcels")
def show() -> Parcel:
    pass
`,
      },
      [withModels()],
    );
    expect(sentBody(handlerNamed(handlers, "show"))).toEqual(
      record({ trackingCode: TEXT, courier: TEXT_OR_NULL, isLate: BOOLEAN }),
    );
  });

  it("leaves the route's options out when the route turns its model off", async () => {
    const handlers = await handlersOf(
      {
        "main.py": `${IMPORTS}
${PARCEL}

@app.get("/parcels", response_model=None, response_model_by_alias=False)
def show() -> Parcel:
    pass
`,
      },
      [withModels()],
    );
    expect(sentBody(handlerNamed(handlers, "show"))).toEqual(
      record({ trackingCode: TEXT, courier: TEXT_OR_NULL, isLate: BOOLEAN }),
    );
  });

  it("reads a model inside a list, a union and another model", async () => {
    const read = await readRoute(
      `${PARCEL}

class Shipment(AppModel):
    all_parcels: list[Parcel]
    last_parcel: Parcel | None
`,
      { options: "response_model=dict[str, Shipment]" },
    );
    const sent = record({
      trackingCode: TEXT,
      courier: TEXT_OR_NULL,
      isLate: BOOLEAN,
    });
    expect(read.response).toEqual({
      type: "dictionary",
      values: record({
        allParcels: { type: "array", items: sent },
        lastParcel: { type: "union", variants: [sent, { type: "null" }] },
      }),
    });
  });

  it("leaves a key out that a function the field is passed decides", async () => {
    const read = await readRoute(`
class Parcel(BaseModel):
    code: str = Field(exclude_if=lambda value: value == "")
`);
    expect(read.response).toEqual(record({ code: optional(TEXT) }));
  });

  it("uses the model's own setting when the library leaves aliases to it", async () => {
    const asked = withModels({
      responseModelOptions: { sentAsWritten: [], byAlias: { keyword: "by" } },
    });
    const model = (setting: string) => `
class Parcel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel${setting})
    tracking_code: str
`;
    const plain = await readRoute(model(""), { packs: [asked] });
    expect(plain.response).toEqual(record({ tracking_code: TEXT }));
    const aliased = await readRoute(model(", serialize_by_alias=True"), {
      packs: [asked],
    });
    expect(aliased.response).toEqual(record({ trackingCode: TEXT }));
  });
});

describe("a model has the keys its request may use", () => {
  it("accepts the alias or the name, has excluded fields and leaves out computed ones", async () => {
    const read = await readRoute(PARCEL);
    expect(read.request).toEqual({
      ...record({
        trackingCode: optional(TEXT),
        tracking_code: optional(TEXT),
        courierName: optional(TEXT_OR_NULL),
        courier_name: optional(TEXT_OR_NULL),
        internalNote: optional(TEXT),
        internal_note: optional(TEXT),
      }),
      requiredAnyOf: [
        { keys: ["trackingCode", "tracking_code"] },
        { keys: ["internalNote", "internal_note"] },
      ],
    });
  });

  it("accepts only the alias when the model doesn't accept names, and requires a field without a default", async () => {
    const read = await readRoute(`
class Parcel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel)
    tracking_code: str
    weight_grams: int = 5
    made_by: str = Field(default_factory=str)
    sent_to: str = Field(...)
`);
    expect(read.request).toEqual(
      record({
        trackingCode: TEXT,
        weightGrams: optional(INTEGER),
        madeBy: optional(TEXT),
        sentTo: TEXT,
      }),
    );
  });

  it("accepts only the name when the model says aliases aren't used", async () => {
    const read = await readRoute(`
class Parcel(BaseModel):
    model_config = ConfigDict(
        alias_generator=to_camel, populate_by_name=True, validate_by_alias=False
    )
    tracking_code: str
`);
    expect(read.request).toEqual(record({ tracking_code: TEXT }));
  });

  it("accepts any of the keys a field lists", async () => {
    const read = await readRoute(`
class Parcel(BaseModel):
    tracking_code: str = Field(validation_alias=AliasChoices("code", "tracking"))
`);
    expect(read.request).toEqual({
      ...record({ code: optional(TEXT), tracking: optional(TEXT) }),
      requiredAnyOf: [{ keys: ["code", "tracking"] }],
    });
    expect(read.response).toEqual(record({ tracking_code: TEXT }));
  });

  it("lists no set of keys for a field with a default, or for a model that accepts one key", async () => {
    const withDefault = await readRoute(`${APP_MODEL}
class Parcel(AppModel):
    tracking_code: str = "none"
`);
    const oneKey = await readRoute(`
class Parcel(BaseModel):
    tracking_code: str
`);
    expect(withDefault.request).toStrictEqual(
      record({ trackingCode: optional(TEXT), tracking_code: optional(TEXT) }),
    );
    expect(oneKey.request).toStrictEqual(record({ tracking_code: TEXT }));
  });

  it("finds a request that sends neither key, and passes one that sends either", async () => {
    const { request } = await readRoute(PARCEL);
    const sends = (body: Record<string, TypeShape>) =>
      bodyShapesMatch(record(body), request as TypeShape);
    expect(sends({ internalNote: TEXT })).toBe("nomatch");
    expect(sends({ trackingCode: TEXT, internalNote: TEXT })).toBe("match");
    expect(sends({ tracking_code: TEXT, internal_note: TEXT })).toBe("match");
  });

  it("reads an injected parameter's model as its attributes", async () => {
    const handlers = await handlersOf(
      {
        "main.py": `${IMPORTS}
${PARCEL}

def current() -> Parcel:
    pass

@app.get("/parcels")
def show(parcel: Parcel = Depends(current)):
    pass
`,
      },
      [withModels()],
    );
    const { definitions } = handlerNamed(handlers, "show");
    expect(Object.keys(definitions ?? {})).toEqual([
      expect.stringMatching(/^Parcel@[0-9a-f]+$/),
    ]);
  });
});

describe("which alias a field has", () => {
  it("follows alias_priority and a generator for each direction", async () => {
    const read = await readRoute(`
class Parcel(BaseModel):
    model_config = ConfigDict(
        alias_generator=AliasGenerator(
            validation_alias=to_camel, serialization_alias=to_pascal
        )
    )
    tracking_code: str
    low_one: str = Field(alias="low", alias_priority=1)
    high_one: str = Field(alias="high")
    sent_one: str = Field(serialization_alias="sent")
`);
    expect(read.request).toEqual(
      record({ trackingCode: TEXT, lowOne: TEXT, high: TEXT, sentOne: TEXT }),
    );
    expect(read.response).toEqual(
      record({ TrackingCode: TEXT, LowOne: TEXT, high: TEXT, sent: TEXT }),
    );
  });

  it("falls back to the name in the direction a generator doesn't cover", async () => {
    const read = await readRoute(`
class Parcel(BaseModel):
    model_config = ConfigDict(
        alias_generator=AliasGenerator(serialization_alias=to_pascal)
    )
    tracking_code: str
`);
    expect(read.request).toEqual(record({ tracking_code: TEXT }));
    expect(read.response).toEqual(record({ TrackingCode: TEXT }));
  });

  it("reads a field's settings from Annotated, under those it is assigned", async () => {
    const read = await readRoute(`
Code = Annotated[str, Field(alias="codeAlias")]


class Parcel(BaseModel):
    code: Code
    label: Annotated[str, Field(alias="first")] = Field(serialization_alias="second")
`);
    expect(read.request).toEqual(record({ codeAlias: TEXT, first: TEXT }));
    expect(read.response).toEqual(record({ codeAlias: TEXT, second: TEXT }));
  });

  it("reads a computed field's alias and type", async () => {
    const read = await readRoute(`
class Parcel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel)

    @computed_field(alias="LATE", return_type=bool)
    @property
    def is_late(self):
        return True

    @computed_field
    @property
    def days_out(self):
        return 2
`);
    expect(read.response).toEqual(record({ LATE: BOOLEAN, daysOut: UNKNOWN }));
  });

  it("follows a project function that returns the field's settings", async () => {
    const read = await readRoute(`
def coded(default=None):
    return Field(default, alias="codeAlias")


class Parcel(BaseModel):
    code: str = coded()
    made: str = str("now")
`);
    expect(read.response).toEqual(record({ codeAlias: TEXT, made: TEXT }));
  });

  it("reads settings out of a dictionary a function returns, and passes over one that is None", async () => {
    const read = await readRoute(`
def shared():
    return {"alias": "sharedAlias"}


class Parcel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel)
    code_one: str = Field(**shared())
    code_two: str = Field(alias="twoAlias", alias_priority=None)
    code_three: str = Field(alias=None, alias_priority=None)
`);
    expect(read.response).toEqual(
      record({ sharedAlias: TEXT, twoAlias: TEXT, codeThree: TEXT }),
    );
    expect(read.unsettled).toEqual([]);
  });

  it("uses the generators pyhumps ships", async () => {
    const read = await readRoute(
      `
class Parcel(BaseModel):
    model_config = ConfigDict(alias_generator=camelize)
    APIResponse: str
    jack_in_the_box: str
`,
      { imports: `from humps.main import camelize\n${IMPORTS}` },
    );
    expect(read.response).toEqual(
      record({ APIResponse: TEXT, jackInTheBox: TEXT }),
    );
  });
});

describe("where a model's settings come from", () => {
  it("inherits them, with a later base over an earlier one and the class over both", async () => {
    const models = (bases: string) => `
class Camel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel)


class Pascal(BaseModel):
    model_config = ConfigDict(alias_generator=to_pascal)


class Parcel(${bases}):
    tracking_code: str
`;
    const pascal = await readRoute(models("Camel, Pascal"));
    expect(pascal.response).toEqual(record({ TrackingCode: TEXT }));
    const camel = await readRoute(models("Pascal, Camel"));
    expect(camel.response).toEqual(record({ trackingCode: TEXT }));
    const keyword = await readRoute(
      models("Pascal, Camel, alias_generator=to_pascal"),
    );
    expect(keyword.response).toEqual(record({ TrackingCode: TEXT }));
  });

  it("reads them through a constant, a splat, a merge and a dictionary", async () => {
    const written = [
      "SHARED",
      "ConfigDict(**SHARED)",
      '{**SHARED, "populate_by_name": False}',
      "SHARED | ConfigDict(populate_by_name=False)",
      "Base.model_config",
      "ConfigDict(**Base.model_config)",
      "dict(alias_generator=to_camel)",
    ];
    for (const config of written) {
      const read = await readRoute(`
SHARED = ConfigDict(alias_generator=to_camel)


class Base(BaseModel):
    model_config = SHARED


class Parcel(BaseModel):
    model_config = ${config}
    tracking_code: str
`);
      expect([config, read.response]).toEqual([
        config,
        record({ trackingCode: TEXT }),
      ]);
    }
  });

  it("reads a generator a project module re-exports", async () => {
    const read = await readRoute(
      `
class Parcel(BaseModel):
    model_config = ConfigDict(alias_generator=camel)
    tracking_code: str
`,
      {
        imports: `from naming import camel\n${IMPORTS}`,
        files: {
          "naming.py":
            "from pydantic.alias_generators import to_camel as camel\n",
        },
      },
    );
    expect(read.response).toEqual(record({ trackingCode: TEXT }));
  });

  it("reads an older version's Config, which another can descend from", async () => {
    const read = await readRoute(`
class Shared:
    allow_population_by_field_name = True


class Base(BaseModel):
    class Config(Shared):
        alias_generator = to_camel


class Parcel(Base):
    tracking_code: str
    courier_name: str
    old_note: str
    plain: str

    class Config(Base.Config):
        fields = {
            "courier_name": "courier",
            "old_note": {"alias": "note", "exclude": True},
        }
`);
    expect(read.response).toEqual(
      record({ trackingCode: TEXT, courier: TEXT, plain: TEXT }),
    );
    expect(read.request).toEqual({
      ...record({
        trackingCode: optional(TEXT),
        tracking_code: optional(TEXT),
        courier: optional(TEXT),
        courier_name: optional(TEXT),
        note: optional(TEXT),
        old_note: optional(TEXT),
        plain: TEXT,
      }),
      requiredAnyOf: [
        { keys: ["trackingCode", "tracking_code"] },
        { keys: ["courier", "courier_name"] },
        { keys: ["note", "old_note"] },
      ],
    });
  });

  it("takes an older model's aliases from the field, then its Config, then a base's field, then a base's Config, then the generator", async () => {
    const read = await readRoute(`
class Base(BaseModel):
    a: str = Field(alias="baseField")
    b: str
    c: str = Field(alias="baseField3")
    d: str

    class Config:
        alias_generator = to_pascal
        fields = {"b": "baseConfig", "c": "unused"}


class Parcel(Base):
    e: str = Field(alias="ownField")

    class Config:
        fields = {"a": "ownConfig", "e": "unused"}
`);
    expect(read.response).toEqual(
      record({
        ownConfig: TEXT,
        baseConfig: TEXT,
        baseField3: TEXT,
        D: TEXT,
        ownField: TEXT,
      }),
    );
  });
});

describe("which attributes are fields", () => {
  it("reads a root model as its one value", async () => {
    const sent = record({
      trackingCode: TEXT,
      courier: TEXT_OR_NULL,
      isLate: BOOLEAN,
    });
    const models = `${PARCEL}

class Parcels(RootModel[list[Parcel]]):
    pass


class Named(RootModel):
    root: dict[str, Parcel]


class Older(BaseModel):
    __root__: list[str]
`;
    const list = await readRoute(models, { options: "response_model=Parcels" });
    expect(list.response).toEqual({ type: "array", items: sent });
    const named = await readRoute(models, { options: "response_model=Named" });
    expect(named.response).toEqual({ type: "dictionary", values: sent });
    const older = await readRoute(models, { options: "response_model=Older" });
    expect(older.response).toEqual({ type: "array", items: TEXT });
  });

  it("leaves out private attributes and the settings themselves", async () => {
    const read = await readRoute(`
class Parcel(BaseModel):
    model_config: ConfigDict = ConfigDict(populate_by_name=True)
    _seen: bool = False
    code: str
`);
    expect(read.response).toEqual(record({ code: TEXT }));
  });

  it("leaves out a relationship a pack's class bodies declare", async () => {
    const storage: PythonPack = {
      name: "sqlmodel",
      protocol: "postgresql",
      discovery: [],
      classBodies: [
        {
          calls: {},
          fields: {
            association: {
              madeBy: {
                origin: "imported",
                importedFrom: ["sqlmodel"],
                named: ["Relationship"],
              },
            },
          },
        },
      ],
    };
    const models = `
class Parcel(SQLModel, table=True):
    code: str = Field(primary_key=True)
    stops: list["Stop"] = Relationship(back_populates="parcel")


class Stop(SQLModel, table=True):
    parcel: Optional[Parcel] = Relationship(back_populates="stops")
`;
    const imports = `from typing import Optional

from fastapi import FastAPI
from sqlmodel import Field, Relationship, SQLModel

app = FastAPI()
`;
    const read = await readRoute(models, {
      imports,
      packs: [withModels(), storage],
    });
    expect(read.response).toEqual(record({ code: TEXT }));
    expect(read.request).toEqual(record({ code: TEXT }));
  });

  it("reads a project class that's called BaseModel and isn't pydantic's as its attributes", async () => {
    const read = await readRoute(
      `
class BaseModel:
    model_config = dict(alias_generator=to_camel)


class Parcel(BaseModel):
    tracking_code: str
    _seen: bool
`,
      {
        imports: `from fastapi import FastAPI
from pydantic.alias_generators import to_camel

app = FastAPI()
`,
      },
    );
    expect(read.response).toEqual(
      record({ tracking_code: TEXT, _seen: BOOLEAN }),
    );
  });

  it("reads every class as its attributes when the pack doesn't declare models", async () => {
    const read = await readRoute(PARCEL, { packs: [modelRoutePack()] });
    expect(read.response).toEqual(
      record({
        tracking_code: TEXT,
        courier_name: TEXT_OR_NULL,
        internal_note: TEXT,
      }),
    );
    expect(read.request).toBeNull();
  });

  it("finishes a model that refers to itself", async () => {
    const read = await readRoute(`${APP_MODEL}
class Parcel(AppModel):
    part_of: Optional["Parcel"]
    all_parts: list[Parcel]
`);
    expect(read.response?.type).toBe("record");
  });
});

describe("a key that doesn't settle is the attribute's name, with the reason", () => {
  it("doesn't run a generator the project wrote", async () => {
    const read = await readRoute(`
def shouted(name: str) -> str:
    return name.upper()


class Parcel(BaseModel):
    model_config = ConfigDict(alias_generator=shouted)
    code: str
    label: str = Field(alias="labelAlias")
    number: str = Field(alias="numberAlias", alias_priority=pick())
`);
    expect(read.response).toEqual(
      record({ code: TEXT, labelAlias: TEXT, number: TEXT }),
    );
    expect(read.request).toEqual(
      record({ code: TEXT, labelAlias: TEXT, number: TEXT }),
    );
    expect(reasonsOf(read, "response")).toEqual([
      {
        definition: expect.stringMatching(/^Parcel@[0-9a-f]+:response$/),
        key: "code",
        about: "name",
        reason:
          "the model's alias generator, `shouted`, is a function suss doesn't run",
      },
      expect.objectContaining({ key: "number" }),
    ]);
    expect(reasonsOf(read, "request").map(({ key }) => key)).toEqual([
      "code",
      "number",
    ]);
  });

  it("keeps what it can read of an alias it can't read whole", async () => {
    const read = await readRoute(`
class Parcel(BaseModel):
    nested: str = Field(validation_alias=AliasPath("a", 0))
    either: str = Field(validation_alias=AliasChoices("one", AliasPath("b", 0)))
    made: str = Field(alias=pick_alias())
    none_given: str = Field(alias=None)
`);
    expect(read.request).toEqual({
      ...record({
        nested: TEXT,
        one: optional(TEXT),
        either: optional(TEXT),
        made: TEXT,
        none_given: TEXT,
      }),
      requiredAnyOf: [{ keys: ["one", "either"] }],
    });
    expect(reasonsOf(read, "request").map(({ key }) => key)).toEqual([
      "nested",
      "one",
      "either",
      "made",
    ]);
    expect(reasonsOf(read, "response").map(({ key }) => key)).toEqual(["made"]);
  });

  it("gives the reason for a field whose settings come from arguments it doesn't follow", async () => {
    const read = await readRoute(`
def built(*args, **kwargs):
    kwargs["alias"] = "codeAlias"
    return Field(*args, **kwargs)


def either(flag):
    if flag:
        return Field(alias="a")
    return Field(alias="b")


class Parcel(BaseModel):
    code: str = built(None)
    label: str = either(True)
    plain: str = Field(**{"alias": "plainAlias"})
`);
    expect(read.response).toEqual(
      record({ code: TEXT, label: TEXT, plainAlias: TEXT }),
    );
    expect(reasonsOf(read, "response").map(({ key }) => key)).toEqual(
      expect.arrayContaining(["code", "label"]),
    );
  });

  it("gives the reason for every key under settings it can't read", async () => {
    const read = await readRoute(`
class Parcel(BaseModel):
    model_config = make_settings()
    tracking_code: str
`);
    expect(read.response).toEqual(record({ tracking_code: TEXT }));
    expect(reasonsOf(read, "response")).toEqual([
      expect.objectContaining({
        key: "tracking_code",
        reason: expect.stringContaining("make_settings()"),
      }),
    ]);
  });

  it("gives the reason for older field settings it can't read", async () => {
    const read = await readRoute(`
class Parcel(BaseModel):
    code: str
    label: str

    class Config:
        fields = {"label": pick_alias()}
`);
    expect(reasonsOf(read, "response").map(({ key }) => key)).toEqual(
      expect.arrayContaining(["label"]),
    );
    const other = await readRoute(
      `
class Parcel(BaseModel):
    code: str

    class Config:
        fields = pick_fields()
`,
    );
    expect(reasonsOf(other, "response").map(({ key }) => key)).toEqual(
      expect.arrayContaining(["code"]),
    );
  });

  it("reads every key as its attribute under a method that sends the model", async () => {
    const read = await readRoute(`${APP_MODEL}
class Parcel(AppModel):
    tracking_code: str

    @model_serializer
    def sent(self) -> dict[str, Any]:
        return {}
`);
    expect(read.response).toEqual(record({ tracking_code: TEXT }));
    expect(reasonsOf(read, "response")).toEqual([
      {
        definition: expect.stringMatching(/:response$/),
        about: "name",
        reason:
          "`sent` decides what the model is sent as, and suss doesn't run it",
      },
    ]);
  });

  it("reads the type a serializer says it sends, and unknown where it doesn't say", async () => {
    const read = await readRoute(`
class Parcel(BaseModel):
    weight: int
    size: int
    cost: int
    stamp: Annotated[int, PlainSerializer(str, return_type=str)]
    loose: Annotated[int, PlainSerializer(str)]

    @field_serializer("weight")
    def weight_text(self, value) -> str:
        return str(value)

    @field_serializer("size")
    def size_text(self, value):
        return str(value)

    @field_serializer("cost", when_used="json-unless-none")
    def cost_text(self, value) -> str:
        return str(value)
`);
    expect(read.response).toEqual(
      record({
        weight: TEXT,
        size: UNKNOWN,
        cost: UNKNOWN,
        stamp: TEXT,
        loose: UNKNOWN,
      }),
    );
    expect(
      reasonsOf(read, "response").map(({ key, about }) => [key, about]),
    ).toEqual([
      ["size", "value"],
      ["cost", "value"],
      ["loose", "value"],
    ]);
  });

  it("gives the reason for a route whose options it can't read", async () => {
    const aliases = await readRoute(PARCEL, {
      options: "response_model=Parcel, response_model_by_alias=by_alias()",
    });
    expect(aliases.response).toEqual(
      record({
        tracking_code: TEXT,
        courier_name: TEXT_OR_NULL,
        is_late: BOOLEAN,
      }),
    );
    expect(reasonsOf(aliases, "response").map(({ about }) => about)).toEqual([
      "name",
      "name",
      "name",
    ]);
    for (const option of [
      "response_model_exclude_none=pick()",
      "response_model_exclude=pick()",
      "response_model_include={pick()}",
      'response_model_exclude={"courier_name": pick()}',
    ]) {
      const read = await readRoute(PARCEL, {
        options: `response_model=Parcel, ${option}`,
      });
      expect([option, reasonsOf(read, "response")]).toEqual([
        option,
        [
          {
            definition: expect.stringMatching(/:response:/),
            about: "sent",
            reason: expect.stringContaining("decorator"),
          },
        ],
      ]);
    }
  });

  it("gives the reason for attributes a route lists of a list outside the key for every item", async () => {
    const read = await readRoute(PARCEL, {
      options:
        'response_model=list[Parcel], response_model_exclude={"courier_name"}',
    });
    expect(read.response).toEqual({
      type: "array",
      items: record({
        trackingCode: TEXT,
        courier: TEXT_OR_NULL,
        isLate: BOOLEAN,
      }),
    });
    expect(reasonsOf(read, "response")).toEqual([
      expect.objectContaining({
        about: "sent",
        reason: expect.stringContaining("list"),
      }),
    ]);
  });

  it("gives the reason for a field it can't tell is sent", async () => {
    const read = await readRoute(`
class Parcel(BaseModel):
    code: str = Field(exclude=pick())
`);
    expect(read.response).toEqual(record({ code: optional(TEXT) }));
    expect(
      reasonsOf(read, "response").map(({ key, about }) => [key, about]),
    ).toEqual([["code", "sent"]]);
  });
});

describe("a route reads the same whichever routes are beside it", () => {
  const routes = `${PARCEL}

class Box(AppModel):
    first_parcel: Parcel


@app.post("/boxes", response_model=Box)
def save_box(box: Box):
    pass


@app.get("/parcels", response_model=Parcel)
def show():
    pass


@app.get("/bare", response_model=Parcel, response_model_by_alias=False)
def bare():
    pass
`;

  it("gives each route only the definitions it reaches, in its own direction", async () => {
    const handlers = await handlersOf({ "main.py": `${IMPORTS}\n${routes}` }, [
      withModels(),
    ]);
    const keysOf = (name: string) =>
      Object.keys(handlerNamed(handlers, name).definitions ?? {})
        .map((key) => key.replace(/@[0-9a-f]+/, ""))
        .sort();
    expect(keysOf("save_box")).toEqual([
      "Box:request",
      "Box:response",
      "Parcel:request",
      "Parcel:response",
    ]);
    expect(keysOf("show")).toEqual(["Parcel:response"]);
    expect(keysOf("bare")).toEqual(["Parcel:response:attribute"]);
  });

  it("reads each route the same as it does by itself", async () => {
    const together = await handlersOf({ "main.py": `${IMPORTS}\n${routes}` }, [
      withModels(),
    ]);
    const alone = await handlersOf(
      {
        "main.py": `${IMPORTS}
${PARCEL}

@app.get("/parcels", response_model=Parcel)
def show():
    pass
`,
      },
      [withModels()],
    );
    expect(sentBody(handlerNamed(together, "show"))).toEqual(
      sentBody(handlerNamed(alone, "show")),
    );
  });

  it("tells apart two classes of one name and text in different files", async () => {
    const box = (
      name: string,
      generator: string,
    ) => `from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import ${generator}


class Base(BaseModel):
    model_config = ConfigDict(alias_generator=${generator})


class Parcel(Base):
    tracking_code: str


class ${name}(Base):
    first_parcel: Parcel
`;
    const handlers = await handlersOf(
      {
        "camel.py": box("CamelBox", "to_camel"),
        "pascal.py": box("PascalBox", "to_pascal"),
        "main.py": `from fastapi import FastAPI
from camel import CamelBox
from pascal import PascalBox

app = FastAPI()


@app.get("/camel", response_model=CamelBox)
def camel():
    pass


@app.get("/pascal", response_model=PascalBox)
def pascal():
    pass


@app.get("/camel-again", response_model=CamelBox)
def camel_again():
    pass
`,
      },
      [withModels()],
    );
    const camel = record({ firstParcel: record({ trackingCode: TEXT }) });
    expect(sentBody(handlerNamed(handlers, "camel"))).toEqual(camel);
    expect(sentBody(handlerNamed(handlers, "pascal"))).toEqual(
      record({ FirstParcel: record({ TrackingCode: TEXT }) }),
    );
    expect(sentBody(handlerNamed(handlers, "camel_again"))).toEqual(camel);
  });

  it("reads a model the same after another route read it through an alias it has itself", async () => {
    const models = `${APP_MODEL}
class Branch(AppModel):
    all_parts: Tree


Tree = list[Branch]

`;
    const branch = `
@app.get("/branch", response_model=Branch)
def branch():
    pass
`;
    const tree = `
@app.get("/tree", response_model=Tree)
def tree():
    pass
`;
    const bodyAfter = async (routes: string) => {
      const handlers = await handlersOf(
        { "main.py": `${IMPORTS}\n${models}\n${routes}` },
        [withModels()],
      );
      return sentBody(handlerNamed(handlers, "branch"));
    };
    expect(await bodyAfter(`${tree}\n${branch}`)).toEqual(
      await bodyAfter(branch),
    );
  });

  it("reads a class an alias in another file refers to", async () => {
    const handlers = await handlersOf(
      {
        "models.py": `from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel


class Parcel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel)
    tracking_code: str


Parcels = list[Parcel]
`,
        "main.py": `from fastapi import FastAPI
from models import Parcels

app = FastAPI()


@app.get("/parcels", response_model=Parcels)
def show():
    pass
`,
      },
      [withModels()],
    );
    expect(sentBody(handlerNamed(handlers, "show"))).toEqual({
      type: "array",
      items: record({ trackingCode: TEXT }),
    });
  });
});

describe("the two directions are read apart", () => {
  it("keys a model's definition by the direction and by what the route says", async () => {
    const read = await readRoute(PARCEL, {
      options:
        'response_model=Parcel, response_model_exclude_none=True, response_model_exclude={"courier_name"}',
    });
    const keys = Object.keys(read.handler.definitions ?? {}).map((key) =>
      key.replace(/@[0-9a-f]+/, ""),
    );
    expect(keys.sort()).toEqual([
      "Parcel:request",
      "Parcel:response:without_none:without(courier_name)",
    ]);
  });

  it("keeps an enum's one definition for both", async () => {
    const read = await readRoute(
      `
class State(str, Enum):
    sent = "sent"


class Parcel(BaseModel):
    state: State
`,
      { imports: `from enum import Enum\n${IMPORTS}` },
    );
    const keys = Object.keys(read.handler.definitions ?? {}).map((key) =>
      key.replace(/@[0-9a-f]+/, ""),
    );
    expect(keys.sort()).toEqual(["Parcel:request", "Parcel:response", "State"]);
  });
});
