import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { extractPythonProject, findPythonFiles } from "@suss/adapter-python";
import { readServedBesideMetadata } from "@suss/behavioral-ir";

import {
  fastapiFramework,
  fastapiRoutes,
  fastapiWrappers,
  PYDANTIC_MODELS,
  RESPONSE_CONSTRUCTORS,
  RESPONSE_MODEL_OPTIONS,
  ROUTER_UNREAD,
} from "./index.js";

const SERVES = (method: string) => ({
  role: "serves",
  methods: [method],
  path: [{ at: 0 }],
  handler: { decorated: true },
});

describe("fastapiFramework", () => {
  it("accepts fastapi's own module by default", () => {
    const pack = fastapiFramework();
    expect(pack.name).toBe("fastapi");
    expect(pack.version).toBe("12");
    expect(pack.protocol).toBe("http");
    expect(pack.discovery).toEqual([
      {
        type: "decoratedFunctionRoute",
        importModule: ["fastapi"],
        routes: { table: fastapiRoutes(["fastapi"]), unread: ROUTER_UNREAD },
        pathParamSyntax: "braces",
        annotatedClassIsRequestBody: true,
        injectedParameterCallees: ["Depends", "Security"],
        injectedParameterTypes: expect.arrayContaining([
          "fastapi.Request",
          "fastapi.Response",
          "fastapi.BackgroundTasks",
          "starlette.requests.Request",
        ]),
        requestParameters: {
          types: [
            "fastapi.Request",
            "fastapi.requests.Request",
            "starlette.requests.Request",
          ],
          role: "request",
        },
        parameterSources: {
          Header: { role: "headers", underscoresAs: "-" },
          Query: { role: "queryParams" },
          Path: { role: "pathParams" },
          Body: { role: "requestBody" },
          Form: { role: "requestBody" },
          Cookie: { role: "cookies" },
          File: { role: "requestBody" },
        },
        parameterAliasKeyword: "alias",
        defaultStatusCode: 200,
        validationFailureStatus: 422,
        validationFailureRaises: "fastapi.exceptions.RequestValidationError",
        requestChecks: expect.objectContaining({
          defaultKeywords: ["default", "default_factory"],
          dependencyKeyword: "dependency",
        }),
        statusCodeConstants: expect.objectContaining({
          "fastapi.status.HTTP_404_NOT_FOUND": 404,
          "starlette.status.HTTP_422_UNPROCESSABLE_CONTENT": 422,
        }),
        responseModelKeyword: "response_model",
        responseModelOptions: RESPONSE_MODEL_OPTIONS,
        models: PYDANTIC_MODELS,
        statusCodeKeyword: "status_code",
        responseClassKeyword: "response_class",
        responsesKeyword: "responses",
        responseStatusCalls: [
          {
            callee: "fastapi.HTTPException",
            statusKeyword: "status_code",
            statusArgument: 0,
          },
          {
            callee: "starlette.exceptions.HTTPException",
            statusKeyword: "status_code",
            statusArgument: 0,
          },
        ],
        libraryExceptions: {
          "starlette.exceptions.HTTPException": {
            alsoAt: ["fastapi.exceptions.StarletteHTTPException"],
            statusAttribute: "status_code",
          },
          "fastapi.HTTPException": {
            extends: "starlette.exceptions.HTTPException",
            alsoAt: ["fastapi.exceptions.HTTPException"],
          },
          "fastapi.exceptions.RequestValidationError": {},
        },
        handledByLibrary: {
          classes: [
            "starlette.exceptions.HTTPException",
            "fastapi.exceptions.RequestValidationError",
          ],
          turn: "nearestClass",
        },
        responseConstructors: RESPONSE_CONSTRUCTORS,
        statusWrites: {
          attributes: ["status_code"],
          injectedTypes: [
            "fastapi.Response",
            "fastapi.responses.Response",
            "starlette.responses.Response",
          ],
        },
        wrappers: fastapiWrappers(["fastapi"]),
      },
    ]);
  });

  it("adds a project's wrapper modules alongside fastapi's own", () => {
    const pack = fastapiFramework({ wrapperModules: ["myapp.compat"] });
    const [pattern] = pack.discovery;
    expect(pattern?.type).toBe("decoratedFunctionRoute");
    expect(
      pattern?.type === "decoratedFunctionRoute" && pattern.importModule,
    ).toEqual(["fastapi", "myapp.compat"]);
    expect(
      pattern?.type === "decoratedFunctionRoute" && pattern.routes.table.from,
    ).toEqual(["fastapi", "myapp.compat"]);
  });

  it("reads each verb decorator, api_route, include_router and APIRouter as the table's roles", () => {
    expect(fastapiRoutes(["fastapi"])).toEqual({
      roots: {
        kinds: { FastAPI: 0 },
        children: { in: "receiver" },
        in: "file",
        unlessDropped: { owned: ["middleware", "exception_handler"] },
      },
      from: ["fastapi"],
      joins: "asWritten",
      loops: ["for"],
      throughWrappers: true,
      roles: {
        get: SERVES("GET"),
        post: SERVES("POST"),
        put: SERVES("PUT"),
        patch: SERVES("PATCH"),
        delete: SERVES("DELETE"),
        head: SERVES("HEAD"),
        options: SERVES("OPTIONS"),
        api_route: {
          ...SERVES("GET"),
          methods: { pick: { keyword: "methods" }, unstated: ["GET"] },
        },
        include_router: {
          role: "mount",
          table: [{ at: 0 }, { keyword: "router" }],
          at: [{ keyword: "prefix" }],
          prefix: "inFront",
        },
        APIRouter: {
          role: "scopes",
          path: [{ keyword: "prefix" }],
          children: { in: "receiver" },
          noValue: "unreadable",
          trailingSlash: "kept",
        },
      },
    });
  });

  it("is the module's default export too", async () => {
    const mod = await import("./index.js");
    expect(mod.default).toBe(fastapiFramework);
  });
});

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("a route an api_route decorator declares", () => {
  it("serves each method a methods list, tuple or set names, upper-cased, and GET when it names none", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fastapi-api-route-"));
    tempDirs.push(dir);
    fs.writeFileSync(
      path.join(dir, "main.py"),
      [
        "from fastapi import APIRouter, FastAPI",
        "",
        "app = FastAPI()",
        'router = APIRouter(prefix="/v1")',
        "",
        '@app.api_route("/orders", methods=["GET", "post"])',
        "def orders():",
        "    return []",
        "",
        '@app.api_route("/health")',
        "def health():",
        "    return {}",
        "",
        '@app.api_route("/stock", methods=("DELETE",))',
        "def clear_stock():",
        "    return {}",
        "",
        '@app.api_route("/tags", methods={"PATCH"})',
        "def tag():",
        "    return {}",
        "",
        '@router.api_route("/items/{item_id}", methods=["PUT"])',
        "def replace_item(item_id: int):",
        "    return {}",
        "",
        "app.include_router(router)",
        "",
      ].join("\n"),
    );
    const { summaries } = await extractPythonProject({
      files: findPythonFiles(dir),
      roots: [dir],
      packs: [fastapiFramework()],
      workspaceRoot: dir,
    });
    const served = summaries.flatMap((summary) => {
      const semantics = summary.identity.boundaryBinding?.semantics;
      return semantics?.name === "rest"
        ? [`${summary.identity.name} ${semantics.method} ${semantics.path}`]
        : [];
    });
    expect(served.sort()).toEqual([
      "clear_stock DELETE /stock",
      "health GET /health",
      "orders GET /orders",
      "orders POST /orders",
      "replace_item PUT /v1/items/{item_id}",
      "tag PATCH /tags",
    ]);
  });
});

/** What the pack states beside the app's one route, each as `by methods path`, with `*` for every method and `any` for any path. */
async function besideOf(lines: readonly string[]): Promise<string[]> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fastapi-beside-"));
  tempDirs.push(dir);
  fs.writeFileSync(path.join(dir, "main.py"), [...lines, ""].join("\n"));
  const { summaries } = await extractPythonProject({
    files: findPythonFiles(dir),
    roots: [dir],
    packs: [fastapiFramework()],
    workspaceRoot: dir,
  });
  const route = summaries.find(
    (summary) => summary.identity.boundaryBinding?.recognition === "fastapi",
  );
  const statement =
    route === undefined ? undefined : readServedBesideMetadata(route);
  return (statement?.entries ?? []).map(
    (entry) =>
      `${entry.by} ${entry.methods?.join(",") ?? "*"} ${entry.path ?? "any"}`,
  );
}

const ORDERS_APP = [
  "from fastapi import APIRouter, FastAPI",
  "",
  "app = FastAPI()",
  'router = APIRouter(prefix="/v1")',
  "",
  '@router.get("/orders/{order_id}")',
  "def order(order_id: str):",
  "    return {}",
  "",
  "app.include_router(router)",
];

describe("what FastAPI serves beside its routes", () => {
  it("lists the docs pages, each mount, and each route a call adds, at its path", async () => {
    const beside = await besideOf([
      ...ORDERS_APP,
      "",
      "from fastapi.staticfiles import StaticFiles",
      "from auth_library import auth_router",
      "from legacy import legacy_app",
      "",
      'app.mount("/static/", StaticFiles(directory="static"))',
      'app.mount("/legacy", legacy_app)',
      'app.include_router(auth_router, prefix="/auth")',
      'app.add_api_route("/health", order)',
      'app.add_route("/files/{rest:path}", order)',
      'router.add_api_route("/extra", order, methods=["POST"])',
    ]);

    expect(beside).toEqual([
      "page GET,HEAD /openapi.json",
      "page GET,HEAD /docs",
      "page GET,HEAD /redoc",
      "page GET,HEAD /docs/oauth2-redirect",
      "static GET,HEAD /static/{path*}",
      "mount * /legacy/{path*}",
      "unread GET /health",
      "unread * /files/{rest*}",
      "unread POST any",
      "mount * /auth/{path*}",
    ]);
  });

  it("lists HEAD beside GET for a route added as Starlette's, and not for one added as FastAPI's", async () => {
    const beside = await besideOf([
      ...ORDERS_APP,
      "",
      'app.add_route("/ready", order, methods=["GET"])',
      'app.add_route("/upload", order, methods=["POST"])',
      'app.add_api_route("/health", order, methods=["GET"])',
    ]);

    expect(beside.filter((entry) => entry.startsWith("unread"))).toEqual([
      "unread GET,HEAD /ready",
      "unread POST /upload",
      "unread GET /health",
    ]);
  });

  it("moves or leaves out a docs page its keyword moves or turns off, and lists one it cannot read as any path", async () => {
    const beside = await besideOf([
      ...ORDERS_APP.map((line) =>
        line === "app = FastAPI()"
          ? 'app = FastAPI(docs_url="/help", redoc_url=None, openapi_url=SPEC_URL)'
          : line,
      ),
    ]);

    expect(beside).toEqual([
      "page GET,HEAD any",
      "page GET,HEAD /help",
      "page GET,HEAD /docs/oauth2-redirect",
    ]);
  });

  it("lists middleware and an error handler only when either may respond to a path no route serves", async () => {
    const beside = await besideOf([
      ...ORDERS_APP,
      "",
      "from fastapi.middleware.cors import CORSMiddleware",
      "from fastapi.middleware.gzip import GZipMiddleware",
      "from fastapi.responses import FileResponse, JSONResponse",
      "from starlette.exceptions import HTTPException",
      "from rate_limits import RateLimited, limited",
      "from metrics import MetricsMiddleware",
      "",
      "app.add_middleware(CORSMiddleware, allow_origins=['*'])",
      "app.add_middleware(GZipMiddleware)",
      "app.add_middleware(MetricsMiddleware)",
      "app.add_exception_handler(RateLimited, limited)",
      "app.add_exception_handler(404, limited)",
      "",
      '@app.middleware("http")',
      "async def timing(request, call_next):",
      "    response = await call_next(request)",
      '    response.headers["x-time"] = "1"',
      "    return response",
      "",
      '@app.middleware("http")',
      "async def guard(request, call_next):",
      '    if request.headers.get("x-block"):',
      '        return JSONResponse({"detail": "blocked"}, status_code=403)',
      "    return await call_next(request)",
      "",
      "@app.exception_handler(HTTPException)",
      "async def single_page(request, exc):",
      '    return FileResponse("index.html")',
    ]);

    expect(beside.filter((entry) => !entry.startsWith("page"))).toEqual([
      "middleware OPTIONS any",
      "middleware * any",
      "unread * any",
      "middleware * any",
    ]);
  });
});

/** What a GET route whose handler is these lines sends on each path. */
async function transitionsOf(
  body: readonly string[],
  { decorator = "", before = [] as readonly string[] } = {},
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fastapi-response-"));
  tempDirs.push(dir);
  fs.writeFileSync(
    path.join(dir, "main.py"),
    [
      "import fastapi.responses",
      "from fastapi import FastAPI, Response",
      "from fastapi.responses import (",
      "    FileResponse, HTMLResponse, JSONResponse, ORJSONResponse,",
      "    PlainTextResponse, RedirectResponse, StreamingResponse,",
      ")",
      "from fastapi.templating import Jinja2Templates",
      "from starlette.responses import RedirectResponse as Redirect",
      "",
      "app = FastAPI()",
      'templates = Jinja2Templates(directory="templates")',
      ...before,
      "",
      `@app.get("/show"${decorator})`,
      "async def show():",
      ...body.map((line) => `    ${line}`),
      "",
    ].join("\n"),
  );
  const { summaries } = await extractPythonProject({
    files: findPythonFiles(dir),
    roots: [dir],
    packs: [fastapiFramework()],
    workspaceRoot: dir,
  });
  const show = summaries.find((summary) => summary.identity.name === "show");
  return (show?.transitions ?? []).map(({ output, confidence }) => ({
    status:
      output.type === "response" && output.statusCode?.type === "literal"
        ? output.statusCode.value
        : null,
    confidence,
  }));
}

/** The status on each path, or null when suss says it can't tell. */
async function statusSent(
  ...route: Parameters<typeof transitionsOf>
): Promise<unknown[]> {
  return (await transitionsOf(...route)).map(({ status }) => status);
}

describe("the status of a response a route builds", () => {
  it.each<[string, number]>([
    ['return RedirectResponse("/x")', 307],
    ['return RedirectResponse(url="/x", status_code=303)', 303],
    ['return Redirect("/x", 301)', 301],
    ['return fastapi.responses.RedirectResponse("/x")', 307],
    ['return PlainTextResponse("no", status_code=404)', 404],
    ['return HTMLResponse("no", 404)', 404],
    ["return StreamingResponse(rows(), status_code=206)", 206],
    ['return FileResponse("404.html", status_code=404)', 404],
    ['return ORJSONResponse({"e": 1}, 404)', 404],
    ['return JSONResponse({"e": 1}, 404)', 404],
    ['return (JSONResponse({"e": 1}, 404))', 404],
    ['return Response("no", 404)', 404],
    [
      'return templates.TemplateResponse(request, "x.html", {}, status_code=404)',
      404,
    ],
    ['return templates.TemplateResponse(request, "x.html", {}, 404)', 404],
    ['return templates.TemplateResponse(request, "x.html", {})', 200],
    ['return templates.TemplateResponse("x.html", {"request": 1}, 404)', 404],
    ['return templates.TemplateResponse("x.html", {"request": 1})', 200],
    ["return templates.TemplateResponse(request, page, {}, 404)", 404],
    ["return templates.TemplateResponse(first, second)", 200],
    ["return templates.TemplateResponse(a, b, c, status_code=404)", 404],
  ])("reads %s as a %i", async (line, status) => {
    expect(await statusSent([line])).toEqual([status]);
  });

  it("reads the older order of TemplateResponse when the template's name is a constant", async () => {
    expect(
      await statusSent(["return templates.TemplateResponse(PAGE, {}, 404)"], {
        before: ['PAGE = "x.html"'],
      }),
    ).toEqual([404]);
  });

  it.each([
    'return templates.TemplateResponse("x.html", {}, other)',
    "return templates.TemplateResponse(first, second, third)",
    "return templates.TemplateResponse(first, second, third, 404)",
    "return templates.TemplateResponse(*arguments)",
  ])("claims no status for %s", async (line) => {
    expect(await statusSent([line])).toEqual([null]);
  });

  const HELPER = [
    "def not_found(request):",
    '    return templates.TemplateResponse(request, "x.html", {}, 404)',
  ];

  it.each([
    'return templates.TemplateResponse("x.html", {"request": 1}, 404)',
    'return templates.TemplateResponse(request, "x.html", {}, 404)',
    "return not_found(request)",
    'return JSONResponse({}, 404) if api else templates.TemplateResponse("x.html", {}, 404)',
  ])("gives the 404 of %s low confidence", async (line) => {
    expect(await transitionsOf([line], { before: HELPER })).toEqual([
      {
        status: 404,
        confidence: {
          source: "inferred_static",
          level: "low",
          reason: expect.stringContaining("in 0.29 and in 1.0"),
        },
      },
    ]);
  });

  it.each<[string, number]>([
    [
      'return templates.TemplateResponse(request, "x.html", {}, status_code=404)',
      404,
    ],
    [
      'return templates.TemplateResponse("x.html", {"request": 1}, status_code=404)',
      404,
    ],
    [
      'return templates.TemplateResponse(name="x.html", context={}, status_code=404)',
      404,
    ],
    ['return templates.TemplateResponse(request, "x.html", {})', 200],
    ['return templates.TemplateResponse("x.html", {"request": 1})', 200],
    ['return JSONResponse({"e": 1}, 404)', 404],
  ])("has no doubt about %s", async (line, status) => {
    expect(await transitionsOf([line])).toEqual([
      { status, confidence: undefined },
    ]);
  });

  it("has no doubt about a status set after the template response was built", async () => {
    expect(
      await transitionsOf([
        'resp = templates.TemplateResponse("x.html", {}, 404)',
        "resp.status_code = 410",
        "return resp",
      ]),
    ).toEqual([{ status: 410, confidence: undefined }]);
  });

  it("sends the response's own 200, whatever status the decorator states", async () => {
    expect(
      await statusSent(['return JSONResponse({"ok": True})'], {
        decorator: ", status_code=201",
      }),
    ).toEqual([200]);
  });

  it("keeps the default of a redirect built into a name and changed before it's returned", async () => {
    expect(
      await statusSent([
        'resp = RedirectResponse("/x")',
        'resp.set_cookie("seen", "1")',
        "return resp",
      ]),
    ).toEqual([307]);
  });

  it("sends a returned value with the default status of the decorator's response_class", async () => {
    expect(
      await statusSent(['return "/x"'], {
        decorator: ", response_class=RedirectResponse",
      }),
    ).toEqual([307]);
    expect(
      await statusSent(['return "/x"'], {
        decorator: ", response_class=RedirectResponse, status_code=302",
      }),
    ).toEqual([302]);
    expect(
      await statusSent(['return "hello"'], {
        decorator: ", response_class=ProjectResponse",
      }),
    ).toEqual([200]);
  });

  it("reads a project subclass by what reaches the library's constructor", async () => {
    const before = [
      "class Teapot(JSONResponse):",
      "    def __init__(self, content):",
      "        super().__init__(content, status_code=418)",
      "",
      "class Pretty(JSONResponse):",
      "    pass",
      "",
      "class Open(JSONResponse):",
      "    def __init__(self, content, **rest):",
      "        super().__init__(content, **rest)",
    ];
    expect(await statusSent(["return Teapot({})"], { before })).toEqual([418]);
    expect(await statusSent(["return Pretty({}, 409)"], { before })).toEqual([
      409,
    ]);
    expect(await statusSent(["return Pretty({})"], { before })).toEqual([200]);
    expect(await statusSent(["return Open({})"], { before })).toEqual([null]);
  });

  it("claims no status it can't tell: keywords spread into the call, or a conditional whose sides differ", async () => {
    expect(await statusSent(["return JSONResponse({}, **options)"])).toEqual([
      null,
    ]);
    expect(
      await statusSent([
        "return JSONResponse({}, 200) if ready() else JSONResponse({}, 503)",
      ]),
    ).toEqual([null]);
    expect(
      await statusSent([
        "return JSONResponse({}, 404) if ready() else PlainTextResponse('', 404)",
      ]),
    ).toEqual([404]);
  });
});

describe("a plain value a route returns beside a response it builds", () => {
  const beside = (built: string, ...rest: readonly string[]) => [
    "if hidden():",
    `    return ${built}`,
    ...rest,
  ];
  const NOT_FOUND = 'JSONResponse({"error": "hidden"}, 404)';
  const DICT = 'return {"name": "x"}';

  it.each<[string, string, unknown]>([
    ["a status by position", NOT_FOUND, 404],
    ["a status by keyword", "JSONResponse({}, status_code=404)", 404],
    ["a redirect", 'RedirectResponse("/login")', 307],
    ["the class's default status", 'JSONResponse({"error": "hidden"})', 200],
    ["a status suss can't read", "JSONResponse({}, chosen())", null],
  ])("sends 200 beside %s", async (_what, built, status) => {
    expect(await statusSent(beside(built, DICT))).toEqual([status, 200]);
  });

  it("sends the decorator's status, or none when suss can't read it", async () => {
    const sent = (decorator: string) =>
      statusSent(beside(NOT_FOUND, DICT), { decorator });

    expect(await sent(", status_code=201")).toEqual([404, 201]);
    expect(await sent(", status_code=chosen()")).toEqual([404, null]);
    expect(await sent(", response_class=RedirectResponse")).toEqual([404, 307]);
  });

  const HELPERS = [
    "class Item(BaseModel):",
    "    name: str",
    "",
    "def as_dict():",
    '    return {"name": "x"}',
    "",
    "def not_found():",
    "    return JSONResponse({}, 410)",
  ];

  it.each<[string, readonly string[], number]>([
    ["a dict in an else", ["else:", '    return {"name": "x"}'], 200],
    ["a dict in a variable", ['body = {"name": "x"}', "return body"], 200],
    ["a model", ['return Item(name="x")'], 200],
    ["None", ["return None"], 200],
    ["nothing", ["return"], 200],
    ["the end of the body", ['print("x")'], 200],
    ["what a project function builds", ["return as_dict()"], 200],
    ["what a function suss can't read returns", ["return service.find()"], 200],
    ["a response a project function builds", ["return not_found()"], 410],
  ])("sends the status of %s", async (_what, rest, status) => {
    expect(
      await statusSent(beside(NOT_FOUND, ...rest), { before: HELPERS }),
    ).toEqual([404, status]);
  });

  it("keeps two built responses, and one plain return, as they are", async () => {
    expect(
      await statusSent(beside(NOT_FOUND, "return JSONResponse({}, 200)")),
    ).toEqual([404, 200]);
    expect(await statusSent([DICT])).toEqual([200]);
  });
});

describe("a status set on the Response FastAPI hands a route", () => {
  it("sends it ahead of the decorator's, on the paths that set it, and not with a response the route builds", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fastapi-status-set-"));
    tempDirs.push(dir);
    fs.writeFileSync(
      path.join(dir, "main.py"),
      [
        "from fastapi import FastAPI, Response, status",
        "from fastapi.responses import JSONResponse",
        "",
        "app = FastAPI()",
        "",
        '@app.post("/accepted", status_code=201)',
        "def accepted(response: Response):",
        "    response.status_code = 202",
        '    return {"ok": True}',
        "",
        '@app.get("/maybe/{item_id}")',
        "def maybe(item_id: str, response: Response):",
        '    if item_id == "x":',
        "        response.status_code = status.HTTP_404_NOT_FOUND",
        '        return {"missing": True}',
        '    return {"ok": True}',
        "",
        '@app.get("/built")',
        "def built(response: Response):",
        "    response.status_code = 404",
        '    return JSONResponse({"ok": True}, status_code=200)',
        "",
      ].join("\n"),
    );
    const { summaries } = await extractPythonProject({
      files: findPythonFiles(dir),
      roots: [dir],
      packs: [fastapiFramework()],
      workspaceRoot: dir,
    });
    const statuses = Object.fromEntries(
      summaries.map((summary) => [
        summary.identity.name,
        summary.transitions.flatMap((t) =>
          t.output.type === "response" &&
          t.output.statusCode?.type === "literal"
            ? [t.output.statusCode.value]
            : [],
        ),
      ]),
    );
    expect(statuses).toEqual({
      accepted: [202],
      maybe: [404, 200],
      built: [200],
    });
  });
});
