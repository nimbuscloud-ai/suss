// Where a Python route's values came from, over a whole project run: the
// columns its queries pick rows by and write, and the subjects of its
// guards, written as the value references a TypeScript route gets.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { fastapiTestRoutes } from "./__fixtures__/fastapiPattern.js";
import { flaskRestxTestRoutes } from "./__fixtures__/flaskRestxPattern.js";
import { sqlTextTestPack } from "./__fixtures__/sqlTextPack.js";
import { storageChains } from "./__fixtures__/storageChains.js";
import { extractPythonProject } from "./project.js";

import type {
  BehavioralSummary,
  Predicate,
  ProvenanceEntry,
  ValueRef,
} from "@suss/behavioral-ir";
import type { PythonPack } from "./pack.js";

const fastapiLike: PythonPack = {
  name: "fastapi-test",
  protocol: "http",
  discovery: [
    {
      type: "decoratedFunctionRoute",
      importModule: ["fastapi"],
      routes: fastapiTestRoutes(),
      pathParamSyntax: "braces",
      injectedParameterCallees: ["Depends"],
      responseStatusCalls: [
        { callee: "fastapi.HTTPException", statusKeyword: "status_code" },
      ],
    },
  ],
  invocationRecognizers: storageChains([
    {
      module: "sqlalchemy.orm",
      types: ["Query", "Session"],
      writes: ["update", "delete", "add", "commit"],
      recordsNothing: ["execute", "close"],
    },
  ]),
};

const flaskLike: PythonPack = {
  name: "flask-test",
  protocol: "http",
  discovery: [
    {
      type: "decoratedClassRoute",
      importModule: ["myapp.restx"],
      routes: flaskRestxTestRoutes(["myapp.restx"], ["get"]),
    },
  ],
  requestObjects: [{ module: "flask", name: "request" }],
};

const MODELS = [
  "from sqlalchemy.orm import DeclarativeBase",
  "",
  "class Base(DeclarativeBase):",
  "    pass",
  "",
  "class Order(Base):",
  '    __tablename__ = "orders"',
  "",
].join("\n");

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-python-sources-"));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function write(relPath: string, lines: string[]): string {
  const full = path.join(tmpDir, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, lines.join("\n"));
  return full;
}

async function unitNamed(
  name: string,
  files: string[],
  packs: PythonPack[],
): Promise<BehavioralSummary> {
  const { summaries } = await extractPythonProject({
    files,
    packs,
    roots: [tmpDir],
    workspaceRoot: tmpDir,
  });
  const found = summaries.find((summary) => summary.identity.name === name);
  if (found === undefined) {
    throw new Error(`no unit ${name}`);
  }
  return found;
}

/** Each slot as `slot name <- sources`, across the unit's transitions. */
function sourcesIn(unit: BehavioralSummary): Record<string, ValueRef[]> {
  const found: Record<string, ValueRef[]> = {};
  for (const entry of unit.transitions.flatMap(
    (transition): ProvenanceEntry[] => transition.provenance ?? [],
  )) {
    found[`${entry.at.slot} ${entry.at.name}`] = entry.from;
  }
  return found;
}

describe("where a FastAPI route's query values came from", () => {
  it("records a parameter, a literal and a helper's own parameter", async () => {
    const route = write("app/routes.py", [
      "from fastapi import Depends, FastAPI, Header, HTTPException",
      "from sqlalchemy.orm import Session",
      "from app.models import Order",
      "",
      "app = FastAPI()",
      "",
      '@app.get("/orders")',
      "def list_orders(x_tenant_id: str = Header(), session: Session = Depends(get_session)):",
      "    if not x_tenant_id:",
      "        raise HTTPException(status_code=401)",
      '    return session.query(Order).filter_by(tenant_id=x_tenant_id, status="open").all()',
      "",
      "def get_session():",
      "    return Session()",
      "",
    ]);
    const models = write("app/models.py", [MODELS]);

    const unit = await unitNamed("list_orders", [route, models], [fastapiLike]);

    expect(sourcesIn(unit)).toEqual({
      "selector status": [{ type: "literal", value: "open" }],
      "selector tenant_id": [
        { type: "input", inputRef: "x_tenant_id", path: [] },
      ],
    });
    expect(unit.transitions.flatMap((t) => t.conditions)[0]).toEqual({
      type: "negation",
      operand: {
        type: "truthinessCheck",
        subject: { type: "input", inputRef: "x_tenant_id", path: [] },
        negated: false,
      },
    });
    expect(unit.inputReads).toEqual([{ input: "x_tenant_id", path: [] }]);
  });

  it("quotes the name for a write whose value the source doesn't write out", async () => {
    const route = write("app/routes.py", [
      "from fastapi import FastAPI",
      "from sqlalchemy.orm import Session",
      "from app.models import Order",
      "",
      "app = FastAPI()",
      "",
      '@app.get("/orders")',
      "def list_orders(path: str, page: int, session: Session):",
      "    page += 1",
      '    owner, slug = path.split("/")',
      "    if not owner:",
      '        slug = "none"',
      "    return session.query(Order).filter_by(page=page, owner=owner, slug=slug).all()",
      "",
    ]);
    const models = write("app/models.py", [MODELS]);

    const unit = await unitNamed("list_orders", [route, models], [fastapiLike]);

    expect(sourcesIn(unit)).toEqual({
      "selector owner": [{ type: "unresolved", sourceText: "owner" }],
      "selector page": [{ type: "unresolved", sourceText: "page" }],
      "selector slug": [{ type: "unresolved", sourceText: "slug" }],
    });
  });

  it("writes the subject of a match on a parameter as a read of that input", async () => {
    const route = write("app/routes.py", [
      "from fastapi import FastAPI, HTTPException",
      "",
      "app = FastAPI()",
      "",
      '@app.get("/orders")',
      "def list_orders(scope: str, owner: str | None):",
      "    match scope:",
      '        case "mine":',
      "            raise HTTPException(status_code=401)",
      "        case None:",
      "            raise HTTPException(status_code=400)",
      "    match owner:",
      "        case None:",
      "            raise HTTPException(status_code=404)",
      "    return []",
      "",
    ]);

    const unit = await unitNamed("list_orders", [route], [fastapiLike]);

    const scope = { type: "input", inputRef: "scope", path: [] };
    expect(
      unit.transitions.map((transition) => transition.conditions[0]),
    ).toEqual(
      expect.arrayContaining([
        {
          type: "comparison",
          left: scope,
          op: "eq",
          right: { type: "literal", value: "mine" },
        },
        { type: "nullCheck", subject: scope, negated: false },
      ]),
    );
    expect(unit.inputReads).toEqual(
      expect.arrayContaining([
        { input: "scope", path: [] },
        { input: "owner", path: [] },
      ]),
    );
  });

  it("writes a value a builtin converted as converted from the input", async () => {
    const route = write("app/routes.py", [
      "from fastapi import Depends, FastAPI",
      "from sqlalchemy.orm import Session",
      "from app.models import Order",
      "",
      "app = FastAPI()",
      "",
      '@app.get("/orders/{order_id}")',
      "def read_order(order_id: str, session: Session = Depends(get_session)):",
      "    return session.query(Order).filter_by(id=int(order_id)).first()",
      "",
      "def get_session():",
      "    return Session()",
      "",
    ]);
    const models = write("app/models.py", [MODELS]);

    const unit = await unitNamed("read_order", [route, models], [fastapiLike]);

    expect(sourcesIn(unit)).toEqual({
      "selector id": [
        {
          type: "derived",
          derivation: { type: "methodCall", method: "int", args: [] },
          from: { type: "input", inputRef: "order_id", path: [] },
        },
      ],
    });
  });

  it("maps a text() statement's placeholders to the values bound to them", async () => {
    const route = write("app/routes.py", [
      "from fastapi import Depends, FastAPI, Header",
      "from sqlalchemy import text",
      "from sqlalchemy.orm import Session",
      "",
      "app = FastAPI()",
      "",
      '@app.get("/orders")',
      "def list_orders(x_tenant_id: str = Header(), session: Session = Depends(get_session)):",
      "    session.execute(",
      '        text("SELECT id FROM orders WHERE tenant_id = :tenant AND status = :status"),',
      '        {"tenant": x_tenant_id, "status": "open"},',
      "    )",
      '    session.execute(text("UPDATE notes SET body = :body WHERE id = :id").bindparams(body="x", id=x_tenant_id))',
      "    return []",
      "",
      "def get_session():",
      "    return Session()",
      "",
    ]);
    const unit = await unitNamed(
      "list_orders",
      [route],
      [fastapiLike, sqlTextTestPack("postgresql")],
    );

    const tenant = { type: "input", inputRef: "x_tenant_id", path: [] };
    expect(sourcesIn(unit)).toEqual({
      "selector tenant_id": [tenant],
      "selector status": [{ type: "literal", value: "open" }],
      "field body": [{ type: "literal", value: "x" }],
      "selector id": [tenant],
    });
  });

  it("maps a ? placeholder to its place in the values handed over", async () => {
    const route = write("app/routes.py", [
      "from fastapi import Depends, FastAPI, Header",
      "from sqlalchemy import text",
      "from sqlalchemy.orm import Session",
      "",
      "app = FastAPI()",
      "",
      '@app.get("/orders")',
      "def list_orders(x_tenant_id: str = Header(), session: Session = Depends(get_session)):",
      '    session.execute(text("SELECT id FROM orders WHERE status = ? AND tenant_id = ?"), ("open", x_tenant_id))',
      "    return []",
      "",
      "def get_session():",
      "    return Session()",
      "",
    ]);
    const unit = await unitNamed(
      "list_orders",
      [route],
      [fastapiLike, sqlTextTestPack("sqlite")],
    );

    expect(sourcesIn(unit)).toEqual({
      "selector status": [{ type: "literal", value: "open" }],
      "selector tenant_id": [
        { type: "input", inputRef: "x_tenant_id", path: [] },
      ],
    });
  });

  it("leaves a conversion alone when the module rebinds the builtin", async () => {
    const route = write("app/routes.py", [
      "from fastapi import Depends, FastAPI",
      "from sqlalchemy.orm import Session",
      "from app.models import Order",
      "from app.ids import int",
      "",
      "app = FastAPI()",
      "",
      '@app.get("/orders/{order_id}")',
      "def read_order(order_id: str, session: Session = Depends(get_session)):",
      "    return session.query(Order).filter_by(id=int(order_id)).first()",
      "",
      "def get_session():",
      "    return Session()",
      "",
    ]);
    const models = write("app/models.py", [MODELS]);

    const unit = await unitNamed("read_order", [route, models], [fastapiLike]);

    expect(sourcesIn(unit)["selector id"]).toEqual([
      { type: "unresolved", sourceText: "int(order_id)" },
    ]);
  });

  it("reads a helper's own parameter as its input, not as what its one caller passes", async () => {
    const route = write("app/routes.py", [
      "from fastapi import Depends, FastAPI",
      "from sqlalchemy.orm import Session",
      "from app.models import Order",
      "",
      "app = FastAPI()",
      "",
      "def find_flagged(session, flag):",
      "    return session.query(Order).filter_by(admin=not not flag, plain=flag).all()",
      "",
      "def find_in_comprehension(session, flag):",
      "    return [session.query(Order).filter_by(id=n, admin=not not flag).all() for n in range(2)]",
      "",
      "def find_in_lambda(session, flag):",
      "    run = lambda: session.query(Order).filter_by(admin=not not flag).all()",
      "    return run()",
      "",
      '@app.get("/orders")',
      "def list_orders(session: Session = Depends(get_session)):",
      "    find_flagged(session, False)",
      "    find_in_comprehension(session, False)",
      "    find_in_lambda(session, False)",
      "    return []",
      "",
      "def get_session():",
      "    return Session()",
      "",
    ]);
    const models = write("app/models.py", [MODELS]);
    const { summaries } = await extractPythonProject({
      files: [route, models],
      packs: [fastapiLike],
      roots: [tmpDir],
      workspaceRoot: tmpDir,
    });
    const sourcesOf = (name: string) => {
      const found = summaries.find((one) => one.identity.name === name);
      if (found === undefined) {
        throw new Error(`no unit ${name}`);
      }
      return sourcesIn(found);
    };

    const unread = [{ type: "unresolved", sourceText: "not not flag" }];
    expect(sourcesOf("find_flagged")).toEqual({
      "selector admin": unread,
      "selector plain": [{ type: "input", inputRef: "flag", path: [] }],
    });
    expect(sourcesOf("find_in_comprehension")["selector admin"]).toEqual(
      unread,
    );
    expect(sourcesOf("find_in_lambda")["selector admin"]).toEqual(unread);
  });

  it("reads the status a route raises through a helper's parameter off the route's argument", async () => {
    const route = write("app/routes.py", [
      "from fastapi import FastAPI, HTTPException",
      "",
      "app = FastAPI()",
      "",
      "def refuse(code):",
      "    raise HTTPException(status_code=code or 500)",
      "",
      "def refuse_plainly(code):",
      "    raise HTTPException(status_code=code)",
      "",
      '@app.get("/orders")',
      "def list_orders():",
      "    refuse(409)",
      "",
      '@app.get("/items")',
      "def list_items():",
      "    refuse_plainly(404)",
      "",
    ]);
    const { summaries } = await extractPythonProject({
      files: [route],
      packs: [fastapiLike],
      roots: [tmpDir],
      workspaceRoot: tmpDir,
    });
    const statusesOf = (name: string) =>
      summaries
        .find((one) => one.identity.name === name)
        ?.transitions.map((t) =>
          t.output.type === "response" ? t.output.statusCode : null,
        );

    expect({
      orders: statusesOf("list_orders"),
      items: statusesOf("list_items"),
    }).toEqual({
      orders: [{ type: "literal", value: 409 }],
      items: [{ type: "literal", value: 404 }],
    });
  });
});

describe("which part of the request a FastAPI parameter is", () => {
  it("reads the part from the call a parameter is declared with, and the field from its name", async () => {
    const route = write("app/routes.py", [
      "from typing import Annotated",
      "from fastapi import Body, Cookie, FastAPI, Header, Query",
      "from app.models import Order",
      "",
      "app = FastAPI()",
      "",
      '@app.post("/orders/{order_id}")',
      "def update_order(",
      "    order_id: int,",
      "    order: Order,",
      '    limit: int = Query(alias="max"),',
      "    x_request_id: Annotated[str, Header()] = None,",
      "    note: str = Body(),",
      "    session_id: str = Cookie(),",
      "    page: int = 1,",
      "):",
      "    return []",
      "",
    ]);
    const models = write("app/models.py", [MODELS]);
    const withSources: PythonPack = {
      ...fastapiLike,
      discovery: fastapiLike.discovery.map((pattern) => ({
        ...pattern,
        annotatedClassIsRequestBody: true,
        parameterSources: {
          Header: { role: "headers", underscoresAs: "-" },
          Query: { role: "queryParams" },
          Body: { role: "requestBody" },
          Cookie: { role: "cookies" },
        },
        parameterAliasKeyword: "alias",
      })),
    };

    const unit = await unitNamed(
      "update_order",
      [route, models],
      [withSources],
    );

    expect(
      unit.inputs.map((input) =>
        input.type === "parameter"
          ? [input.name, input.role, input.field ?? null]
          : null,
      ),
    ).toEqual([
      ["order_id", "pathParams", "order_id"],
      ["order", "requestBody", null],
      ["limit", "queryParams", "max"],
      ["x_request_id", "headers", "x-request-id"],
      ["note", "requestBody", "note"],
      ["session_id", "cookies", "session_id"],
      ["page", "queryParams", "page"],
    ]);
  });
});

describe("what a condition tests", () => {
  const literal = (value: string | number | boolean): ValueRef => ({
    type: "literal",
    value,
  });
  const input = (inputRef: string): ValueRef => ({
    type: "input",
    inputRef,
    path: [],
  });
  const written = (sourceText: string): ValueRef => ({
    type: "unresolved",
    sourceText,
  });
  const equal = (left: ValueRef, right: ValueRef): Predicate => ({
    type: "comparison",
    left,
    op: "eq",
    right,
  });
  const either = (...operands: Predicate[]): Predicate => ({
    type: "compound",
    op: "or",
    operands,
  });

  /** The first condition of the unit `name`, in a file with one app, `app`. */
  async function firstTestOf(name: string, lines: string[]) {
    const file = write("app/routes.py", [
      "from fastapi import FastAPI, HTTPException",
      "from vendor import found, given",
      "",
      "app = FastAPI()",
      "",
      ...lines,
      "",
    ]);
    const unit = await unitNamed(name, [file], [fastapiLike]);
    return unit.transitions.flatMap((t) => t.conditions)[0];
  }

  it.each<[string, string, string, Predicate]>([
    [
      "an equality",
      'found(q) or "none"',
      'kind == "none"',
      equal(written("kind"), literal("none")),
    ],
    [
      "a converted default",
      'str(found(q) or "none")',
      'kind == "none"',
      equal(written("kind"), literal("none")),
    ],
    [
      "a dictionary's default",
      'given.get(q, "none")',
      'kind == "none"',
      equal(written("kind"), literal("none")),
    ],
    [
      "a membership",
      'found(q) or "none"',
      'kind in {"", "none"}',
      either(
        equal(written("kind"), literal("")),
        equal(written("kind"), literal("none")),
      ),
    ],
    [
      "a membership in a default list",
      'given.kinds or ["a", "b"]',
      "q in kind",
      { type: "opaque", sourceText: "q in kind", reason: "complexExpression" },
    ],
    [
      "a truth test",
      "found(q) or True",
      "kind",
      { type: "truthinessCheck", subject: written("kind"), negated: false },
    ],
  ])(
    "keeps the name of a value whose default suss could read and nothing else, in %s",
    async (_, value, test, expected) => {
      expect(
        await firstTestOf("route", [
          '@app.get("/orders")',
          "def route(q: str):",
          `    kind = ${value}`,
          `    if ${test}:`,
          "        raise HTTPException(status_code=404)",
          "    return []",
        ]),
      ).toEqual(expected);
    },
  );

  it.each<[string, string, Predicate]>([
    ["an equality", 'kind == "a"', equal(input("kind"), literal("a"))],
    [
      "a membership",
      'kind in ("a", "b")',
      either(
        equal(input("kind"), literal("a")),
        equal(input("kind"), literal("b")),
      ),
    ],
    [
      "a null check",
      "kind is None",
      { type: "nullCheck", subject: input("kind"), negated: false },
    ],
    [
      "a truth test",
      "kind",
      { type: "truthinessCheck", subject: input("kind"), negated: false },
    ],
    [
      "a constant beside it",
      "kind == FIRST",
      equal(input("kind"), literal("a")),
    ],
  ])(
    "keeps a parameter that a caller passes a literal, in %s",
    async (_, test, expected) => {
      const helper = (indent: string, self: string[]) => [
        ...self,
        `${indent}def pick(kind: str):`,
        `${indent}    if ${test}:`,
        `${indent}        return 1`,
        `${indent}    raise HTTPException(status_code=404)`,
      ];
      const routes = (pick: string) => [
        "",
        '@app.get("/fixed")',
        "def fixed():",
        `    return ${pick}("a")`,
        "",
        '@app.get("/given")',
        "def given_one(kind: str):",
        `    return ${pick}(kind)`,
      ];

      expect(
        await firstTestOf("pick", [
          'FIRST = "a"',
          ...helper("", []),
          ...routes("pick"),
        ]),
      ).toEqual(expected);
      expect(
        await firstTestOf("pick", [
          'FIRST = "a"',
          "class Picks:",
          ...helper("    ", ["    @staticmethod"]),
          ...routes("Picks.pick"),
        ]),
      ).toEqual(expected);
    },
  );

  it("gives a parameter's literal beside a value suss couldn't read", async () => {
    expect(
      await firstTestOf("check", [
        "def check(response, expected):",
        "    if response.status_code == expected:",
        "        return 1",
        "    raise HTTPException(status_code=502)",
        "",
        '@app.get("/orders")',
        "def route(q: str):",
        "    return check(found(q), 200)",
      ]),
    ).toMatchObject({ type: "comparison", op: "eq", right: literal(200) });
  });
});

describe("where a Flask resource's values came from", () => {
  it("reads a subscript of the request object a pack declares as an input", async () => {
    const restx = write("myapp/restx.py", [
      "def route(path):",
      "    return lambda cls: cls",
      "",
    ]);
    const resource = write("myapp/orders.py", [
      "from flask import request",
      "from myapp.restx import route",
      "",
      '@route("/orders")',
      "class Orders:",
      "    def get(self):",
      '        if request.headers["x-tenant-id"]:',
      "            return []",
      "        return None",
      "",
    ]);

    const unit = await unitNamed("Orders.get", [restx, resource], [flaskLike]);

    expect(unit.transitions.flatMap((t) => t.conditions)[0]).toEqual({
      type: "truthinessCheck",
      subject: {
        type: "input",
        inputRef: "request",
        path: ["headers", "x-tenant-id"],
      },
      negated: false,
    });
  });
});

describe("what a route reads from the function around it", () => {
  /** The subjects of the truthiness checks in the route `name` that `create_app` defines. */
  async function testedIn(
    name: string,
    routes: string[],
    packs: PythonPack[] = [fastapiLike],
  ) {
    const app = write("app/factory.py", [
      "from fastapi import FastAPI, HTTPException",
      "from app.config import read_settings, make_client",
      "from vendor import send",
      "",
      "def create_app():",
      "    app = FastAPI()",
      "    settings = read_settings()",
      "    api = make_client()",
      "    cache = {}",
      "",
      "    def remember(value):",
      "        settings.last = value",
      "",
      "    def note(value):",
      "        remember(value)",
      "",
      ...routes.map((line) => `    ${line}`),
      "    return app",
      "",
      "def reset():",
      "    cache['hits'] = 0",
      "",
      "def put(box):",
      "    box['last'] = 1",
      "",
      "def put_deeper(box):",
      "    put(box)",
      "",
      "def put_all(*boxes):",
      "    boxes[0]['last'] = 1",
      "",
      "def peek(box):",
      "    return box['last']",
      "",
      "def log_text(text: str):",
      "    send(text)",
      "",
      "def log_box(box):",
      "    send(box)",
      "",
      "def loop(box):",
      "    if box:",
      "        loop(box)",
      "",
      "def put_later(box):",
      "    def inner():",
      "        box['last'] = 1",
      "    inner()",
      "",
      "class Box:",
      "    def keep(self, value):",
      "        self.last = value",
      "",
      "    def show(self):",
      "        return self.last",
      "",
      "class Keeper:",
      "    def __init__(self, box):",
      "        box['last'] = 1",
      "",
      "class Reader:",
      "    def __init__(self, box):",
      "        self.seen = box['last']",
      "",
      "class Plain:",
      "    pass",
      "",
      "class Failure(Exception):",
      "    pass",
      "",
    ]);
    const unit = await unitNamed(name, [app], packs);
    return unit.transitions
      .flatMap((t) => t.conditions)
      .flatMap((condition) =>
        condition.type === "truthinessCheck" ? [condition.subject] : [],
      );
  }

  const read = (start: ValueRef, ...properties: string[]): ValueRef =>
    properties.reduce<ValueRef>(
      (from, property) => ({
        type: "derived",
        from,
        derivation: { type: "propertyAccess", property },
      }),
      start,
    );

  it("reads a value a call left in the function around it as state", async () => {
    expect(
      await testedIn("plain", [
        '@app.get("/plain")',
        "def plain():",
        "    if settings.strict:",
        "        raise HTTPException(status_code=409)",
        "    return {}",
      ]),
    ).toEqual([read({ type: "state", name: "settings" }, "strict")]);
  });

  it.each([
    ["the route", "cache['last'] = 1", "cache"],
    [
      "the route, by name,",
      "nonlocal settings; settings = read_settings()",
      "settings",
    ],
    ["a function the route calls", "remember(1)", "settings"],
    ["a function that one calls", "note(1)", "settings"],
    [
      "a function written in the route",
      "def bump(): cache['hits'] = 1",
      "cache",
    ],
  ])(
    "leaves a captured value %s writes through unresolved",
    async (_, statement, name) => {
      expect(
        await testedIn("written", [
          '@app.get("/written")',
          "def written():",
          `    ${statement}`,
          `    if ${name}:`,
          "        raise HTTPException(status_code=409)",
          "    return {}",
        ]),
      ).toEqual([{ type: "unresolved", sourceText: name }]);
    },
  );

  it("reads a captured value a function the route doesn't call writes as state", async () => {
    expect(
      await testedIn("plain", [
        '@app.get("/plain")',
        "def plain():",
        "    if settings.last:",
        "        raise HTTPException(status_code=409)",
        "    return {}",
      ]),
    ).toEqual([read({ type: "state", name: "settings" }, "last")]);
  });

  it("reads a captured value as state when a called function writes only a module name spelled the same", async () => {
    const tested = await testedIn("plain", [
      '@app.get("/plain")',
      "def plain():",
      "    reset()",
      "    if cache:",
      "        raise HTTPException(status_code=409)",
      "    return {}",
    ]);

    expect(tested).toEqual([{ type: "state", name: "cache" }]);
  });

  /** What the route `handed` tests `name` as, after `statement` hands the value on. */
  async function handedOn(
    statement: string,
    name: string,
    packs?: PythonPack[],
  ) {
    return testedIn(
      "handed",
      [
        "rows = []",
        "box = Box()",
        "names: list[str] = read_settings()",
        "label: str = read_settings()",
        "total = len(read_settings())",
        "def bump(x): cache['hits'] = x",
        '@app.get("/handed")',
        "def handed():",
        `    ${statement}`,
        `    if ${name}:`,
        "        raise HTTPException(status_code=409)",
        "    return {}",
      ],
      packs,
    );
  }

  it.each([
    ["a function that writes through its parameter", "put(cache)", "cache"],
    ["a function that passes it to one", "put_deeper(cache)", "cache"],
    [
      "a function whose inner function writes through it",
      "put_later(cache)",
      "cache",
    ],
    ["a parameter by name", "put(box=cache)", "cache"],
    ["*args", "put_all(cache)", "cache"],
    ["a method that writes through self", "box.keep(1)", "box"],
    ["setattr", "setattr(cache, 'hits', 1)", "cache"],
    ["another name written through", "other = cache; other['x'] = 1", "cache"],
    ["append", "rows.append(1)", "rows"],
    ["update", "cache.update({})", "cache"],
    ["a function passed to a call", "list(map(bump, [1]))", "cache"],
    [
      "a call suss can't follow",
      "from vendor import send; send(cache)",
      "cache",
    ],
    ["a class whose __init__ writes through it", "Keeper(cache)", "cache"],
    [
      "a class with no __init__ of its own and a base suss can't read",
      "Failure(cache)",
      "cache",
    ],
    [
      "a method of a value whose type suss can't read",
      "settings.reload()",
      "settings",
    ],
    ["a dict method that hands back part of it", "cache.get('last')", "cache"],
    ["a list method that isn't listed", "names.copy()", "names"],
    [
      "a function that passes it to a call suss can't follow",
      "log_box(cache)",
      "cache",
    ],
  ])(
    "leaves a captured value unresolved when the route hands it to %s",
    async (_, statement, name) => {
      expect(await handedOn(statement, name)).toEqual([
        { type: "unresolved", sourceText: name },
      ]);
    },
  );

  it.each([
    ["a function that only reads it", "peek(cache)", "cache"],
    ["a function that only passes it to itself", "loop(cache)", "cache"],
    ["a method that only reads self", "box.show()", "box"],
    ["a builtin that only reads it", "print(cache)", "cache"],
    ["a class whose __init__ only reads it", "Reader(cache)", "cache"],
    ["a plain class with no __init__", "Plain(cache)", "cache"],
    ["a list method its annotation says it has", "names.index('a')", "names"],
    ["the join of a string", "', '.join(names)", "names"],
    ["a call suss can't follow, when annotated str", "send(label)", "label"],
    ["a call suss can't follow, when set from len", "send(total)", "total"],
    ["a function whose parameter is annotated str", "log_text(cache)", "cache"],
  ])(
    "reads a captured value handed to %s as state",
    async (_, statement, name) => {
      expect(await handedOn(statement, name)).toEqual([
        { type: "state", name },
      ]);
    },
  );

  // The Python adapter doesn't read an element of what a call returns, so
  // a word that picks one never matches here.
  it.each([
    [
      { module: "vendor", name: "send" },
      { type: "state", name: "cache" },
    ],
    [
      { module: "vendor", name: "send", returnedAt: 1 },
      { type: "unresolved", sourceText: "cache" },
    ],
  ])(
    "reads a captured value handed to a call a pack lists as %j",
    async (word, expected) => {
      const declaring: PythonPack = {
        ...fastapiLike,
        words: { leavesArgumentsAlone: [word] },
      };
      expect(
        await handedOn("from vendor import send; send(cache)", "cache", [
          declaring,
        ]),
      ).toEqual([expected]);
    },
  );

  it("reads a call the route makes on a captured value as that call", async () => {
    expect(
      await testedIn("receiver", [
        '@app.get("/receiver")',
        "def receiver():",
        "    other = api.fetch()",
        "    if other.ok:",
        "        raise HTTPException(status_code=409)",
        "    return {}",
      ]),
    ).toEqual([{ type: "dependency", name: "other", accessChain: ["ok"] }]);
  });
});
