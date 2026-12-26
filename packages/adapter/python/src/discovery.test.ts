import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";
import { assembleSummary, assessConfidence } from "@suss/extractor";

import { fastapiTestRoutes } from "./__fixtures__/fastapiPattern.js";
import { flaskRestxTestRoutes } from "./__fixtures__/flaskRestxPattern.js";
import { discoverUnits } from "./discovery.js";
import { emitValueFacts } from "./facts/values.js";
import { emitModuleImportFacts } from "./facts.js";
import { parsePython } from "./parser.js";
import { buildRouteTables } from "./routeTables.js";
import { bindModule } from "./scope.js";
import { bindEvaluator } from "./values/evaluator.js";

import type { Predicate } from "@suss/behavioral-ir";
import type { RawCodeStructure } from "@suss/extractor";
import type { DiscoveryOptions } from "./discovery.js";
import type { PythonPack } from "./pack.js";

/** Six choices of three that raise on any other value, which is more ways through than the path engine lists. */
const morePathsThanAreRead = ["a", "b", "c", "d", "e", "f"].flatMap((name) => [
  `if ${name} == 1:`,
  "    first()",
  `elif ${name} == 2:`,
  "    second()",
  `elif ${name} == 3:`,
  "    third()",
  "else:",
  "    raise ValueError()",
]);

/** Every gap description on a unit's summary, joined into one string to match against. */
function unreadTextOf(unit: RawCodeStructure | undefined): string {
  return unit === undefined
    ? ""
    : assembleSummary(unit)
        .gaps.map((gap) => gap.description)
        .join("\n");
}

/** The status a unit's summary claims for its first declared response. */
function claimedStatusOf(unit: RawCodeStructure | undefined) {
  if (unit === undefined) {
    return undefined;
  }

  const output = assembleSummary(unit).transitions[0]?.output;
  return output?.type === "response" ? output.statusCode : undefined;
}

/** The body shape a unit's summary claims for its first declared response. */
function claimedBodyOf(unit: RawCodeStructure | undefined) {
  if (unit === undefined) {
    return undefined;
  }

  const output = assembleSummary(unit).transitions[0]?.output;
  return output?.type === "response" ? output.body : undefined;
}

const flaskRestxLike: PythonPack = {
  name: "flask-restx",
  protocol: "http",
  discovery: [
    {
      type: "decoratedClassRoute",
      importModule: ["myapp.wrappers.restx"],
      routes: flaskRestxTestRoutes(
        ["myapp.wrappers.restx"],
        ["get", "post", "put", "delete"],
      ),
      pathParamSyntax: "flaskConverters",
      defaultStatusCode: 200,
    },
  ],
};

const fastapiLike: PythonPack = {
  name: "fastapi-test",
  protocol: "http",
  discovery: [
    {
      type: "decoratedFunctionRoute",
      importModule: ["fastapi"],
      routes: fastapiTestRoutes(),
      pathParamSyntax: "braces",
      annotatedClassIsRequestBody: true,
      defaultStatusCode: 200,
      responseModelKeyword: "response_model",
      statusCodeKeyword: "status_code",
    },
  ],
};

const fastapiWithRouters: PythonPack = fastapiLike;

/** flask-restx is the library that puts a prefix on the object a mount is called on. */
const flaskRestxWithNamespaces: PythonPack = {
  ...flaskRestxLike,
  discovery: [
    {
      ...flaskRestxLike.discovery[0],
      importModule: ["flask_restx", "myapp.wrappers.restx"],
      routes: flaskRestxTestRoutes(
        ["flask_restx", "myapp.wrappers.restx"],
        ["get", "post", "put", "delete"],
      ),
    } as PythonPack["discovery"][number],
  ],
};

const fastapiWithInjection: PythonPack = {
  ...fastapiLike,
  discovery: [
    {
      ...fastapiLike.discovery[0],
      injectedParameterCallees: ["Depends", "Security"],
      injectedParameterTypes: [
        "fastapi.Response",
        "fastapi.BackgroundTasks",
        "starlette.requests.Request",
      ],
    } as PythonPack["discovery"][number],
  ],
};

const flaskRestxWithReturnStatus: PythonPack = {
  ...flaskRestxLike,
  discovery: [
    {
      ...flaskRestxLike.discovery[0],
      statusFromReturnedTuple: true,
    } as PythonPack["discovery"][number],
  ],
};

const fastapiWithRaises: PythonPack = {
  ...fastapiLike,
  discovery: [
    {
      ...fastapiLike.discovery[0],
      responseStatusCalls: [
        {
          callee: "fastapi.HTTPException",
          statusKeyword: "status_code",
          statusArgument: 0,
        },
      ],
    } as PythonPack["discovery"][number],
  ],
};

/** A library whose call takes its status only by keyword. */
const fastapiWithKeywordOnlyStatus: PythonPack = {
  ...fastapiLike,
  discovery: [
    {
      ...fastapiLike.discovery[0],
      responseStatusCalls: [
        { callee: "fastapi.HTTPException", statusKeyword: "status_code" },
      ],
    } as PythonPack["discovery"][number],
  ],
};

/** A library whose call responds with a status of its own when it is given none. */
const fastapiWithDefaultRaiseStatus: PythonPack = {
  ...fastapiLike,
  discovery: [
    {
      ...fastapiLike.discovery[0],
      responseStatusCalls: [
        {
          callee: "fastapi.HTTPException",
          statusKeyword: "status_code",
          statusArgument: 0,
          defaultStatusCode: 400,
        },
      ],
    } as PythonPack["discovery"][number],
  ],
};

const flaskRestxWithAbort: PythonPack = {
  ...flaskRestxLike,
  discovery: [
    {
      ...flaskRestxLike.discovery[0],
      statusFromReturnedTuple: true,
      responseStatusCalls: [
        { callee: "flask.abort", statusArgument: 0, raises: true },
      ],
    } as PythonPack["discovery"][number],
  ],
};

/** The route source for one FastAPI handler body, under a decorator the test pack matches. */
function routeRaising(body: string[]): string {
  return [
    "from fastapi import FastAPI, HTTPException",
    "",
    "app = FastAPI()",
    "",
    "",
    '@app.get("/items/{item_id}")',
    "def show(item_id: int):",
    ...body.map((line) => `    ${line}`),
    "",
  ].join("\n");
}

/** The same, for a resource whose file imports Flask's `abort`. */
function resourceAborting(body: string[]): string {
  return [
    "from flask import abort",
    "from myapp.wrappers.restx import Namespace",
    "",
    'ns = Namespace("t", path="/t")',
    "",
    "",
    '@ns.route("/thing")',
    "class Thing(Resource):",
    "    def get(self) -> dict:",
    ...body.map((line) => `        ${line}`),
    "",
  ].join("\n");
}

/** The route source for one resource method body, wrapped in the decorator the test pack matches. */
function resourceReturning(body: string[]): string {
  return [
    "from myapp.wrappers.restx import Namespace",
    "",
    'ns = Namespace("t", path="/t")',
    "",
    "",
    '@ns.route("/thing")',
    "class Thing(Resource):",
    "    def get(self) -> dict:",
    ...body.map((line) => `        ${line}`),
    "",
  ].join("\n");
}

/**
 * Every transition a unit's summary claims, as the status it responds
 * with, or "throw" where it raises instead, and the conditions on it.
 */
function outcomesOf(unit: RawCodeStructure | undefined) {
  if (unit === undefined) {
    return undefined;
  }

  return assembleSummary(unit).transitions.map((transition) => [
    transition.output.type === "response"
      ? String(
          transition.output.statusCode?.type === "literal"
            ? transition.output.statusCode.value
            : null,
        )
      : transition.output.type,
    transition.conditions.map((condition) => conditionText(condition)),
  ]);
}

/** An opaque predicate's text, with a leading `!` when the path negated it. */
function conditionText(condition: Predicate): string {
  if (condition.type === "negation") {
    return `!${conditionText(condition.operand)}`;
  }
  if (condition.type === "opaque") {
    return condition.sourceText;
  }
  if (condition.type === "truthinessCheck" || condition.type === "nullCheck") {
    return condition.subject.type === "unresolved"
      ? condition.subject.sourceText
      : condition.type;
  }
  return condition.type;
}

async function unitsOf(source: string, packs: PythonPack[]) {
  return unitsWithRulesOf(source, packs);
}

/**
 * The facts the rules read and the route tables a project run builds:
 * together what the project extractor hands discovery. The file is named
 * once and used as both paths, since a run only shortens the display path
 * when a workspace root was given.
 */
async function unitsWithRulesOf(
  source: string,
  packs: PythonPack[],
  options: Pick<DiscoveryOptions, "gapHandling"> = {},
) {
  const tree = await parsePython(source);
  const binding = bindModule(tree.rootNode);
  const db = new Database();
  const file = "myapp/routes/todos.py";
  emitModuleImportFacts(db, file, binding, { roots: [] });
  emitValueFacts(db, file, tree.rootNode);
  const bound = [
    { file, displayPath: file, root: tree.rootNode, module: binding },
  ];
  bindEvaluator(db, { files: bound, definitions: new Map() });
  return discoverUnits(tree.rootNode, binding, {
    packs,
    filePath: file,
    facts: db,
    routes: buildRouteTables(bound, packs, db),
    ...options,
  });
}

describe("discoverUnits: decoratedClassRoute (flask-restx style)", () => {
  const source = [
    "from myapp.wrappers.restx import route",
    "",
    "",
    '@route("/todos")',
    "class TodoList:",
    "    def get(self):",
    "        return []",
    "",
    "    def post(self):",
    "        return {}, 201",
    "",
    "    def helper(self):",
    "        return None",
    "",
  ].join("\n");

  it("discovers one unit per HTTP-verb-named method, skipping other methods", async () => {
    const units = await unitsOf(source, [flaskRestxLike]);
    expect(units.map((u) => u.identity.name).sort()).toEqual([
      "TodoList.get",
      "TodoList.post",
    ]);
  });

  it("builds a rest boundary binding with the class decorator's path and the method's verb", async () => {
    const units = await unitsOf(source, [flaskRestxLike]);
    const get = units.find((u) => u.identity.name === "TodoList.get");
    expect(get?.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "GET", path: "/todos" },
      recognition: "flask-restx",
    });
  });

  it.each([
    ["imported whole", "import myapp.wrappers.restx as api", "api"],
    ["imported from its package", "from myapp.wrappers import restx", "restx"],
  ])(
    "reads the decorator off the wrapper module %s as the library's own",
    async (_how, imports, alias) => {
      const units = await unitsOf(
        [
          imports,
          "",
          "",
          `@${alias}.route("/todos")`,
          "class TodoList:",
          "    def get(self):",
          "        return []",
          "",
        ].join("\n"),
        [flaskRestxLike],
      );
      expect(units.map((u) => u.boundaryBinding?.semantics)).toEqual([
        { name: "rest", method: "GET", path: "/todos" },
      ]);
    },
  );

  it("takes the pack's declared default for a method whose return annotation states a shape", async () => {
    const annotated = [
      "from myapp.wrappers.restx import route",
      "",
      "",
      "class TodoResponse:",
      "    id: int",
      "",
      "",
      '@route("/todos")',
      "class TodoList:",
      "    def get(self) -> TodoResponse:",
      "        return TodoResponse()",
      "",
    ].join("\n");
    const units = await unitsOf(annotated, [flaskRestxLike]);
    const get = units.find((u) => u.identity.name === "TodoList.get");
    expect(claimedStatusOf(get)).toEqual({ type: "literal", value: 200 });
  });

  it("skips the self parameter and reports an empty parameter list otherwise", async () => {
    const units = await unitsOf(source, [flaskRestxLike]);
    const get = units.find((u) => u.identity.name === "TodoList.get");
    expect(get?.parameters).toEqual([]);
  });

  it("reads a lone literal return as the response when nothing declares a shape", async () => {
    const units = await unitsOf(source, [flaskRestxLike]);
    const get = units.find((u) => u.identity.name === "TodoList.get");
    expect(get?.branches).toHaveLength(1);
    expect(get?.branches[0]?.bodyShapeReading?.reading).toMatchObject({
      kind: "written",
      value: { type: "array" },
    });
    expect(get?.branches[0]?.statusCodeReading).toEqual({
      libraryDefault: 200,
      reading: { kind: "absent" },
    });
    expect(get?.bodyContent).toBe("statements");
  });

  it("leaves transitions empty when the body neither returns a value nor declares one", async () => {
    const bareSource = [
      "from myapp.wrappers.restx import route",
      "",
      "",
      '@route("/todos")',
      "class TodoList:",
      "    def get(self):",
      "        pass",
      "",
    ].join("\n");
    const units = await unitsOf(bareSource, [flaskRestxLike]);
    const get = units.find((u) => u.identity.name === "TodoList.get");
    expect(get?.branches).toEqual([]);
  });

  it("classifies a converter-typed path parameter and claims the path in canonical brace form", async () => {
    const orderSource = [
      "from myapp.wrappers.restx import route as api_route",
      "",
      "",
      '@api_route("/orders/<int:order_id>")',
      "class OrderDetail:",
      "    def get(self, order_id):",
      "        return {}",
      "",
    ].join("\n");
    const units = await unitsOf(orderSource, [flaskRestxLike]);
    const get = units.find((u) => u.identity.name === "OrderDetail.get");
    expect(get?.boundaryBinding?.semantics).toEqual({
      name: "rest",
      method: "GET",
      path: "/orders/{order_id}",
    });
    expect(get?.parameters).toEqual([
      {
        name: "order_id",
        position: 1,
        role: "pathParams",
        field: "order_id",
        typeText: null,
      },
    ]);
  });

  it("reads Werkzeug's path converter as one or more segments", async () => {
    const filesSource = [
      "from myapp.wrappers.restx import route",
      "",
      "",
      '@route("/files/<path:rest>")',
      "class FileServe:",
      "    def get(self, rest):",
      "        return {}",
      "",
    ].join("\n");
    const units = await unitsOf(filesSource, [flaskRestxLike]);
    const get = units.find((u) => u.identity.name === "FileServe.get");
    expect(get?.boundaryBinding?.semantics).toEqual({
      name: "rest",
      method: "GET",
      path: "/files/{rest+}",
    });
    expect(get?.parameters?.map((one) => one.role)).toEqual(["pathParams"]);
  });

  it("reads Werkzeug's converter-argument forms, lazily to the first closing parenthesis", async () => {
    const argsSource = [
      "from myapp.wrappers.restx import route",
      "",
      "",
      '@route("/orders/<int(min=0):order_id>/<any(home,about):page>")',
      "class OrderPage:",
      "    def get(self, order_id, page):",
      "        return {}",
      "",
    ].join("\n");
    const units = await unitsOf(argsSource, [flaskRestxLike]);
    const get = units.find((u) => u.identity.name === "OrderPage.get");
    expect(get?.boundaryBinding?.semantics).toEqual({
      name: "rest",
      method: "GET",
      path: "/orders/{order_id}/{page}",
    });
    expect(get?.parameters).toEqual([
      {
        name: "order_id",
        position: 1,
        role: "pathParams",
        field: "order_id",
        typeText: null,
      },
      {
        name: "page",
        position: 2,
        role: "pathParams",
        field: "page",
        typeText: null,
      },
    ]);
  });

  it("leaves an annotated-class parameter a query parameter when the pattern declares no body convention", async () => {
    const annotatedSource = [
      "from myapp.wrappers.restx import route",
      "",
      "",
      "class TodoPayload:",
      "    title: str",
      "",
      "",
      '@route("/todos")',
      "class TodoList:",
      "    def post(self, payload: TodoPayload):",
      "        return {}, 201",
      "",
    ].join("\n");
    const units = await unitsOf(annotatedSource, [flaskRestxLike]);
    const post = units.find((u) => u.identity.name === "TodoList.post");
    expect(post?.parameters).toEqual([
      {
        name: "payload",
        position: 1,
        role: "queryParams",
        typeText: "TodoPayload",
      },
    ]);
  });

  it("reads a bare converter-less template parameter the same way", async () => {
    const userSource = [
      "from myapp.wrappers.restx import route",
      "",
      "",
      '@route("/users/<name>")',
      "class UserDetail:",
      "    def get(self, name):",
      "        return {}",
      "",
    ].join("\n");
    const units = await unitsOf(userSource, [flaskRestxLike]);
    const get = units.find((u) => u.identity.name === "UserDetail.get");
    expect(get?.boundaryBinding?.semantics).toEqual({
      name: "rest",
      method: "GET",
      path: "/users/{name}",
    });
    expect(get?.parameters).toEqual([
      {
        name: "name",
        position: 1,
        role: "pathParams",
        field: "name",
        typeText: null,
      },
    ]);
  });

  it("keeps a route whose pack declares an unknown template syntax discovered, pathless, with a stated gap", async () => {
    const unknownSyntaxPack: PythonPack = {
      name: "flask-restx",
      protocol: "http",
      discovery: [
        {
          type: "decoratedClassRoute",
          importModule: ["myapp.wrappers.restx"],
          routes: flaskRestxTestRoutes(["myapp.wrappers.restx"], ["get"]),
          pathParamSyntax: "notASyntaxThisAdapterReads",
        },
      ],
    };
    const units = await unitsOf(source, [unknownSyntaxPack]);
    const get = units.find((u) => u.identity.name === "TodoList.get");
    expect(get).toBeDefined();
    expect(get?.boundaryBinding?.semantics).toEqual({
      name: "rest",
      method: "GET",
      path: null,
    });
    expect(unreadTextOf(get)).toContain("notASyntaxThisAdapterReads");
  });

  it("reads a path as written, with no path parameters, when the pack declares no template syntax", async () => {
    const noSyntaxPack: PythonPack = {
      name: "flask-restx",
      protocol: "http",
      discovery: [
        {
          type: "decoratedClassRoute",
          importModule: ["myapp.wrappers.restx"],
          routes: flaskRestxTestRoutes(["myapp.wrappers.restx"], ["get"]),
        },
      ],
    };
    const orderSource = [
      "from myapp.wrappers.restx import route",
      "",
      "",
      '@route("/orders/<int:order_id>")',
      "class OrderDetail:",
      "    def get(self, order_id):",
      "        return {}",
      "",
    ].join("\n");
    const units = await unitsOf(orderSource, [noSyntaxPack]);
    const get = units.find((u) => u.identity.name === "OrderDetail.get");
    expect(get?.boundaryBinding?.semantics).toEqual({
      name: "rest",
      method: "GET",
      path: "/orders/<int:order_id>",
    });
    expect(get?.parameters).toEqual([
      {
        name: "order_id",
        position: 1,
        role: "queryParams",
        field: "order_id",
        typeText: null,
      },
    ]);
  });

  it("discovers nothing when the decorator doesn't resolve to a configured module", async () => {
    const unconfigured = [
      "from someone_elses_wrapper import route",
      "",
      "",
      '@route("/todos")',
      "class TodoList:",
      "    def get(self):",
      "        return []",
      "",
    ].join("\n");
    const units = await unitsOf(unconfigured, [flaskRestxLike]);
    expect(units).toEqual([]);
  });

  it("discovers nothing without a resolvable string path argument", async () => {
    const noPath = [
      "from myapp.wrappers.restx import route",
      "",
      "",
      "@route",
      "class TodoList:",
      "    def get(self):",
      "        return []",
      "",
    ].join("\n");
    const units = await unitsOf(noPath, [flaskRestxLike]);
    expect(units).toEqual([]);
  });
});

describe("discoverUnits: decoratedFunctionRoute (FastAPI style)", () => {
  const source = [
    "from typing import Optional",
    "from fastapi import FastAPI",
    "",
    "app = FastAPI()",
    "",
    "",
    "class TodoResponse:",
    "    id: int",
    "    title: str",
    "",
    "",
    '@app.get("/items/{item_id}", response_model=TodoResponse)',
    "def read_item(item_id: int, q: Optional[str] = None):",
    "    pass",
    "",
    "",
    '@app.post("/items", status_code=201, response_model=TodoResponse)',
    "def create_item(payload: TodoResponse):",
    "    pass",
    "",
  ].join("\n");

  it("discovers one unit per decorated function", async () => {
    const units = await unitsOf(source, [fastapiLike]);
    expect(units.map((u) => u.identity.name).sort()).toEqual([
      "create_item",
      "read_item",
    ]);
  });

  it("builds a rest binding whose verb comes from the decorator's own attribute name", async () => {
    const units = await unitsOf(source, [fastapiLike]);
    const readItem = units.find((u) => u.identity.name === "read_item");
    expect(readItem?.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "GET", path: "/items/{item_id}" },
      recognition: "fastapi-test",
    });
  });

  it("classifies a path parameter by name and a Pydantic-shaped parameter as a request body", async () => {
    const units = await unitsOf(source, [fastapiLike]);
    const readItem = units.find((u) => u.identity.name === "read_item");
    expect(readItem?.parameters).toEqual([
      {
        name: "item_id",
        position: 0,
        role: "pathParams",
        field: "item_id",
        typeText: "int",
      },
      {
        name: "q",
        position: 1,
        role: "queryParams",
        field: "q",
        typeText: "Optional[str]",
        default: { type: "literal", value: null },
      },
    ]);

    const createItem = units.find((u) => u.identity.name === "create_item");
    expect(createItem?.parameters).toEqual([
      {
        name: "payload",
        position: 0,
        role: "requestBody",
        typeText: "TodoResponse",
      },
    ]);
  });

  it("gives no role to a parameter the library injects, however its annotation reads", async () => {
    const injected = [
      "from typing import Annotated",
      "",
      "from fastapi import Depends, FastAPI, Security",
      "",
      "app = FastAPI()",
      "",
      "",
      "class User:",
      "    pass",
      "",
      "",
      "class OrderCreate:",
      "    pass",
      "",
      "",
      "def get_user() -> User:",
      "    pass",
      "",
      "",
      '@app.post("/orders")',
      "def create_order(",
      "    body: OrderCreate,",
      "    current_user: User = Depends(get_user),",
      "    annotated_user: Annotated[User, Depends(get_user)] = None,",
      '    scoped: User = Security(get_user, scopes=["admin"]),',
      "):",
      "    pass",
      "",
    ].join("\n");

    const units = await unitsOf(injected, [fastapiWithInjection]);
    const createOrder = units.find((u) => u.identity.name === "create_order");
    expect(createOrder?.parameters?.map((p) => [p.name, p.role])).toEqual([
      ["body", "requestBody"],
      ["current_user", null],
      ["annotated_user", null],
      ["scoped", null],
    ]);
  });

  it("gives no role to a parameter annotated with a class the library supplies", async () => {
    const injected = [
      "import fastapi",
      "from fastapi import BackgroundTasks, FastAPI, Response",
      "from starlette.requests import Request as IncomingRequest",
      "from myapp.models import Response as StoredResponse",
      "",
      "app = FastAPI()",
      "",
      "",
      '@app.get("/theme")',
      "def get_theme(",
      "    resp: Response,",
      "    request: IncomingRequest,",
      "    tasks: BackgroundTasks,",
      "    qualified: fastapi.Response,",
      "    stored: StoredResponse,",
      "    dark: bool = False,",
      "):",
      "    pass",
      "",
    ].join("\n");

    const units = await unitsOf(injected, [fastapiWithInjection]);
    const theme = units.find((u) => u.identity.name === "get_theme");
    expect(theme?.parameters?.map((p) => [p.name, p.role])).toEqual([
      ["resp", null],
      ["request", null],
      ["tasks", null],
      ["qualified", null],
      ["stored", "queryParams"],
      ["dark", "queryParams"],
    ]);
  });

  it("adds no validation response to a route whose only parameter the library supplies", async () => {
    const validating: PythonPack = {
      ...fastapiWithInjection,
      discovery: [
        {
          ...fastapiWithInjection.discovery[0],
          validationFailureStatus: 422,
        } as PythonPack["discovery"][number],
      ],
    };
    const source = [
      "from fastapi import FastAPI, Response",
      "",
      "app = FastAPI()",
      "",
      "",
      '@app.get("/theme")',
      "def get_theme(resp: Response):",
      '    return {"dark": True}',
      "",
    ].join("\n");
    const units = await unitsOf(source, [validating]);
    const theme = units.find((u) => u.identity.name === "get_theme");
    expect(outcomesOf(theme)?.map(([status]) => status)).toEqual(["200"]);
  });

  it("still reads an injected parameter as a request body for a pack that declares no injectors", async () => {
    const injected = [
      "from fastapi import Depends, FastAPI",
      "",
      "app = FastAPI()",
      "",
      "",
      "class User:",
      "    pass",
      "",
      "",
      "def get_user() -> User:",
      "    pass",
      "",
      "",
      '@app.post("/orders")',
      "def create_order(current_user: User = Depends(get_user)):",
      "    pass",
      "",
    ].join("\n");

    const units = await unitsOf(injected, [fastapiLike]);
    const createOrder = units.find((u) => u.identity.name === "create_order");
    expect(createOrder?.parameters?.[0]?.role).toBe("requestBody");
  });

  it("takes the status a handler returns alongside its body", async () => {
    const units = await unitsOf(resourceReturning(['return {"a": 1}, 201']), [
      flaskRestxWithReturnStatus,
    ]);
    expect(
      claimedStatusOf(units.find((u) => u.identity.name === "Thing.get")),
    ).toEqual({ type: "literal", value: 201 });
  });

  it("takes the status off the front of a returned status string", async () => {
    const units = await unitsOf(
      resourceReturning(['return {"a": 1}, "203 NONAUTH"']),
      [flaskRestxWithReturnStatus],
    );
    expect(
      claimedStatusOf(units.find((u) => u.identity.name === "Thing.get")),
    ).toEqual({ type: "literal", value: 203 });
  });

  it("takes the status from a return that also carries headers", async () => {
    const units = await unitsOf(
      resourceReturning(['return {"a": 1}, 202, {"X-Thing": "y"}']),
      [flaskRestxWithReturnStatus],
    );
    expect(
      claimedStatusOf(units.find((u) => u.identity.name === "Thing.get")),
    ).toEqual({ type: "literal", value: 202 });
  });

  it("falls back to the library default when no return writes a status", async () => {
    const units = await unitsOf(resourceReturning(['return {"a": 1}']), [
      flaskRestxWithReturnStatus,
    ]);
    expect(
      claimedStatusOf(units.find((u) => u.identity.name === "Thing.get")),
    ).toEqual({ type: "literal", value: 200 });
  });

  it("gives each return its own transition, gated on the condition that reaches it", async () => {
    const units = await unitsOf(
      resourceReturning([
        "if x:",
        '    return {"a": 1}, 201',
        'return {"a": 2}',
      ]),
      [flaskRestxWithReturnStatus],
    );
    const summary = assembleSummary(
      units.find((u) => u.identity.name === "Thing.get") as RawCodeStructure,
    );
    expect(
      summary.transitions.map((transition) => [
        transition.output.type === "response"
          ? transition.output.statusCode
          : null,
        transition.conditions.map((condition) => conditionText(condition)),
      ]),
    ).toEqual([
      [{ type: "literal", value: 201 }, ["x"]],
      [{ type: "literal", value: 200 }, ["!x"]],
    ]);
  });

  it("claims no status when a returned status is not a literal", async () => {
    const units = await unitsOf(
      resourceReturning(['return {"a": 1}, some_status()']),
      [flaskRestxWithReturnStatus],
    );
    const unit = units.find((u) => u.identity.name === "Thing.get");
    expect(claimedStatusOf(unit)).toBeNull();
    expect(unreadTextOf(unit)).toContain("cannot resolve to a number");
  });

  it("claims no status for a returned `x or n` when x does not read", async () => {
    const units = await unitsOf(
      resourceReturning(['return {"a": 1}, some_status() or "201 CREATED"']),
      [flaskRestxWithReturnStatus],
    );
    expect(
      claimedStatusOf(units.find((u) => u.identity.name === "Thing.get")),
    ).toBeNull();
  });

  it("claims no status for the one branch whose returned status is not a literal", async () => {
    const units = await unitsOf(
      resourceReturning([
        "if x:",
        '    return {"a": 1}, some_status()',
        'return {"a": 2}, 200',
      ]),
      [flaskRestxWithReturnStatus],
    );
    const summary = assembleSummary(
      units.find((u) => u.identity.name === "Thing.get") as RawCodeStructure,
    );
    expect(
      summary.transitions.map((transition) =>
        transition.output.type === "response"
          ? transition.output.statusCode
          : null,
      ),
    ).toEqual([null, { type: "literal", value: 200 }]);
    expect(
      summary.gaps.some((gap) =>
        gap.description.includes("cannot resolve to a number"),
      ),
    ).toBe(true);
  });

  it("leaves a nested function's return out of the route's own status", async () => {
    const units = await unitsOf(
      resourceReturning([
        "def helper():",
        '    return {"b": 2}, 500',
        "",
        'return {"a": 1}, 201',
      ]),
      [flaskRestxWithReturnStatus],
    );
    expect(
      claimedStatusOf(units.find((u) => u.identity.name === "Thing.get")),
    ).toEqual({ type: "literal", value: 201 });
  });

  it("treats a bare return as writing no status of its own", async () => {
    const units = await unitsOf(
      resourceReturning(["if x:", "    return", 'return {"a": 1}']),
      [flaskRestxWithReturnStatus],
    );
    expect(
      claimedStatusOf(units.find((u) => u.identity.name === "Thing.get")),
    ).toEqual({ type: "literal", value: 200 });
  });

  it("keeps the library default for a pack that does not read a returned status", async () => {
    const units = await unitsOf(resourceReturning(['return {"a": 1}, 201']), [
      flaskRestxLike,
    ]);
    expect(
      claimedStatusOf(units.find((u) => u.identity.name === "Thing.get")),
    ).toEqual({ type: "literal", value: 200 });
  });

  it("reads Starlette's typed converters, and a path converter as the rest of the path", async () => {
    const typedSource = [
      "from fastapi import FastAPI",
      "",
      "app = FastAPI()",
      "",
      "",
      '@app.get("/files/{item_id:int}/{file_path:path}")',
      "def read_file(item_id: int, file_path: str):",
      "    pass",
      "",
    ].join("\n");
    const units = await unitsOf(typedSource, [fastapiLike]);
    const readFile = units.find((u) => u.identity.name === "read_file");
    expect(readFile?.boundaryBinding?.semantics).toEqual({
      name: "rest",
      method: "GET",
      path: "/files/{item_id}/{file_path*}",
    });
    expect(readFile?.parameters).toEqual([
      {
        name: "item_id",
        position: 0,
        role: "pathParams",
        field: "item_id",
        typeText: "int",
      },
      {
        name: "file_path",
        position: 1,
        role: "pathParams",
        field: "file_path",
        typeText: "str",
      },
    ]);
  });

  it("reads response_model into a single declared-shape transition, with status_code when given", async () => {
    const units = await unitsOf(source, [fastapiLike]);
    const createItem = units.find((u) => u.identity.name === "create_item");
    expect(createItem?.branches).toHaveLength(1);
    const branch = createItem?.branches[0];
    expect(claimedStatusOf(createItem)).toEqual({
      type: "literal",
      value: 201,
    });
    expect(claimedBodyOf(createItem)?.type).toBe("ref");
    expect(branch?.isDefault).toBe(true);
    expect(branch?.conditions).toEqual([]);
  });

  it("claims no status when the decorator writes one the reader cannot read", async () => {
    const computedStatus = [
      "from fastapi import FastAPI",
      "",
      "app = FastAPI()",
      "",
      "CODE = pick_code()",
      "",
      "",
      "class TodoResponse:",
      "    id: int",
      "",
      "",
      '@app.post("/items", status_code=CODE)',
      "def create_item() -> TodoResponse:",
      "    pass",
      "",
    ].join("\n");
    const units = await unitsOf(computedStatus, [fastapiLike]);
    const createItem = units.find((u) => u.identity.name === "create_item");
    expect(createItem?.branches).toHaveLength(1);
    expect(claimedStatusOf(createItem)).toBeNull();
    expect(claimedBodyOf(createItem)?.type).toBe("ref");
    expect(unreadTextOf(createItem)).toContain("does not come to a number");
  });

  it("reads a status written as a constant, and as a library constant the pack lists", async () => {
    const withConstants: PythonPack = {
      ...fastapiWithRaises,
      discovery: [
        {
          ...fastapiWithRaises.discovery[0],
          statusCodeConstants: {
            "fastapi.status.HTTP_201_CREATED": 201,
            "fastapi.status.HTTP_404_NOT_FOUND": 404,
            "starlette.status.HTTP_409_CONFLICT": 409,
          },
        } as PythonPack["discovery"][number],
      ],
    };
    const units = await unitsOf(
      [
        "from fastapi import FastAPI, HTTPException, status",
        "from starlette.status import HTTP_409_CONFLICT",
        "",
        "app = FastAPI()",
        "CODE = 202",
        "MISSING = HTTPException(status_code=status.HTTP_404_NOT_FOUND)",
        "",
        "",
        '@app.post("/items/{item_id}", status_code=status.HTTP_201_CREATED)',
        "def create_item(item_id: int):",
        "    if item_id > 10:",
        "        raise MISSING",
        "    if item_id < 0:",
        "        raise HTTPException(HTTP_409_CONFLICT)",
        "    return {}",
        "",
        "",
        '@app.post("/other", status_code=CODE)',
        "def other():",
        "    return {}",
        "",
      ].join("\n"),
      [withConstants],
    );
    const statuses = (name: string) =>
      outcomesOf(units.find((u) => u.identity.name === name))?.map(
        ([status]) => status,
      );
    expect(statuses("create_item")).toEqual(["404", "409", "201"]);
    expect(statuses("other")).toEqual(["202"]);
  });

  it("takes the status its pack declares as the library's default when the route states none", async () => {
    const units = await unitsOf(source, [fastapiLike]);
    const readItem = units.find((u) => u.identity.name === "read_item");
    expect(claimedStatusOf(readItem)).toEqual({
      type: "literal",
      value: 200,
    });
  });

  it("claims no status when the route states none and its pack declares no default", async () => {
    const noDefault: PythonPack = {
      name: "fastapi-test",
      protocol: "http",
      discovery: [
        {
          type: "decoratedFunctionRoute",
          importModule: ["fastapi"],
          routes: fastapiTestRoutes(),
          pathParamSyntax: "braces",
          annotatedClassIsRequestBody: true,
          responseModelKeyword: "response_model",
          statusCodeKeyword: "status_code",
        },
      ],
    };
    const units = await unitsOf(source, [noDefault]);
    const readItem = units.find((u) => u.identity.name === "read_item");
    expect(claimedStatusOf(readItem)).toBeNull();
  });

  it("falls back to the return annotation when there is no response_model keyword", async () => {
    const returnOnly = [
      "from fastapi import FastAPI",
      "",
      "app = FastAPI()",
      "",
      "",
      "class TodoResponse:",
      "    id: int",
      "",
      "",
      '@app.get("/items")',
      "def list_items() -> TodoResponse:",
      "    pass",
      "",
    ].join("\n");
    const units = await unitsOf(returnOnly, [fastapiLike]);
    const listItems = units.find((u) => u.identity.name === "list_items");
    expect(listItems?.branches).toHaveLength(1);
    expect(claimedBodyOf(listItems)?.type).toBe("ref");
  });

  it("reads a route path built from a module constant", async () => {
    const computedPath = [
      "from fastapi import FastAPI",
      "",
      "app = FastAPI()",
      "",
      'SECTION = "summary"',
      "",
      "",
      '@app.get("/reports/" + SECTION)',
      "def report():",
      "    pass",
      "",
    ].join("\n");
    const units = await unitsOf(computedPath, [fastapiLike]);
    const report = units.find((u) => u.identity.name === "report");
    expect(report?.boundaryBinding?.semantics).toEqual({
      name: "rest",
      method: "GET",
      path: "/reports/summary",
    });
    expect(unreadTextOf(report)).toBe("");
  });

  it("keeps a route whose path comes from a call nobody can follow, with no path and a stated gap", async () => {
    const dynamicPath = [
      "from fastapi import FastAPI",
      "",
      "app = FastAPI()",
      "",
      'SECTION = "summary"',
      "",
      "",
      "@app.get(SECTION.swapcase())",
      "def report():",
      "    pass",
      "",
    ].join("\n");
    const units = await unitsOf(dynamicPath, [fastapiLike]);
    const report = units.find((u) => u.identity.name === "report");
    expect(report).toBeDefined();
    expect(report?.boundaryBinding?.semantics).toEqual({
      name: "rest",
      method: "GET",
      path: null,
    });
    expect(unreadTextOf(report)).toContain("not a string literal");
  });

  it("carries the response model's record shape in definitions", async () => {
    const units = await unitsOf(source, [fastapiLike]);
    const createItem = units.find((u) => u.identity.name === "create_item");
    expect(createItem?.definitions).toBeDefined();
    const values = Object.values(createItem?.definitions ?? {});
    expect(values).toContainEqual({
      type: "record",
      properties: { id: { type: "integer" }, title: { type: "text" } },
    });
  });

  it("discovers nothing when a configured decorator sits on the definition shape its pattern does not read", async () => {
    const mixed = [
      "from myapp.wrappers.restx import route",
      "from fastapi import FastAPI",
      "",
      "app = FastAPI()",
      "",
      "",
      '@route("/todos")',
      "class TodoList:",
      "    def get(self):",
      "        return []",
      "",
      "",
      '@route("/helpers")',
      "def helper():",
      "    pass",
      "",
      "",
      '@app.get("/items")',
      "def list_items():",
      "    pass",
      "",
      "",
      '@app.get("/legacy")',
      "class Legacy:",
      "    def get(self):",
      "        return []",
      "",
    ].join("\n");
    const units = await unitsOf(mixed, [flaskRestxLike, fastapiLike]);
    expect(
      units.map((u) => [u.identity.name, u.boundaryBinding?.recognition]),
    ).toEqual([
      ["TodoList.get", "flask-restx"],
      ["list_items", "fastapi-test"],
    ]);
  });
});

describe("discoverUnits: a raise the pack says the library responds with", () => {
  it("gives the raise its own transition and negates its condition on the return", async () => {
    const units = await unitsOf(
      routeRaising([
        "if item_id > 10:",
        '    raise HTTPException(status_code=404, detail="missing")',
        'return {"id": item_id}',
      ]),
      [fastapiWithRaises],
    );
    expect(outcomesOf(units.find((u) => u.identity.name === "show"))).toEqual([
      ["404", ["comparison"]],
      ["200", ["!comparison"]],
    ]);
  });

  it("claims a status written `x or n` only when x reads as absent", async () => {
    const units = await unitsOf(
      routeRaising([
        "if item_id > 10:",
        "    raise HTTPException(status_code=lookup_status(item_id) or 500)",
        "if item_id < 0:",
        "    raise HTTPException(status_code=None or 404)",
        'return {"id": item_id}',
      ]),
      [fastapiWithRaises],
    );
    expect(
      outcomesOf(units.find((u) => u.identity.name === "show"))?.map(
        ([status]) => status,
      ),
    ).toEqual(["null", "404", "200"]);
  });

  it("responds with the route's status on a path that runs off the end of the body", async () => {
    const units = await unitsOf(
      routeRaising([
        "if item_id > 10:",
        "    raise HTTPException(status_code=404)",
        "if item_id < 0:",
        "    raise HTTPException(status_code=409)",
        "remove(item_id)",
      ]),
      [fastapiWithRaises],
    );
    expect(outcomesOf(units.find((u) => u.identity.name === "show"))).toEqual([
      ["404", ["comparison"]],
      ["409", ["!comparison", "comparison"]],
      ["200", ["!comparison", "!comparison"]],
    ]);
  });

  it("adds the library's own validation response, ahead of the body's, to a route that reads the request", async () => {
    const validating: PythonPack = {
      ...fastapiWithRaises,
      discovery: [
        {
          ...fastapiWithRaises.discovery[0],
          validationFailureStatus: 422,
        } as PythonPack["discovery"][number],
      ],
    };
    const units = await unitsOf(
      routeRaising([
        "if item_id > 10:",
        "    raise HTTPException(status_code=404)",
        'return {"id": item_id}',
      ]),
      [validating],
    );
    expect(outcomesOf(units.find((u) => u.identity.name === "show"))).toEqual([
      ["422", ["request input fails validation"]],
      ["404", ["comparison"]],
      ["200", ["!comparison"]],
    ]);
  });

  it("does not count the library's validation as a condition suss could not read", async () => {
    const validating: PythonPack = {
      ...fastapiWithRaises,
      discovery: [
        {
          ...fastapiWithRaises.discovery[0],
          validationFailureStatus: 422,
        } as PythonPack["discovery"][number],
      ],
    };
    const units = await unitsOf(routeRaising(['return {"id": item_id}']), [
      validating,
    ]);
    const show = units.find((u) => u.identity.name === "show");
    expect(show === undefined ? null : assessConfidence(show)).toEqual({
      source: "inferred_static",
      level: "high",
    });
  });

  it("keeps a single raise when the rest of the body runs off the end", async () => {
    const units = await unitsOf(
      routeRaising([
        "if item_id > 10:",
        "    raise HTTPException(status_code=404)",
        "remove(item_id)",
      ]),
      [fastapiWithRaises],
    );
    expect(outcomesOf(units.find((u) => u.identity.name === "show"))).toEqual([
      ["404", ["comparison"]],
      ["200", ["!comparison"]],
    ]);
  });

  it("reads the message the raise was given", async () => {
    const units = await unitsOf(
      routeRaising([
        "if item_id > 10:",
        '    raise HTTPException(404, "missing")',
        'return {"id": item_id}',
      ]),
      [fastapiWithRaises],
    );
    const summary = assembleSummary(
      units.find((u) => u.identity.name === "show") as RawCodeStructure,
    );
    expect(summary.transitions[0]?.output).toEqual({
      type: "response",
      statusCode: { type: "literal", value: 404 },
      body: null,
      headers: {},
    });
  });

  it("takes a bare call written as a statement of its own as an outcome", async () => {
    const units = await unitsOf(
      resourceAborting([
        "if missing:",
        "    abort(404)",
        'return {"a": 1}, 200',
      ]),
      [flaskRestxWithAbort],
    );
    expect(
      outcomesOf(units.find((u) => u.identity.name === "Thing.get")),
    ).toEqual([
      ["404", ["missing"]],
      ["200", ["!missing"]],
    ]);
  });

  const ABORTS: [string[], unknown[]][] = [
    [
      ["found = find() or abort(404)", "return found, 200"],
      [
        ["404", ["!find()"]],
        ["200", ["find()"]],
      ],
    ],
    [
      ["missing and abort(404)", "return {}, 200"],
      [
        ["404", ["missing"]],
        ["200", ["!missing"]],
      ],
    ],
    [["return abort(404)"], [["404", []]]],
    [
      ["return found or abort(404)"],
      [
        ["200", ["found"]],
        ["404", ["!found"]],
      ],
    ],
    [
      ["found = find() if known else abort(404)", "return found, 200"],
      [
        ["404", ["!known"]],
        ["200", ["known"]],
      ],
    ],
    [
      ["if (one := find() or abort(404)):", "    return one, 201", "return {}"],
      [
        ["404", ["!find()"]],
        ["201", ["find()", "one := find() or abort(404)"]],
        ["200", ["find()", "!one := find() or abort(404)"]],
      ],
    ],
    [
      ["with opened(find() or abort(404)):", "    return {}, 201"],
      [
        ["404", ["!find()"]],
        ["201", ["find()"]],
      ],
    ],
    [
      [
        "found = [one or abort(404) for one in ones if one]",
        "return found, 200",
      ],
      [
        ["404", ["some iteration of: ones", "one", "!one"]],
        ["200", ["!loop exited via throw: ones"]],
      ],
    ],
    [["fail = lambda: abort(404)", "return {}, 200"], [["200", []]]],
  ];

  it.each(ABORTS)(
    "reads the call that raises in %j",
    async (body, outcomes) => {
      const units = await unitsOf(resourceAborting(body), [
        flaskRestxWithAbort,
      ]);
      expect(
        outcomesOf(units.find((u) => u.identity.name === "Thing.get")),
      ).toEqual(outcomes);
    },
  );

  const CLAUSES: [string, string[], unknown[]][] = [
    [
      "an except per class",
      [
        "try:",
        "    one = find()",
        "except KeyError:",
        "    raise HTTPException(404)",
        "except ValueError:",
        "    raise HTTPException(409)",
        "return one",
      ],
      [
        ["404", ["catch"]],
        ["409", ["catch"]],
        ["200", []],
      ],
    ],
    [
      "an else",
      [
        "try:",
        "    one = find()",
        "except KeyError:",
        "    raise HTTPException(404)",
        "else:",
        "    if not one:",
        "        raise HTTPException(409)",
        "return one",
      ],
      [
        ["404", ["catch"]],
        ["409", ["!one"]],
        ["200", ["!!one"]],
      ],
    ],
    [
      "an except*",
      [
        "try:",
        "    one = find()",
        "except* KeyError:",
        "    raise HTTPException(404)",
        "except* ValueError:",
        "    raise HTTPException(409)",
        "return one",
      ],
      [
        ["404", ["catch"]],
        ["409", ["catch"]],
        ["200", []],
      ],
    ],
    [
      "nested tries",
      [
        "try:",
        "    try:",
        "        one = find()",
        "    except KeyError:",
        "        raise HTTPException(404)",
        "    return one",
        "except ValueError:",
        "    raise HTTPException(409)",
      ],
      // The pack leaves the parents of HTTPException unread, so the 404
      // may be a ValueError and goes into the outer except as well.
      [
        ["404", ["catch"]],
        ["200", []],
        ["409", ["catch"]],
        ["409", ["catch"]],
      ],
    ],
    [
      "a with",
      [
        "with opened() as file:",
        "    if not file:",
        "        raise HTTPException(404)",
        "    return file",
      ],
      [
        ["404", ["!file"]],
        ["200", ["!!file"]],
      ],
    ],
    [
      "a with whose body always raises",
      ["with opened():", "    raise HTTPException(404)"],
      [["404", []]],
    ],
    [
      "the else of a loop",
      [
        "for one in ones:",
        "    if one:",
        "        break",
        "else:",
        "    raise HTTPException(404)",
        "return one",
      ],
      [
        ["404", ["!loop exited via break: ones"]],
        ["200", ["some iteration of: ones", "one"]],
      ],
    ],
    ["a body that only raises", ["raise HTTPException(404)"], [["404", []]]],
  ];

  it.each(CLAUSES)(
    "reads the responses of %s",
    async (_form, body, outcomes) => {
      const units = await unitsOf(routeRaising(body), [fastapiWithRaises]);
      expect(outcomesOf(units.find((u) => u.identity.name === "show"))).toEqual(
        outcomes,
      );
    },
  );

  it("reports a status it cannot resolve as the text it was written as", async () => {
    const units = await unitsOf(
      routeRaising([
        "if item_id > 10:",
        "    raise HTTPException(status_code=chosen())",
        'return {"id": item_id}',
      ]),
      [fastapiWithRaises],
    );
    const summary = assembleSummary(
      units.find((u) => u.identity.name === "show") as RawCodeStructure,
    );
    const output = summary.transitions[0]?.output;
    expect(output?.type === "response" && output.statusCode).toEqual({
      type: "unresolved",
      sourceText: "chosen()",
    });
  });

  it("keeps a raise of a class no pack declares a throw with no status", async () => {
    const units = await unitsOf(
      routeRaising([
        "if item_id > 10:",
        '    raise ValueError("bad")',
        'return {"id": item_id}',
      ]),
      [fastapiWithRaises],
    );
    const summary = assembleSummary(
      units.find((u) => u.identity.name === "show") as RawCodeStructure,
    );
    expect(summary.transitions[0]?.output).toEqual({
      type: "throw",
      exceptionType: "ValueError",
      message: "bad",
    });
    expect(outcomesOf(units.find((u) => u.identity.name === "show"))).toEqual([
      ["throw", ["comparison"]],
      ["200", ["!comparison"]],
    ]);
  });

  it("leaves an ordinary call written as a statement of its own alone", async () => {
    const units = await unitsOf(
      routeRaising([
        "if item_id > 10:",
        "    record(item_id)",
        "    raise HTTPException(status_code=404)",
        'return {"id": item_id}',
      ]),
      [fastapiWithRaises],
    );
    expect(outcomesOf(units.find((u) => u.identity.name === "show"))).toEqual([
      ["404", ["comparison"]],
      ["200", ["!comparison"]],
    ]);
  });

  it("leaves a raise written inside a nested function out of the route's own outcomes", async () => {
    const units = await unitsOf(
      routeRaising([
        "def check():",
        "    raise HTTPException(status_code=404)",
        "",
        "if item_id > 10:",
        "    raise HTTPException(status_code=410)",
        'return {"id": item_id}',
      ]),
      [fastapiWithRaises],
    );
    expect(outcomesOf(units.find((u) => u.identity.name === "show"))).toEqual([
      ["410", ["comparison"]],
      ["200", ["!comparison"]],
    ]);
  });

  it("claims no status for a raise of something no name in the file resolves", async () => {
    const units = await unitsOf(
      routeRaising([
        "if item_id > 10:",
        '    raise errors["missing"]()',
        'return {"id": item_id}',
      ]),
      [fastapiWithRaises],
    );
    const summary = assembleSummary(
      units.find((u) => u.identity.name === "show") as RawCodeStructure,
    );
    expect(summary.transitions[0]?.output.type).toBe("throw");
  });

  it("claims no status for a raise of the class written without its parentheses", async () => {
    const units = await unitsOf(
      routeRaising([
        "if item_id > 10:",
        "    raise HTTPException",
        'return {"id": item_id}',
      ]),
      [fastapiWithRaises],
    );
    const summary = assembleSummary(
      units.find((u) => u.identity.name === "show") as RawCodeStructure,
    );
    expect(summary.transitions[0]?.output).toEqual({
      type: "throw",
      exceptionType: "HTTPException",
      message: null,
    });
  });

  it("claims no status when the call states one in a position the pack does not describe", async () => {
    const units = await unitsOf(
      routeRaising([
        "if item_id > 10:",
        "    raise HTTPException(404)",
        'return {"id": item_id}',
      ]),
      [fastapiWithKeywordOnlyStatus],
    );
    const summary = assembleSummary(
      units.find((u) => u.identity.name === "show") as RawCodeStructure,
    );
    expect(summary.transitions[0]?.output.type).toBe("throw");
  });

  it("takes the status the pack declares as the call's own default", async () => {
    const units = await unitsOf(
      routeRaising([
        "if item_id > 10:",
        "    raise HTTPException",
        'return {"id": item_id}',
      ]),
      [fastapiWithDefaultRaiseStatus],
    );
    expect(outcomesOf(units.find((u) => u.identity.name === "show"))).toEqual([
      ["400", ["comparison"]],
      ["200", ["!comparison"]],
    ]);
  });

  it("gives each return its own transition at the declared status where no return states one", async () => {
    const units = await unitsOf(
      routeRaising(["if item_id > 10:", '    return {"id": 0}', "return None"]),
      [fastapiWithRaises],
    );
    expect(outcomesOf(units.find((u) => u.identity.name === "show"))).toEqual([
      ["200", ["comparison"]],
      ["200", ["!comparison"]],
    ]);
  });
});

describe("discoverUnits: a match whose cases rejoin before the response", () => {
  it("reads one response after cases that only pick a value", async () => {
    const units = await unitsOf(
      routeRaising([
        "match item_id:",
        "    case 1:",
        '        shade = "late"',
        "    case 2:",
        '        shade = "early"',
        "    case _:",
        '        shade = "noon"',
        'return {"shade": shade}',
      ]),
      [fastapiWithRaises],
    );
    expect(outcomesOf(units.find((u) => u.identity.name === "show"))).toEqual([
      ["200", []],
    ]);
  });

  it("keeps a case that raises its own status apart from the cases that run on", async () => {
    const units = await unitsOf(
      routeRaising([
        "match item_id:",
        "    case 0:",
        "        raise HTTPException(status_code=404)",
        "    case 1:",
        '        shade = "early"',
        "    case _:",
        '        shade = "noon"',
        'return {"shade": shade}',
      ]),
      [fastapiWithRaises],
    );
    expect(outcomesOf(units.find((u) => u.identity.name === "show"))).toEqual([
      ["404", ["comparison"]],
      ["200", ["!comparison"]],
    ]);
  });

  it("keeps a write in one case on that case's condition when the cases fold", async () => {
    const units = await unitsOf(
      routeRaising([
        "match item_id:",
        "    case 1:",
        "        audit(item_id)",
        "    case _:",
        "        pass",
        'return {"id": item_id}',
      ]),
      [fastapiWithRaises],
    );
    const summary = assembleSummary(
      units.find((u) => u.identity.name === "show") as RawCodeStructure,
    );
    expect(summary.transitions.map((t) => t.conditions)).toEqual([[]]);
    expect(
      summary.transitions[0]?.effects.flatMap((effect) =>
        effect.type === "invocation"
          ? [[effect.callee, effect.preconditions?.map((p) => p.type)]]
          : [],
      ),
    ).toEqual([["audit", ["comparison"]]]);
  });
});

describe("discoverUnits: a route declared inside an app factory", () => {
  const factorySource = [
    "from fastapi import FastAPI",
    "",
    "",
    "def create_app():",
    "    app = FastAPI()",
    "",
    '    @app.get("/health")',
    "    def health():",
    "        pass",
    "",
    "    return app",
    "",
  ].join("\n");

  it("reads the decorator in the factory's scope, where the app is constructed", async () => {
    const units = await unitsOf(factorySource, [fastapiLike]);
    expect(units.map((u) => u.identity.name)).toEqual(["health"]);
    expect(units[0]?.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "GET", path: "/health" },
      recognition: "fastapi-test",
    });
  });

  it("finds a factory route and a module-level route in the same file", async () => {
    const units = await unitsOf(
      [
        "from fastapi import FastAPI",
        "",
        "app = FastAPI()",
        "",
        "",
        '@app.get("/live")',
        "def live():",
        "    pass",
        "",
        "",
        "def create_app():",
        "    inner = FastAPI()",
        "",
        '    @inner.get("/health")',
        "    def health():",
        "        pass",
        "",
        "    return inner",
        "",
      ].join("\n"),
      [fastapiLike],
    );
    expect(units.map((u) => u.identity.name).sort()).toEqual([
      "health",
      "live",
    ]);
  });

  it("leaves a decorated def alone when its decorator is nothing a pack accepts", async () => {
    const units = await unitsOf(
      [
        "import functools",
        "",
        "",
        "def create_app():",
        "    @functools.cache",
        "    def helper():",
        "        pass",
        "",
        "    return helper",
        "",
      ].join("\n"),
      [fastapiLike],
    );
    expect(units).toEqual([]);
  });
});

describe("discoverUnits: a database the run never bound a project to", () => {
  it("discovers nothing, because nothing can lead a key back to a node", async () => {
    const source = [
      "from fastapi import FastAPI",
      "",
      "app = FastAPI()",
      "",
      "",
      '@app.get("/health")',
      "def health():",
      "    pass",
      "",
    ].join("\n");
    const tree = await parsePython(source);
    const binding = bindModule(tree.rootNode);
    const units = discoverUnits(tree.rootNode, binding, {
      packs: [fastapiLike],
      filePath: "myapp/routes/todos.py",
      facts: new Database(),
    });
    expect(units).toEqual([]);
  });
});

describe("discoverUnits: a route on an app no scope has a binding for", () => {
  it("finds the route when the app is an attribute of the instance", async () => {
    const units = await unitsWithRulesOf(
      [
        "from fastapi import FastAPI",
        "",
        "",
        "class Holder:",
        "    def __init__(self):",
        "        self.app = FastAPI()",
        "",
        "    def wire(self):",
        '        @self.app.get("/health")',
        "        def health():",
        "            pass",
        "",
      ].join("\n"),
      [fastapiLike],
    );
    expect(units.map((u) => u.identity.name)).toEqual(["health"]);
    expect(units[0]?.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "GET", path: "/health" },
      recognition: "fastapi-test",
    });
  });

  it("finds the route when the app is built inside a try, which the binder skips", async () => {
    const units = await unitsWithRulesOf(
      [
        "from fastapi import FastAPI",
        "",
        "try:",
        "    app = FastAPI()",
        "",
        '    @app.get("/health")',
        "    def health():",
        "        pass",
        "except RuntimeError:",
        "    pass",
        "",
      ].join("\n"),
      [fastapiLike],
    );
    expect(units.map((u) => u.identity.name)).toEqual(["health"]);
  });

  it("leaves a decorator on the app alone when its name is no verb the pack lists", async () => {
    const units = await unitsWithRulesOf(
      [
        "from fastapi import FastAPI",
        "",
        "",
        "class Holder:",
        "    def __init__(self):",
        "        self.app = FastAPI()",
        "",
        "    def wire(self):",
        '        @self.app.middleware("http")',
        "        def timing(request, call_next):",
        "            pass",
        "",
      ].join("\n"),
      [fastapiLike],
    );
    expect(units).toEqual([]);
  });

  it("finds the route when the app arrives as an argument", async () => {
    const units = await unitsWithRulesOf(
      [
        "from fastapi import FastAPI",
        "",
        "",
        "def register(app):",
        '    @app.get("/health")',
        "    def health():",
        "        pass",
        "",
        "",
        "register(FastAPI())",
        "",
      ].join("\n"),
      [fastapiLike],
    );
    expect(units.map((u) => u.identity.name)).toEqual(["health"]);
    expect(units[0]?.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "GET", path: "/health" },
      recognition: "fastapi-test",
    });
  });

  it("leaves the route alone when the name could be two different things", async () => {
    const units = await unitsWithRulesOf(
      [
        "from fastapi import FastAPI",
        "from myapp.legacy import build",
        "",
        "try:",
        "    app = FastAPI()",
        "except RuntimeError:",
        "    app = build()",
        "",
        "if True:",
        '    @app.get("/health")',
        "    def health():",
        "        pass",
        "",
      ].join("\n"),
      [fastapiLike],
    );
    expect(units).toEqual([]);
  });
});

describe("discoverUnits: a router the decorator reaches through an attribute", () => {
  it("composes the prefix of the router the attribute holds", async () => {
    const units = await unitsWithRulesOf(
      [
        "from fastapi import APIRouter, FastAPI",
        "",
        "app = FastAPI()",
        'router = APIRouter(prefix="/items")',
        "app.include_router(router)",
        "",
        "",
        "class Holder:",
        "    def __init__(self):",
        "        self.router = router",
        "",
        "    def wire(self):",
        '        @self.router.get("/{item_id}")',
        "        def read(item_id: str):",
        "            pass",
        "",
      ].join("\n"),
      [fastapiWithRouters],
    );
    expect(units.map((u) => u.identity.name)).toEqual(["read"]);
    expect(units[0]?.boundaryBinding).toEqual({
      transport: "http",
      semantics: { name: "rest", method: "GET", path: "/items/{item_id}" },
      recognition: "fastapi-test",
    });
  });

  it("leaves the path as written when the attribute holds the app rather than a router", async () => {
    const units = await unitsWithRulesOf(
      [
        "from fastapi import FastAPI",
        "",
        "",
        "class Holder:",
        "    def __init__(self):",
        "        self.app = FastAPI()",
        "",
        "    def wire(self):",
        '        @self.app.get("/health")',
        "        def health():",
        "            pass",
        "",
      ].join("\n"),
      [fastapiWithRouters],
    );
    expect(units.map((u) => u.identity.name)).toEqual(["health"]);
    expect(units[0]?.boundaryBinding?.semantics).toEqual({
      name: "rest",
      method: "GET",
      path: "/health",
    });
  });

  it("gives no path to a router built where nothing mounts it by name", async () => {
    const units = await unitsWithRulesOf(
      [
        "from fastapi import APIRouter",
        "",
        "",
        "class Holder:",
        "    def __init__(self):",
        '        self.router = APIRouter(prefix="/held")',
        "",
        "    def wire(self):",
        '        @self.router.get("/inside")',
        "        def inside():",
        "            pass",
        "",
      ].join("\n"),
      [fastapiWithRouters],
    );
    expect(units.map((u) => u.identity.name)).toEqual(["inside"]);
    expect(units[0]?.boundaryBinding?.semantics).toEqual({
      name: "rest",
      method: "GET",
      path: null,
    });
    expect(unreadTextOf(units[0])).toContain(
      "is never mounted through a single variable binding in the files read",
    );
  });

  it("leaves the path as written when the decorator names no object to mount under", async () => {
    const units = await unitsWithRulesOf(
      [
        "from myapp.wrappers.restx import route",
        "",
        "",
        '@route("/todos")',
        "class Todos:",
        "    def get(self):",
        "        pass",
        "",
      ].join("\n"),
      [flaskRestxWithNamespaces],
    );
    expect(units.map((u) => u.identity.name)).toEqual(["Todos.get"]);
    expect(units[0]?.boundaryBinding?.semantics).toEqual({
      name: "rest",
      method: "GET",
      path: "/todos",
    });
  });

  it("serves a route on an API a field holds under the API's own prefix", async () => {
    const units = await unitsWithRulesOf(
      [
        "from flask_restx import Api",
        "",
        "",
        "class Holder:",
        "    def __init__(self):",
        '        self.api = Api(prefix="/v1")',
        "",
        "    def wire(self):",
        '        @self.api.route("/todos")',
        "        class Todos:",
        "            def get(self):",
        "                pass",
        "",
      ].join("\n"),
      [flaskRestxWithNamespaces],
    );
    expect(units.map((u) => u.identity.name)).toEqual(["Todos.get"]);
    expect(units[0]?.boundaryBinding?.semantics).toEqual({
      name: "rest",
      method: "GET",
      path: "/v1/todos",
    });
  });
});

describe("discoverUnits: where in a Python file the app is built", () => {
  const cases: ReadonlyArray<readonly [string, string[]]> = [
    [
      "at the top of a module",
      [
        "app = FastAPI()",
        "",
        '@app.get("/health")',
        "def health():",
        "    pass",
      ],
    ],
    [
      "inside an if",
      [
        "if True:",
        "    app = FastAPI()",
        "",
        '    @app.get("/health")',
        "    def health():",
        "        pass",
      ],
    ],
    [
      "inside a with",
      [
        "with open('x') as handle:",
        "    app = FastAPI()",
        "",
        '    @app.get("/health")',
        "    def health():",
        "        pass",
      ],
    ],
    [
      "inside a for",
      [
        "for _ in range(1):",
        "    app = FastAPI()",
        "",
        '    @app.get("/health")',
        "    def health():",
        "        pass",
      ],
    ],
    [
      "inside a while",
      [
        "while True:",
        "    app = FastAPI()",
        "",
        '    @app.get("/health")',
        "    def health():",
        "        pass",
        "    break",
      ],
    ],
    [
      "inside a match case",
      [
        "match 1:",
        "    case 1:",
        "        app = FastAPI()",
        "",
        '        @app.get("/health")',
        "        def health():",
        "            pass",
      ],
    ],
    [
      "inside an async def",
      [
        "async def build():",
        "    app = FastAPI()",
        "",
        '    @app.get("/health")',
        "    def health():",
        "        pass",
        "    return app",
      ],
    ],
    [
      "inside a decorated factory",
      [
        "@functools.lru_cache",
        "def build():",
        "    app = FastAPI()",
        "",
        '    @app.get("/health")',
        "    def health():",
        "        pass",
        "    return app",
      ],
    ],
    [
      "on the receiver of a class declared inside another class",
      [
        "class Outer:",
        "    class Inner:",
        "        def __init__(self):",
        "            self.app = FastAPI()",
        "",
        "        def wire(self):",
        '            @self.app.get("/health")',
        "            def health():",
        "                pass",
      ],
    ],
  ];

  for (const [where, body] of cases) {
    it(`finds the route when the app is built ${where}`, async () => {
      const units = await unitsWithRulesOf(
        [
          "from fastapi import FastAPI",
          "import functools",
          "",
          ...body,
          "",
        ].join("\n"),
        [fastapiLike],
      );
      expect(units.map((u) => u.identity.name)).toEqual(["health"]);
    });
  }

  it("finds the route when the app is bound by a walrus", async () => {
    const units = await unitsWithRulesOf(
      [
        "from fastapi import FastAPI",
        "",
        "if (app := FastAPI()) is not None:",
        '    @app.get("/health")',
        "    def health():",
        "        pass",
        "",
      ].join("\n"),
      [fastapiLike],
    );
    expect(units.map((unit) => unit.identity.name)).toEqual(["health"]);
  });
});

describe("a route that declares no response but does something", () => {
  const source = [
    "from myapp.wrappers.restx import route",
    "",
    "",
    '@route("/todos")',
    "class TodoList:",
    "    def get(self):",
    '        audit.log("listing")',
    "        return build()",
    "",
  ].join("\n");

  it("keeps a transition for the calls to sit on", async () => {
    const units = await unitsOf(source, [flaskRestxLike]);
    const unit = units.find((u) => u.identity.name === "TodoList.get");
    expect(unit?.branches).toHaveLength(1);
  });

  it("records what the body called, which had nowhere to go before", async () => {
    const units = await unitsOf(source, [flaskRestxLike]);
    const unit = units.find((u) => u.identity.name === "TodoList.get");
    const callees = (unit?.branches ?? []).flatMap((branch) =>
      branch.effects.map((effect) =>
        effect.type === "invocation" ? effect.callee : null,
      ),
    );
    expect(callees).toContain("audit.log");
  });
});

describe("a handler whose control flow the path engine declines", () => {
  const source = [
    "from myapp.wrappers.restx import route",
    "",
    "",
    '@route("/todos")',
    "class TodoList:",
    "    def get(self):",
    ...morePathsThanAreRead.map((line) => `        ${line}`),
    "        return [], 204",
    "",
  ].join("\n");

  it("keeps the path and the method rather than losing the route with the branches", async () => {
    const units = await unitsOf(source, [flaskRestxWithReturnStatus]);
    const unit = units.find((u) => u.identity.name === "TodoList.get");
    const semantics = unit?.boundaryBinding?.semantics;
    expect(semantics?.name === "rest" ? semantics.path : null).toBe("/todos");
    expect(semantics?.name === "rest" ? semantics.method : null).toBe("GET");
  });

  it("says the control flow is what nobody could read", async () => {
    const units = await unitsOf(source, [flaskRestxWithReturnStatus]);
    const unit = units.find((u) => u.identity.name === "TodoList.get");
    const conditions = (unit?.branches ?? []).flatMap((branch) =>
      branch.conditions.map((condition) => condition.sourceText),
    );
    expect(conditions.join(" ")).toContain("unmodeled control flow");
  });
});

describe("a handler whose finally returns after a try that does not", () => {
  it("reads the finally's return on the path through the try and the path through the except", async () => {
    const source = [
      "from myapp.wrappers.restx import route",
      "",
      "",
      '@route("/todos")',
      "class TodoList:",
      "    def get(self):",
      "        try:",
      "            load()",
      "        except KeyError:",
      "            log()",
      "        finally:",
      "            return [], 200",
      "",
    ].join("\n");
    const units = await unitsOf(source, [flaskRestxWithReturnStatus]);
    const unit = units.find((u) => u.identity.name === "TodoList.get");

    expect(
      (unit?.branches ?? []).map((branch) => {
        const reading = branch.statusCodeReading?.reading;
        const status = reading?.kind === "written" ? reading.value : null;
        const when = branch.conditions.map((one) => one.sourceText);
        return `${status} [${when.join(" & ")}]`;
      }),
    ).toEqual(["200 []", "200 [catch]"]);
  });
});

describe("a route with a loop that never ends", () => {
  const statusesOf = async (body: string[]) => {
    const units = await unitsOf(routeRaising(body), [fastapiWithRaises]);
    return outcomesOf(units[0])?.map(([outcome]) => outcome);
  };

  it.each([
    [
      "sends what its return and its raise send",
      [
        "while True:",
        "    try:",
        "        return load(item_id)",
        "    except TimeoutError:",
        "        if again():",
        "            continue",
        "        raise HTTPException(status_code=503)",
      ],
      ["200", "503"],
    ],
    [
      "sends the empty response after a break, beside the one of its return",
      [
        "while True:",
        "    found = load(item_id)",
        "    if found is None:",
        "        break",
        "    if found.ready:",
        "        return found",
      ],
      ["200", "200"],
    ],
    [
      "sends what is written after the loop when a break gets there",
      [
        "while True:",
        "    found = load(item_id)",
        "    if found is None:",
        "        break",
        "    if found.ready:",
        "        return found",
        "raise HTTPException(status_code=404)",
      ],
      ["200", "404"],
    ],
    [
      "keeps its one path when nothing ends the loop",
      ["while True:", "    load(item_id)"],
      ["200"],
    ],
  ])("%s", async (_, body, expected) => {
    expect(await statusesOf(body)).toEqual(expected);
  });
});

describe("a route the readers cannot turn into a unit (an empty path, which the binding builder refuses)", () => {
  const source = [
    "from myapp.wrappers.restx import route",
    "",
    "",
    '@route("")',
    "class Root:",
    "    def get(self):",
    "        return []",
    "",
    "",
    '@route("/todos")',
    "class TodoList:",
    "    def get(self):",
    "        return []",
    "",
  ].join("\n");

  it("keeps the route, names no path, and says what stopped it", async () => {
    const units = await unitsOf(source, [flaskRestxLike]);
    const root = units.find((u) => u.identity.name === "Root.get");
    const semantics = root?.boundaryBinding?.semantics;
    expect(semantics?.name === "rest" ? semantics.path : "kept").toBeNull();
    expect(semantics?.name === "rest" ? semantics.method : null).toBe("GET");
    expect(unreadTextOf(root)).toContain("could not be read into a unit");
  });

  it("lets every other route in the file through", async () => {
    const units = await unitsOf(source, [flaskRestxLike]);
    expect(units.map((u) => u.identity.name)).toEqual([
      "Root.get",
      "TodoList.get",
    ]);
    const todos = units.find((u) => u.identity.name === "TodoList.get");
    const semantics = todos?.boundaryBinding?.semantics;
    expect(semantics?.name === "rest" ? semantics.path : null).toBe("/todos");
  });

  it("lets the error stand when the caller asked for strict gap handling", async () => {
    await expect(
      unitsWithRulesOf(source, [flaskRestxLike], { gapHandling: "strict" }),
    ).rejects.toThrow("empty string");
  });
});

describe("a status set on a response object before the route returns", () => {
  const fastapiWithStatusWrites: PythonPack = {
    ...fastapiLike,
    discovery: [
      {
        ...fastapiLike.discovery[0],
        injectedParameterTypes: ["fastapi.Response"],
        responseConstructors: [
          {
            callee: "fastapi.responses.JSONResponse",
            statusKeyword: "status_code",
          },
        ],
        statusWrites: {
          attributes: ["status_code"],
          injectedTypes: ["fastapi.Response"],
        },
      } as PythonPack["discovery"][number],
    ],
  };

  const flaskWithMakeResponse: PythonPack = {
    ...flaskRestxLike,
    discovery: [
      {
        ...flaskRestxLike.discovery[0],
        statusFromReturnedTuple: true,
        responseConstructors: [
          { callee: "flask.make_response", statusArgument: 1 },
        ],
        statusWrites: { attributes: ["status_code", "status"] },
      } as PythonPack["discovery"][number],
    ],
  };

  /** One FastAPI route handed a `Response`, with this body. */
  function injectedRoute(body: string[]): string {
    return [
      "from fastapi import FastAPI, Response",
      "from fastapi.responses import JSONResponse",
      "",
      "app = FastAPI()",
      "",
      "",
      '@app.post("/items", status_code=201)',
      "def create(response: Response, other: dict):",
      ...body.map((line) => `    ${line}`),
      "",
    ].join("\n");
  }

  async function createOutcomes(body: string[]) {
    const units = await unitsOf(injectedRoute(body), [fastapiWithStatusWrites]);
    return outcomesOf(units.find((u) => u.identity.name === "create"));
  }

  it("sends the status set on the injected Response ahead of the decorator's, on the paths that set it", async () => {
    expect(
      await createOutcomes([
        "if other:",
        "    response.status_code = 200",
        'return {"ok": True}',
      ]),
    ).toEqual([
      ["200", ["truthinessCheck"]],
      ["201", ["!truthinessCheck"]],
    ]);
  });

  it("leaves a response the route builds, and a status set on some other object, alone", async () => {
    expect(
      await createOutcomes([
        "response.status_code = 404",
        'return JSONResponse({"ok": True}, status_code=202)',
      ]),
    ).toEqual([["202", []]]);
    expect(
      await createOutcomes(["other.status_code = 404", 'return {"ok": True}']),
    ).toEqual([["201", []]]);
  });

  it("sends the status set before the body runs off the end, and reports one it can't settle as unread", async () => {
    expect(await createOutcomes(["response.status_code = 204"])).toEqual([
      ["204", []],
    ]);
    expect(
      await createOutcomes([
        "response.status_code = chosen()",
        'return {"ok": True}',
      ]),
    ).toEqual([["null", []]]);
  });

  it("sends a plain value with the decorator's status, whatever the returns beside it send", async () => {
    const beside = (returned: string, ...rest: string[]) =>
      createOutcomes(["if other:", `    return ${returned}`, ...rest]);
    const built = "JSONResponse({}, status_code=404)";

    for (const plain of ['return {"ok": True}', "return None", "return"]) {
      expect(await beside(built, plain), plain).toEqual([
        ["404", ["truthinessCheck"]],
        ["201", ["!truthinessCheck"]],
      ]);
    }
    expect(await beside(built)).toEqual([
      ["404", ["truthinessCheck"]],
      ["201", ["!truthinessCheck"]],
    ]);
    expect(
      await beside("JSONResponse({}, status_code=chosen())", "return other"),
    ).toEqual([
      ["null", ["truthinessCheck"]],
      ["201", ["!truthinessCheck"]],
    ]);
    expect(await createOutcomes(["return other", `return ${built}`])).toEqual([
      ["201", []],
    ]);
  });

  describe("in a body whose paths suss can't read", () => {
    const unreadPaths = (returned: string, ...before: string[]) => [
      ...before,
      ...morePathsThanAreRead,
      "if other:",
      `    return ${returned}`,
      "if not other:",
      `    return ${returned}`,
    ];
    /** The statuses of the returns and of the end, without the errors raised on the way. */
    const statusesOf = async (body: string[]) =>
      (await createOutcomes(body))
        ?.map(([status]) => status)
        .filter((status) => status !== "throw");

    it("keeps the status of each return, and gives none to the end the run may not get to", async () => {
      expect(
        await statusesOf([
          ...unreadPaths("JSONResponse({}, status_code=404)"),
          "return other",
        ]),
      ).toEqual(["404", "404", "201", "null"]);
    });

    it("gives that end a status when every return sends the same one", async () => {
      expect(await statusesOf(unreadPaths("other"))).toEqual([
        "201",
        "201",
        "201",
      ]);
      expect(
        await statusesOf(unreadPaths("JSONResponse({}, status_code=201)")),
      ).toEqual(["201", "201", "201"]);
    });

    it("gives a plain return none when the route sets a status somewhere", async () => {
      expect(
        await statusesOf([
          ...unreadPaths("other", "response.status_code = 202"),
          "return JSONResponse({}, status_code=404)",
        ]),
      ).toEqual(["null", "null", "404", "null"]);
    });
  });

  it("sends the status make_response is given, or the one set on what it built", async () => {
    const source = [
      "from flask import make_response",
      "from myapp.wrappers.restx import Namespace",
      "",
      'ns = Namespace("t", path="/t")',
      "",
      "",
      '@ns.route("/thing")',
      "class Thing(Resource):",
      "    def get(self, item):",
      "        resp = make_response(item)",
      "        if item:",
      "            resp.status = 404",
      "        return resp",
      "",
      "    def post(self, item):",
      "        return make_response(item, 201)",
      "",
      "    def put(self, item):",
      "        resp = make_response(item)",
      "        resp.status_code = 202",
      "        return item, 200",
      "",
    ].join("\n");
    const units = await unitsOf(source, [flaskWithMakeResponse]);
    const outcomes = (name: string) =>
      outcomesOf(units.find((u) => u.identity.name === name));
    expect(outcomes("Thing.get")).toEqual([
      ["404", ["truthinessCheck"]],
      ["200", ["!truthinessCheck"]],
    ]);
    expect(outcomes("Thing.post")).toEqual([["201", []]]);
    expect(outcomes("Thing.put")).toEqual([["200", []]]);
  });
});
