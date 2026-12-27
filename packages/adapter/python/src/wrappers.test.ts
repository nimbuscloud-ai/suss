import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import {
  fastapiTestRoutes,
  fastapiTestWrappers,
} from "./__fixtures__/fastapiPattern.js";
import {
  flaskRestxTestRoutes,
  flaskRestxTestWrappers,
} from "./__fixtures__/flaskRestxPattern.js";
import { extractPythonProject, findPythonFiles } from "./project.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type {
  DecoratedClassRoute,
  DecoratedFunctionRoute,
  PythonPack,
} from "./pack.js";

const FIXTURE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../fixtures",
);

const fastapiLike: PythonPack = {
  name: "fastapi",
  protocol: "http",
  discovery: [
    {
      type: "decoratedFunctionRoute",
      importModule: ["fastapi"],
      routes: fastapiTestRoutes({ get: "GET", post: "POST", delete: "DELETE" }),
      pathParamSyntax: "braces",
      injectedParameterCallees: ["Depends", "Security"],
      defaultStatusCode: 200,
      statusCodeKeyword: "status_code",
      responseStatusCalls: [
        {
          callee: "fastapi.HTTPException",
          statusKeyword: "status_code",
          statusArgument: 0,
        },
      ],
      // As the pack lists them. Without the parents, a handler for
      // `ValueError` may catch the `HTTPException` a dependency raises.
      libraryExceptions: {
        "starlette.exceptions.HTTPException": {
          statusAttribute: "status_code",
        },
        "fastapi.HTTPException": {
          extends: "starlette.exceptions.HTTPException",
        },
      },
      responseConstructors: [
        {
          callee: "fastapi.responses.JSONResponse",
          statusKeyword: "status_code",
        },
      ],
      wrappers: fastapiTestWrappers(),
    },
  ],
};

const flaskRestxLike: PythonPack = {
  name: "flask-restx",
  protocol: "http",
  discovery: [
    {
      type: "decoratedClassRoute",
      importModule: ["flask_restx"],
      routes: flaskRestxTestRoutes(),
      pathParamSyntax: "flaskConverters",
      defaultStatusCode: 200,
      statusFromReturnedTuple: true,
      responseStatusCalls: [
        {
          callee: "flask.abort",
          statusArgument: 0,
          raisedClass: "werkzeug.exceptions.HTTPException",
          raisesOnlyListed: {},
        },
      ],
      libraryExceptions: {
        "werkzeug.exceptions.HTTPException": { statusAttribute: "code" },
        "werkzeug.exceptions.NotFound": {
          extends: "werkzeug.exceptions.HTTPException",
          status: 404,
        },
      },
      wrappers: flaskRestxTestWrappers(),
    },
  ],
};

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** FastAPI with Starlette's exception as a status call too, and the status constants, as the pack lists them. */
const fastapiWithExceptions: PythonPack = {
  ...fastapiLike,
  discovery: [
    {
      ...(fastapiLike.discovery[0] as DecoratedFunctionRoute),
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
      statusCodeConstants: { "fastapi.status.HTTP_404_NOT_FOUND": 404 },
    },
  ],
};

async function extractWritten(
  files: Record<string, string>,
  pack: PythonPack = fastapiLike,
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wrappers-"));
  tempDirs.push(dir);
  for (const [name, source] of Object.entries(files)) {
    const full = path.join(dir, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, source);
  }
  const { summaries } = await extractPythonProject({
    files: findPythonFiles(dir),
    roots: [dir],
    packs: [pack],
    workspaceRoot: dir,
  });
  return summaries;
}

async function extract(app: string, pack: PythonPack) {
  const dir = path.join(FIXTURE, app);
  const { summaries } = await extractPythonProject({
    files: findPythonFiles(dir),
    roots: [dir],
    packs: [pack],
    workspaceRoot: dir,
  });
  return summaries;
}

function routeFor(
  summaries: BehavioralSummary[],
  method: string,
  route: string,
): BehavioralSummary {
  const found = summaries.find((one) => {
    const semantics = one.identity.boundaryBinding?.semantics;
    return (
      semantics?.name === "rest" &&
      semantics.method === method &&
      semantics.path === route
    );
  });
  expect(found, `no route for ${method} ${route}`).toBeDefined();
  return found as BehavioralSummary;
}

function statusesOf(summary: BehavioralSummary): number[] {
  return summary.transitions.flatMap((transition) =>
    transition.output.type === "response" &&
    transition.output.statusCode?.type === "literal"
      ? [Number(transition.output.statusCode.value)]
      : [],
  );
}

/** Each status the summary sends, beside whether a handler only may have sent it. */
function statusesWithDoubtOf(summary: BehavioralSummary): [number, boolean][] {
  return summary.transitions.flatMap((transition) =>
    transition.output.type === "response" &&
    transition.output.statusCode?.type === "literal"
      ? [
          [
            Number(transition.output.statusCode.value),
            (transition.metadata?.wrappers as { catchUncertain?: boolean })
              ?.catchUncertain === true,
          ] as [number, boolean],
        ]
      : [],
  );
}

function wrappersOf(summary: BehavioralSummary): unknown {
  return summary.metadata?.wrappers;
}

function fromOf(summary: BehavioralSummary): (string | undefined)[] {
  return summary.transitions.map(
    (transition) =>
      (transition.metadata?.wrappers as { from?: { name: string } } | undefined)
        ?.from?.name,
  );
}

/** The fixture app's middleware, which Starlette runs outside every error handler but the one for `Exception`. */
const RATE_LIMIT = {
  file: "tenants_api/main.py",
  name: "rate_limit",
  outsideErrorHandlers: { exceptFor: ["builtins.Exception"] },
};

/** The fixture app's `@app.exception_handler(ValueError)`. */
const ON_VALUE_ERROR = {
  file: "tenants_api/main.py",
  name: "on_error",
  onThrow: true,
  catches: ["builtins.ValueError"],
  mayCatchUnreadClasses: true,
  picksNearestClass: true,
};

describe("FastAPI wrappers", () => {
  it("lists the app's dependency, the middleware, the router's and the route's own, then the error handler", async () => {
    const summaries = await extract("wrapped-routes-fastapi", fastapiLike);

    expect(wrappersOf(routeFor(summaries, "POST", "/v1/tenants"))).toEqual({
      applied: [
        RATE_LIMIT,
        { file: "tenants_api/dependencies.py", name: "require_caller" },
        { file: "tenants_api/dependencies.py", name: "require_tenant_header" },
        { file: "tenants_api/dependencies.py", name: "require_admin" },
        ON_VALUE_ERROR,
      ],
    });
    const appOnly = {
      applied: [
        RATE_LIMIT,
        { file: "tenants_api/dependencies.py", name: "require_caller" },
        ON_VALUE_ERROR,
      ],
    };
    expect(wrappersOf(routeFor(summaries, "GET", "/health"))).toEqual(appOnly);
    expect(wrappersOf(routeFor(summaries, "GET", "/admin/stats"))).toEqual(
      appOnly,
    );
  });

  it("gives each wrapper a summary of its own with the statuses it produces", async () => {
    const summaries = await extract("wrapped-routes-fastapi", fastapiLike);
    const byName = new Map(
      summaries.map((one) => [one.identity.name, statusesOf(one)]),
    );

    expect(byName.get("require_caller")).toEqual([401]);
    expect(byName.get("require_tenant_header")).toEqual([400]);
    expect(byName.get("require_admin")).toEqual([403]);
    expect(byName.get("rate_limit")).toEqual([429]);
    expect(byName.get("on_error")).toEqual([500]);
  });

  it("reports the wrappers' statuses as the route's own, in the order they run", async () => {
    const summaries = await extract("wrapped-routes-fastapi", fastapiLike);

    const read = routeFor(summaries, "GET", "/v1/tenants/{tenant_id}");
    expect(statusesOf(read)).toEqual([429, 401, 400, 404, 200]);
    expect(fromOf(read)).toEqual([
      "rate_limit",
      "require_caller",
      "require_tenant_header",
      undefined,
      undefined,
    ]);

    const create = routeFor(summaries, "POST", "/v1/tenants");
    expect(statusesOf(create)).toEqual([429, 401, 400, 403, 201, 500]);
    expect(fromOf(create)).toEqual([
      "rate_limit",
      "require_caller",
      "require_tenant_header",
      "require_admin",
      undefined,
      undefined,
      "on_error",
    ]);

    const remove = routeFor(summaries, "DELETE", "/v1/tenants/{tenant_id}");
    expect(statusesOf(remove)).toEqual([429, 401, 400, 403, 204]);
  });

  it("lists each dependency's response once, whatever its pass-through branches", async () => {
    const summaries = await extractWritten({
      "app/__init__.py": "",
      "app/main.py": [
        "from fastapi import Depends, FastAPI, HTTPException, Request",
        "",
        "",
        "def tag_request(request: Request):",
        "    if request.headers.get('x-trace') is None:",
        "        counted(request)",
        "    else:",
        "        traced(request)",
        "",
        "",
        "def require_caller(request: Request):",
        "    if request.headers.get('authorization') is None:",
        "        raise HTTPException(status_code=401, detail='unauthorized')",
        "    if request.headers.get('x-tenant') is None:",
        "        load_default(request)",
        "    else:",
        "        load_tenant(request)",
        "",
        "",
        "def counted(request): pass",
        "def traced(request): pass",
        "def load_default(request): pass",
        "def load_tenant(request): pass",
        "",
        "",
        "app = FastAPI(dependencies=[Depends(tag_request), Depends(require_caller)])",
        "",
        "",
        "@app.get('/orders')",
        "def orders(request: Request):",
        "    if request.query_params.get('id') is None:",
        "        raise HTTPException(status_code=404, detail='not found')",
        "    return {'ok': True}",
        "",
      ].join("\n"),
    });

    // Pairing two branching pass-throughs off against the route would
    // give four copies of each of its own two outcomes.
    const orders = routeFor(summaries, "GET", "/orders");
    expect(statusesOf(orders)).toEqual([401, 404, 200]);
    expect(fromOf(orders)).toEqual(["require_caller", undefined, undefined]);
  });

  it("gives a route written in another file on an imported router that router's dependency", async () => {
    const summaries = await extract("wrapped-routes-fastapi", fastapiLike);

    const audit = routeFor(summaries, "GET", "/v1/tenants/{tenant_id}/audit");
    expect(wrappersOf(audit)).toEqual({
      applied: [
        RATE_LIMIT,
        { file: "tenants_api/dependencies.py", name: "require_caller" },
        { file: "tenants_api/dependencies.py", name: "require_tenant_header" },
        ON_VALUE_ERROR,
      ],
    });
    expect(statusesOf(audit)).toEqual([429, 401, 400, 200]);
  });

  it("gives a route the dependencies of each include_router above it and of the routers it is mounted onto", async () => {
    const summaries = await extractWritten({
      "app/auth.py": [
        "from fastapi import HTTPException",
        "",
        "Unauthenticated = HTTPException(status_code=401)",
        "",
        "def current_user(token: str):",
        "    if not token:",
        "        raise Unauthenticated",
        "    return token",
        "",
        "def tenant_exists(tenant: str):",
        "    if tenant == 'gone':",
        "        raise HTTPException(status_code=404)",
        "",
      ].join("\n"),
      "app/orders.py": [
        "from fastapi import APIRouter",
        "",
        "router = APIRouter()",
        "",
        '@router.get("/orders")',
        "def list_orders():",
        "    return []",
        "",
      ].join("\n"),
      "app/main.py": [
        "from fastapi import APIRouter, Depends, FastAPI",
        "from app.auth import current_user, tenant_exists",
        "from app.orders import router as orders_router",
        "",
        "app = FastAPI()",
        'tenant_router = APIRouter(prefix="/{tenant}", dependencies=[Depends(tenant_exists)])',
        "tenant_router.include_router(orders_router)",
        "app.include_router(tenant_router, dependencies=[Depends(current_user)])",
        "",
      ].join("\n"),
    });

    const orders = routeFor(summaries, "GET", "/{tenant}/orders");
    expect(wrappersOf(orders)).toEqual({
      applied: [
        { file: "app/auth.py", name: "current_user" },
        { file: "app/auth.py", name: "tenant_exists" },
      ],
    });
    expect(statusesOf(orders)).toEqual([401, 404, 200]);
  });

  it("adds the validation response for a path parameter only a dependency declares", async () => {
    const validating: PythonPack = {
      ...fastapiLike,
      discovery: [
        {
          ...fastapiLike.discovery[0],
          validationFailureStatus: 422,
          parameterSources: { Query: { role: "queryParams" } },
        } as PythonPack["discovery"][number],
      ],
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wrappers-"));
    tempDirs.push(dir);
    fs.mkdirSync(path.join(dir, "app"));
    fs.writeFileSync(
      path.join(dir, "app/main.py"),
      [
        "from fastapi import APIRouter, Depends, FastAPI, HTTPException, Query",
        "",
        "def tenant_exists(tenant: int):",
        "    if tenant == 0:",
        "        raise HTTPException(status_code=404)",
        "",
        "app = FastAPI()",
        'checked =APIRouter(prefix="/{tenant}", dependencies=[Depends(tenant_exists)])',
        'unchecked = APIRouter(prefix="/{region}")',
        "",
        "def paging(page: int = Query(1)):",
        "    return page",
        "",
        '@unchecked.get("/history", dependencies=[Depends(paging)])',
        "def list_history():",
        "    return []",
        "",
        '@checked.get("/orders")',
        "def list_orders():",
        "    return []",
        "",
        '@unchecked.get("/stock")',
        "def list_stock():",
        "    return []",
        "",
        "app.include_router(checked)",
        "app.include_router(unchecked)",
        "",
      ].join("\n"),
    );
    const { summaries } = await extractPythonProject({
      files: findPythonFiles(dir),
      roots: [dir],
      packs: [validating],
      workspaceRoot: dir,
    });

    expect(statusesOf(routeFor(summaries, "GET", "/{tenant}/orders"))).toEqual([
      404, 422, 200,
    ]);
    expect(statusesOf(routeFor(summaries, "GET", "/{region}/stock"))).toEqual([
      200,
    ]);
    expect(statusesOf(routeFor(summaries, "GET", "/{region}/history"))).toEqual(
      [422, 200],
    );
  });

  it("lists the statuses responses= declares on the app, the mounts, the routers and the route", async () => {
    const declaring: PythonPack = {
      ...fastapiLike,
      discovery: [
        {
          ...fastapiLike.discovery[0],
          responsesKeyword: "responses",
        } as PythonPack["discovery"][number],
      ],
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wrappers-"));
    tempDirs.push(dir);
    fs.writeFileSync(
      path.join(dir, "main.py"),
      [
        "from fastapi import APIRouter, FastAPI",
        "",
        "app = FastAPI(responses={500: {}})",
        "api = APIRouter(responses={400: {}, 401: {}})",
        "orders = APIRouter()",
        "",
        '@orders.get("/orders", responses={409: {}, "default": {}})',
        "def list_orders():",
        "    return []",
        "",
        "api.include_router(orders, responses={403: {}})",
        'app.include_router(api, prefix="/v1")',
        "",
      ].join("\n"),
    );
    const { summaries } = await extractPythonProject({
      files: findPythonFiles(dir),
      roots: [dir],
      packs: [declaring],
      workspaceRoot: dir,
    });

    const route = routeFor(summaries, "GET", "/v1/orders");
    expect(
      (route.metadata?.http as { declaredStatuses?: number[] })
        .declaredStatuses,
    ).toEqual([400, 401, 403, 409, 500]);
  });

  it("gives a router mounted two ways none of the dependencies above it", async () => {
    const summaries = await extractWritten({
      "app/main.py": [
        "from fastapi import APIRouter, Depends, FastAPI, HTTPException",
        "",
        "def current_user(token: str):",
        "    if not token:",
        "        raise HTTPException(status_code=401)",
        "",
        "app = FastAPI()",
        "router = APIRouter()",
        "",
        '@router.get("/orders")',
        "def list_orders():",
        "    return []",
        "",
        'app.include_router(router, prefix="/a", dependencies=[Depends(current_user)])',
        'app.include_router(router, prefix="/b")',
        "",
      ].join("\n"),
    });

    const open = routeFor(summaries, "GET", "/b/orders");
    expect(wrappersOf(open)).toBeUndefined();
  });

  it("reads a dependency written inside Annotated[...] the same as one written as a default", async () => {
    const summaries = await extract("wrapped-routes-fastapi", fastapiLike);

    const remove = routeFor(summaries, "DELETE", "/v1/tenants/{tenant_id}");
    expect(wrappersOf(remove)).toEqual({
      applied: [
        RATE_LIMIT,
        { file: "tenants_api/dependencies.py", name: "require_caller" },
        { file: "tenants_api/dependencies.py", name: "require_tenant_header" },
        { file: "tenants_api/dependencies.py", name: "require_admin" },
        ON_VALUE_ERROR,
      ],
    });
  });

  it("reads a dependency behind a type alias to Annotated[...], in this file or an imported one", async () => {
    const summaries = await extractWritten({
      "app/__init__.py": "",
      "app/deps.py": [
        "from typing import Annotated",
        "from fastapi import Depends",
        "",
        "",
        "def current_user():",
        "    return 'u1'",
        "",
        "",
        "CurrentUser = Annotated[str, Depends(current_user)]",
        "",
      ].join("\n"),
      "app/main.py": [
        "from typing import Annotated",
        "from fastapi import Depends, FastAPI",
        "",
        "from app.deps import CurrentUser",
        "",
        "app = FastAPI()",
        "",
        "",
        "def current_team():",
        "    return 't1'",
        "",
        "",
        "CurrentTeam = Annotated[str, Depends(current_team)]",
        "",
        "",
        '@app.get("/orders")',
        "def list_orders(user: CurrentUser, team: CurrentTeam):",
        "    return []",
        "",
      ].join("\n"),
    });

    const orders = routeFor(summaries, "GET", "/orders");
    expect(wrappersOf(orders)).toEqual({
      applied: [
        { file: "app/deps.py", name: "current_user" },
        { file: "app/main.py", name: "current_team" },
      ],
    });
  });

  it("registers nothing off an app a factory in another module builds", async () => {
    const summaries = await extractWritten({
      "app/__init__.py": "",
      "app/factory.py": [
        "from fastapi import Depends, FastAPI",
        "",
        "",
        "def tag_request(): pass",
        "",
        "",
        "def create_app():",
        "    return FastAPI(dependencies=[Depends(tag_request)])",
        "",
      ].join("\n"),
      "app/main.py": [
        "from app.factory import create_app",
        "",
        "app = create_app()",
        "",
        "",
        "@app.get('/orders')",
        "def orders():",
        "    return {'ok': True}",
        "",
      ].join("\n"),
    });

    // The dependency list is written on the call, and that call is in
    // the other file.
    expect(wrappersOf(routeFor(summaries, "GET", "/orders"))).toBeUndefined();
  });

  it("registers no middleware on an app another file builds, whether imported or handed to a function", async () => {
    const summaries = await extractWritten({
      "app/__init__.py": "",
      "app/handlers.py": [
        "from fastapi import FastAPI",
        "",
        "",
        "def register(app: FastAPI):",
        "    @app.exception_handler(ValueError)",
        "    async def handed(request, exc):",
        "        return None",
        "",
      ].join("\n"),
      "app/hooks.py": [
        "from app.main import app",
        "",
        "",
        "@app.middleware('http')",
        "async def imported(request, call_next):",
        "    return await call_next(request)",
        "",
      ].join("\n"),
      "app/main.py": [
        "from fastapi import FastAPI",
        "from app.handlers import register",
        "",
        "app = FastAPI()",
        "register(app)",
        "",
        "",
        "@app.get('/orders')",
        "def orders():",
        "    return {'ok': True}",
        "",
      ].join("\n"),
    });

    expect(wrappersOf(routeFor(summaries, "GET", "/orders"))).toBeUndefined();
    expect(summaries.map((one) => one.identity.name)).not.toContain("handed");
  });

  it("reads a list's Depends through the library's import, under any name, and a dependency written alone", async () => {
    const summaries = await extractWritten({
      "app/main.py": [
        "from fastapi import FastAPI, Depends as Needs",
        "from other.lib import Depends",
        "",
        "",
        "def tag_request():",
        "    return None",
        "",
        "",
        "def unrelated():",
        "    return None",
        "",
        "",
        "app = FastAPI(dependencies=[Needs(tag_request), Depends(unrelated)])",
        "",
        "",
        "@app.get('/orders', dependencies=Needs(tag_request))",
        "def orders():",
        "    return {'ok': True}",
        "",
      ].join("\n"),
    });

    expect(wrappersOf(routeFor(summaries, "GET", "/orders"))).toEqual({
      applied: [{ file: "app/main.py", name: "tag_request" }],
    });
  });

  it("notes an unread dependency on the app, a router, a mount, a decorator or a parameter", async () => {
    const summaries = await extractWritten({
      "app/__init__.py": "",
      "app/deps.py": [
        "from typing import Annotated",
        "from fastapi import Depends",
        "from external_auth import ExternalPermission",
        "",
        "SensitiveGuard = Annotated[None, Depends(ExternalPermission('sensitive'))]",
        "",
      ].join("\n"),
      "app/main.py": [
        "from typing import Annotated",
        "from fastapi import APIRouter, Depends, FastAPI, Security",
        "from external_auth import ExternalPermission",
        "from app.deps import SensitiveGuard",
        "",
        "app = FastAPI()",
        "is_sensitive = ExternalPermission('sensitive')",
        "",
        "router = APIRouter(dependencies=[Depends(ExternalPermission('sensitive'))])",
        "",
        "@router.get('/on-router')",
        "def on_router():",
        "    return {'ok': True}",
        "",
        "app.include_router(router)",
        "",
        "mounted = APIRouter()",
        "",
        "@mounted.get('/on-mount')",
        "def on_mount():",
        "    return {'ok': True}",
        "",
        "app.include_router(mounted, dependencies=[Depends(is_sensitive)])",
        "",
        "@app.get('/on-route', dependencies=[Security(ExternalPermission('sensitive'))])",
        "def on_route():",
        "    return {'ok': True}",
        "",
        "@app.get('/on-param')",
        "def on_param(_=Depends(dependency=is_sensitive), __: SensitiveGuard = None):",
        "    return {'ok': True}",
        "",
        "@app.get('/on-bare')",
        "def on_bare(x=Depends()):",
        "    return {'ok': True}",
        "",
      ].join("\n"),
    });

    const gapDescriptions = (path: string) =>
      routeFor(summaries, "GET", path).gaps.map((gap) => gap.description);

    expect(gapDescriptions("/on-router")).toEqual([
      "The dependency ExternalPermission('sensitive') runs before this route's handler and may respond first. suss didn't read it, so any response it sends is missing from this summary",
    ]);
    expect(gapDescriptions("/on-mount")).toEqual([
      "The dependency is_sensitive runs before this route's handler and may respond first. suss didn't read it, so any response it sends is missing from this summary",
    ]);
    expect(gapDescriptions("/on-route")).toEqual([
      "The dependency ExternalPermission('sensitive') runs before this route's handler and may respond first. suss didn't read it, so any response it sends is missing from this summary",
    ]);
    expect(gapDescriptions("/on-param")).toEqual([
      "The dependency is_sensitive runs before this route's handler and may respond first. suss didn't read it, so any response it sends is missing from this summary",
      "The dependency ExternalPermission('sensitive') runs before this route's handler and may respond first. suss didn't read it, so any response it sends is missing from this summary",
    ]);
    expect(gapDescriptions("/on-bare")).toEqual([
      "The dependency Depends() runs before this route's handler and may respond first. suss didn't read it, so any response it sends is missing from this summary",
    ]);
  });

  it("follows a callable instance dependency into its class __call__ across router, mount, decorator and parameter", async () => {
    const validating: PythonPack = {
      ...fastapiLike,
      discovery: [
        {
          ...fastapiLike.discovery[0],
          validationFailureStatus: 422,
          parameterSources: { Query: { role: "queryParams" } },
        } as PythonPack["discovery"][number],
      ],
    };
    const summaries = await extractWritten(
      {
        "app/__init__.py": "",
        "app/deps.py": [
          "from typing import Annotated",
          "from fastapi import Depends, HTTPException, Request",
          "",
          "class RoleGuard:",
          "    def __init__(self, required: str):",
          "        self.required = required",
          "    def __call__(self, request: Request, version: int):",
          "        if request.headers.get('x-role') != self.required:",
          "            raise HTTPException(status_code=403)",
          "",
          "AdminGuard = Annotated[None, Depends(RoleGuard('admin'))]",
          "",
        ].join("\n"),
        "app/main.py": [
          "from fastapi import APIRouter, Depends, FastAPI, Security",
          "from app.deps import AdminGuard, RoleGuard",
          "",
          "app = FastAPI()",
          "require_admin = RoleGuard('admin')",
          "",
          "router = APIRouter(dependencies=[Depends(RoleGuard('admin'))])",
          "",
          "@router.get('/on-router')",
          "def on_router():",
          "    return {'ok': True}",
          "",
          "app.include_router(router)",
          "",
          "@app.get('/on-route', dependencies=[Security(require_admin)])",
          "def on_route():",
          "    return {'ok': True}",
          "",
          "@app.get('/on-param')",
          "def on_param(_: AdminGuard = None):",
          "    return {'ok': True}",
          "",
        ].join("\n"),
      },
      validating,
    );

    for (const path of ["/on-router", "/on-route", "/on-param"]) {
      const route = routeFor(summaries, "GET", path);
      expect(statusesOf(route)).toEqual([403, 422, 200]);
      expect(route.gaps).toEqual([]);
    }
  });

  it("follows a project class dependency into its __init__ and composes what it raises", async () => {
    const summaries = await extractWritten({
      "app/__init__.py": "",
      "app/perms.py": [
        "from typing import Annotated, Generic, TypeVar",
        "from fastapi import HTTPException, Request",
        "from somewhere import UnreadBase",
        "",
        "T = TypeVar('T')",
        "",
        "class BasePermission(Generic[T]):",
        "    def __init__(self, request: Request):",
        "        if request.headers.get('x-role') != 'owner':",
        "            raise HTTPException(status_code=403)",
        "",
        "class OwnerPermission(BasePermission[str]):",
        "    pass",
        "",
        "OwnerAlias = Annotated[OwnerPermission, 'owner']",
        "",
        "class ExternalChild(UnreadBase):",
        "    pass",
        "",
        "class GrandChild(ExternalChild):",
        "    pass",
        "",
      ].join("\n"),
      "app/main.py": [
        "from typing import Annotated",
        "from fastapi import Depends, FastAPI",
        "from .perms import GrandChild, OwnerAlias, OwnerPermission",
        "",
        "app = FastAPI()",
        "",
        "@app.get('/guarded')",
        "def guarded(_: Annotated[OwnerAlias, Depends()]):",
        "    return {'ok': True}",
        "",
        "@app.get('/external-base')",
        "def external_base(_: GrandChild = Depends()):",
        "    return {'ok': True}",
        "",
      ].join("\n"),
    });

    const guarded = routeFor(summaries, "GET", "/guarded");
    expect(statusesOf(guarded)).toEqual([403, 200]);
    expect(guarded.gaps).toEqual([]);

    const externalBase = routeFor(summaries, "GET", "/external-base");
    expect(externalBase.gaps.map((g) => g.description)).toEqual([
      "The dependency GrandChild runs before this route's handler and may respond first. suss didn't read it, so any response it sends is missing from this summary",
    ]);
  });

  it("handles bare, empty, non-call, and project-callee dependency defaults and lists", async () => {
    const summaries = await extractWritten({
      "app/__init__.py": "",
      "app/main.py": [
        "from fastapi import Depends, FastAPI",
        "from other.lib import Depends as OtherDepends",
        "from somewhere import dynamic_list",
        "from .missing import Depends as UnknownDepends",
        "",
        "app = FastAPI()",
        "raw_dep = object()",
        "",
        "def make_default():",
        "    return 1",
        "",
        "class LocalValue:",
        "    pass",
        "",
        "@app.get('/empty-list', dependencies=[])",
        "def empty_list(a=make_default(), b=LocalValue()):",
        "    return {'ok': True}",
        "",
        "@app.get('/other-alone', dependencies=OtherDepends(make_default))",
        "def other_alone():",
        "    return {'ok': True}",
        "",
        "@app.get('/unknown-alone', dependencies=UnknownDepends(make_default))",
        "def unknown_alone():",
        "    return {'ok': True}",
        "",
        "@app.get('/dynamic-deps', dependencies=dynamic_list)",
        "def dynamic_deps():",
        "    return {'ok': True}",
        "",
        "@app.get('/raw-item', dependencies=[raw_dep])",
        "def raw_item():",
        "    return {'ok': True}",
        "",
      ].join("\n"),
    });

    expect(routeFor(summaries, "GET", "/empty-list").gaps).toEqual([]);
    expect(routeFor(summaries, "GET", "/other-alone").gaps).toEqual([]);
    expect(
      routeFor(summaries, "GET", "/unknown-alone").gaps.map(
        (g) => g.description,
      ),
    ).toEqual([
      "The dependency UnknownDepends(make_default) runs before this route's handler and may respond first. suss didn't read it, so any response it sends is missing from this summary",
    ]);
    expect(
      routeFor(summaries, "GET", "/dynamic-deps").gaps.map(
        (g) => g.description,
      ),
    ).toEqual([
      "The dependency dynamic_list runs before this route's handler and may respond first. suss didn't read it, so any response it sends is missing from this summary",
    ]);
    expect(
      routeFor(summaries, "GET", "/raw-item").gaps.map((g) => g.description),
    ).toEqual([
      "The dependency raw_dep runs before this route's handler and may respond first. suss didn't read it, so any response it sends is missing from this summary",
    ]);
  });

  it("follows re-exported, aliased, and module-qualified Depends in parameters and notes unresolved Depends imports", async () => {
    const fastapiWithValidation: PythonPack = {
      ...fastapiLike,
      discovery: [
        {
          ...(fastapiLike.discovery[0] as DecoratedFunctionRoute),
          injectedParameterTypes: ["fastapi.Request"],
          validationFailureStatus: 422,
          requestChecks: {
            constraintKeywords: [],
            defaultKeywords: [],
            narrowTypes: [],
            pathConverters: {},
            dependencyKeyword: "dependency",
            checkedDependencies: {},
            uncheckedDependencyModules: [],
          },
        },
      ],
    };

    const summaries = await extractWritten(
      {
        "app/__init__.py": "",
        "app/common.py": [
          "from fastapi import Depends, HTTPException, Request",
          "from somewhere import library_guard",
          "",
          "def signed_in(request: Request):",
          "    if 'x-user' not in request.headers:",
          "        raise HTTPException(status_code=401)",
          "",
          "class Role:",
          "    def __init__(self, required: str):",
          "        self.required = required",
          "    def __call__(self, request: Request):",
          "        if request.headers.get('x-role') != self.required:",
          "            raise HTTPException(status_code=403)",
          "",
        ].join("\n"),
        "app/main.py": [
          "import fastapi",
          "from typing import Annotated",
          "from fastapi import FastAPI, Depends as D",
          "from other.lib import Depends as OtherDepends",
          "from .common import Depends, Role, library_guard, signed_in",
          "from .missing import Depends as UnknownDepends",
          "",
          "app = FastAPI()",
          "",
          "@app.get('/reexported-list', dependencies=[Depends(signed_in)])",
          "def reexported_list():",
          "    return {'ok': True}",
          "",
          "@app.get('/reexported-parameter')",
          "def reexported_parameter(user=Depends(signed_in)):",
          "    return {'ok': True}",
          "",
          "@app.get('/reexported-unread')",
          "def reexported_unread(user=Depends(library_guard)):",
          "    return {'ok': True}",
          "",
          "@app.get('/aliased')",
          "def aliased(user=D(signed_in)):",
          "    return {'ok': True}",
          "",
          "@app.get('/through-the-module')",
          "def through_the_module(user=fastapi.Depends(Role('admin'))):",
          "    return {'ok': True}",
          "",
          "@app.get('/through-the-module-annotated')",
          "def through_the_module_annotated(user: Annotated[None, fastapi.Depends(Role('admin'))]):",
          "    return {'ok': True}",
          "",
          "@app.get('/unread')",
          "def unread(user=D(library_guard)):",
          "    return {'ok': True}",
          "",
          "@app.get('/unknown-depends-param')",
          "def unknown_depends_param(user=UnknownDepends(signed_in)):",
          "    return {'ok': True}",
          "",
          "@app.get('/unknown-depends-list', dependencies=[UnknownDepends(signed_in)])",
          "def unknown_depends_list():",
          "    return {'ok': True}",
          "",
          "@app.get('/other-lib-param')",
          "def other_lib_param(user=OtherDepends(signed_in)):",
          "    return {'ok': True}",
          "",
        ].join("\n"),
      },
      fastapiWithValidation,
    );

    const checkRoute = (path: string) => {
      const route = routeFor(summaries, "GET", path);
      return {
        statuses: statusesOf(route),
        low422:
          route.transitions.find(
            (t) =>
              t.output.type === "response" &&
              t.output.statusCode?.type === "literal" &&
              t.output.statusCode.value === 422,
          )?.confidence?.level === "low",
        gaps: route.gaps.map((g) => g.description),
      };
    };

    expect(checkRoute("/reexported-list")).toEqual({
      statuses: [401, 200],
      low422: false,
      gaps: [],
    });
    expect(checkRoute("/reexported-parameter")).toEqual({
      statuses: [401, 200],
      low422: false,
      gaps: [],
    });
    expect(checkRoute("/aliased")).toEqual({
      statuses: [401, 200],
      low422: false,
      gaps: [],
    });
    expect(checkRoute("/reexported-unread")).toEqual({
      statuses: [422, 200],
      low422: true,
      gaps: [
        "The dependency library_guard runs before this route's handler and may respond first. suss didn't read it, so any response it sends is missing from this summary",
      ],
    });
    expect(checkRoute("/unread")).toEqual({
      statuses: [422, 200],
      low422: true,
      gaps: [
        "The dependency library_guard runs before this route's handler and may respond first. suss didn't read it, so any response it sends is missing from this summary",
      ],
    });
    expect(checkRoute("/through-the-module")).toEqual({
      statuses: [403, 200],
      low422: false,
      gaps: [],
    });
    expect(checkRoute("/through-the-module-annotated")).toEqual({
      statuses: [403, 200],
      low422: false,
      gaps: [],
    });
    expect(checkRoute("/unknown-depends-param").gaps).toEqual([
      "The dependency UnknownDepends(signed_in) runs before this route's handler and may respond first. suss didn't read it, so any response it sends is missing from this summary",
    ]);
    expect(checkRoute("/unknown-depends-list").gaps).toEqual([
      "The dependency UnknownDepends(signed_in) runs before this route's handler and may respond first. suss didn't read it, so any response it sends is missing from this summary",
    ]);
    expect(checkRoute("/other-lib-param")).toEqual({
      statuses: [200],
      low422: false,
      gaps: [],
    });
  });
});

describe("decorators written on a route's function", () => {
  const ROUTES = [
    "from functools import wraps",
    "from fastapi import FastAPI, HTTPException",
    "from slowapi import Limiter",
    "",
    "app = FastAPI()",
    "limiter = Limiter(key_func=lambda request: 'caller')",
    "",
    "def require_admin(fn):",
    "    @wraps(fn)",
    "    async def wrapper(*args, **kwargs):",
    "        if kwargs.get('token') != 'admin':",
    "            raise HTTPException(status_code=403)",
    "        return await fn(*args, **kwargs)",
    "    return wrapper",
    "",
    "@limiter.limit('5/minute')",
    "@app.get('/above')",
    "async def above(token: str):",
    "    return {'ok': True}",
    "",
    "@app.get('/limited')",
    "@limiter.limit('5/minute')",
    "async def limited(token: str):",
    "    return {'ok': True}",
    "",
    "@app.get('/admin')",
    "@require_admin",
    "async def admin(token: str):",
    "    return {'admin': True}",
    "",
  ].join("\n");

  it("records a library's decorator below the route's as a layer the run did not read", async () => {
    const summaries = await extractWritten({ "app/main.py": ROUTES });

    expect(wrappersOf(routeFor(summaries, "GET", "/limited"))).toEqual({
      applied: [{ file: "slowapi", name: "limiter.limit" }],
    });
  });

  it("composes the closure the project's own decorator hands back into the route", async () => {
    const summaries = await extractWritten({ "app/main.py": ROUTES });
    const admin = routeFor(summaries, "GET", "/admin");

    expect(wrappersOf(admin)).toEqual({
      applied: [{ file: "app/main.py", name: "require_admin(fn)" }],
    });
    expect(statusesOf(admin)).toEqual([403, 200]);
    expect(fromOf(admin)).toEqual(["require_admin(fn)", undefined]);
    const closure = summaries.find(
      (one) => one.identity.name === "require_admin(fn)",
    );
    expect(
      closure?.transitions.map((transition) => transition.output),
    ).toContainEqual({ type: "delegate", to: "fn" });
  });

  it("records a project decorator whose closure keeps going after the call with no summary behind it", async () => {
    const summaries = await extractWritten({
      "app/main.py": [
        "from fastapi import FastAPI",
        "",
        "app = FastAPI()",
        "",
        "def logged(fn):",
        "    async def wrapper(*args, **kwargs):",
        "        result = await fn(*args, **kwargs)",
        "        if result is None:",
        "            return {'missing': True}",
        "        return result",
        "    return wrapper",
        "",
        "@app.get('/logged')",
        "@logged",
        "async def logged_route():",
        "    return {'ok': True}",
        "",
      ].join("\n"),
    });

    expect(wrappersOf(routeFor(summaries, "GET", "/logged"))).toEqual({
      applied: [{ file: "app/main.py", name: "logged(fn)" }],
    });
    expect(summaries.some((one) => one.identity.name === "logged(fn)")).toBe(
      false,
    );
  });

  it("records a project decorator it cannot read through with no summary behind it", async () => {
    const summaries = await extractWritten({
      "app/main.py": [
        "import functools",
        "from fastapi import FastAPI",
        "",
        "app = FastAPI()",
        "",
        "def traced(fn):",
        "    return functools.partial(fn)",
        "",
        "REGISTRY = []",
        "",
        "def registered(fn):",
        "    REGISTRY.append(fn)",
        "    return fn",
        "",
        "@app.get('/traced')",
        "@traced",
        "async def traced_route():",
        "    return {'ok': True}",
        "",
        "@app.get('/registered')",
        "@registered",
        "async def registered_route():",
        "    return {'ok': True}",
        "",
      ].join("\n"),
    });

    expect(wrappersOf(routeFor(summaries, "GET", "/traced"))).toEqual({
      applied: [{ file: "app/main.py", name: "traced(fn)" }],
    });
    expect(wrappersOf(routeFor(summaries, "GET", "/registered"))).toEqual({
      applied: [{ file: "app/main.py", name: "registered(fn)" }],
    });
    expect(summaries.some((one) => one.identity.name === "traced(fn)")).toBe(
      false,
    );
  });

  it("leaves out a decorator above the route's, which wraps the function after the library has it", async () => {
    const summaries = await extractWritten({ "app/main.py": ROUTES });

    expect(wrappersOf(routeFor(summaries, "GET", "/above"))).toBeUndefined();
  });
});

describe("flask-restx wrappers", () => {
  it("lists the app's before_request hook and the API's error handler", async () => {
    const summaries = await extract("wrapped-routes-flask", flaskRestxLike);

    expect(wrappersOf(routeFor(summaries, "POST", "/v1/tenants"))).toEqual({
      applied: [
        { file: "tenants_api/main.py", name: "require_caller" },
        {
          file: "tenants_api/main.py",
          name: "on_error",
          onThrow: true,
          catches: ["builtins.ValueError"],
          mayCatchUnreadClasses: true,
        },
      ],
    });
  });

  it("reports the hook's 401 and the handler's 500 as the resource's own", async () => {
    const summaries = await extract("wrapped-routes-flask", flaskRestxLike);
    const byName = new Map(
      summaries.map((one) => [one.identity.name, statusesOf(one)]),
    );
    expect(byName.get("require_caller")).toEqual([401]);
    expect(byName.get("on_error")).toEqual([500]);

    expect(
      statusesOf(routeFor(summaries, "GET", "/v1/tenants/{tenant_id}")),
    ).toEqual([401, 404, 200]);
    expect(statusesOf(routeFor(summaries, "POST", "/v1/tenants"))).toEqual([
      401, 201, 500,
    ]);
  });

  it("may send the handler's 500 for an abort whose class the pack doesn't list", async () => {
    const pattern = flaskRestxLike.discovery[0] as DecoratedClassRoute;
    const unlisted: PythonPack = {
      ...flaskRestxLike,
      discovery: [
        {
          ...pattern,
          responseStatusCalls: [{ callee: "flask.abort", statusArgument: 0 }],
          libraryExceptions: {},
        },
      ],
    };
    const summaries = await extract("wrapped-routes-flask", unlisted);
    const read = routeFor(summaries, "GET", "/v1/tenants/{tenant_id}");
    // A flask class the run didn't read may be under `ValueError`.
    expect(statusesWithDoubtOf(read)).toEqual([
      [401, false],
      [404, false],
      [200, false],
      [500, true],
    ]);
  });

  /** What a route that runs `abort(code)` sends under one error handler for this class. */
  async function abortOfCodeUnder(
    handled: string,
    pack: PythonPack = flaskRestxLike,
  ): Promise<[number, boolean][]> {
    const summaries = await extractWritten(
      {
        "items/main.py": [
          "from flask import Flask, abort",
          "from flask_restx import Api, Namespace, Resource",
          "from werkzeug.exceptions import HTTPException, NotFound",
          "",
          "app = Flask(__name__)",
          "api = Api(app)",
          'ns = Namespace("items", path="/items")',
          "",
          "",
          "class AppError(HTTPException):",
          "    pass",
          "",
          "",
          `@api.errorhandler(${handled})`,
          "def on_error(error):",
          '    return {"error": "failed"}, 500',
          "",
          "",
          '@ns.route("/<int:code>")',
          "class Item(Resource):",
          "    def get(self, code):",
          "        if code > 0:",
          "            abort(code)",
          '        return {"code": code}',
          "",
          "",
          "api.add_namespace(ns)",
          "",
        ].join("\n"),
      },
      pack,
    );
    return statusesWithDoubtOf(routeFor(summaries, "GET", "/items/{code}"));
  }

  it.each([
    ["HTTPException", [500, false]],
    ["NotFound", [500, true]],
    ["ValueError", null],
    ["KeyError", null],
    ["AppError", null],
  ] as const)(
    "reads abort(code) as one of the classes Werkzeug has for a status, under a handler for %s",
    async (handled, sent) => {
      expect(await abortOfCodeUnder(handled)).toEqual(
        sent === null ? [[200, false]] : [[200, false], sent],
      );
    },
  );

  it("may send what a handler sends for a class the pack says a status call raises beside its own", async () => {
    const pattern = flaskRestxLike.discovery[0] as DecoratedClassRoute;
    const withLookup: PythonPack = {
      ...flaskRestxLike,
      discovery: [
        {
          ...pattern,
          responseStatusCalls: (pattern.responseStatusCalls ?? []).map(
            (call) => ({
              ...call,
              raisesOnlyListed: { besides: ["LookupError"] },
            }),
          ),
        },
      ],
    };
    expect(await abortOfCodeUnder("LookupError")).toEqual([[200, false]]);
    expect(await abortOfCodeUnder("LookupError", withLookup)).toEqual([
      [200, false],
      [500, true],
    ]);
    expect(await abortOfCodeUnder("HTTPException", withLookup)).toEqual([
      [200, false],
      [500, true],
    ]);
  });

  it("sends the status of a handler registered with register_error_handler or a blueprint's app_errorhandler", async () => {
    const summaries = await extractWritten(
      {
        "errors.py": [
          "from flask import Blueprint",
          "",
          "",
          "class Gone(Exception):",
          "    pass",
          "",
          "",
          'errors = Blueprint("errors", __name__)',
          "",
          "",
          "@errors.app_errorhandler(Gone)",
          "def handle_gone(error):",
          '    return {"error": "gone"}, 410',
          "",
        ].join("\n"),
        "app.py": [
          "from flask import Flask",
          "from flask_restx import Api, Namespace, Resource",
          "from errors import Gone, errors",
          "",
          "",
          "class Locked(Exception):",
          "    pass",
          "",
          "",
          "app = Flask(__name__)",
          "api = Api(app)",
          'ns = Namespace("items")',
          'api.add_namespace(ns, path="/items")',
          "app.register_blueprint(errors)",
          "",
          "",
          "def handle_locked(error):",
          '    return {"error": "locked"}, 423',
          "",
          "",
          "app.register_error_handler(Locked, handle_locked)",
          "",
          "",
          "def find(item_id):",
          '    if item_id == "locked":',
          "        raise Locked()",
          '    if item_id == "gone":',
          "        raise Gone()",
          "    return item_id",
          "",
          "",
          '@ns.route("/<item_id>")',
          "class Item(Resource):",
          "    def get(self, item_id):",
          '        return {"id": find(item_id)}',
          "",
        ].join("\n"),
      },
      flaskRestxLike,
    );

    const route = summaries.find(
      (one) => one.identity.boundaryBinding?.semantics.name === "rest",
    );
    expect(route).toBeDefined();
    const found = route as BehavioralSummary;
    expect(statusesOf(found).sort()).toEqual([200, 410, 423]);
    expect(fromOf(found)).toEqual(
      expect.arrayContaining(["handle_gone", "handle_locked"]),
    );
  });
});

describe("a FastAPI middleware", () => {
  it("hands the request on without walking the continuation into the except around it", async () => {
    const summaries = await extractWritten({
      "app/__init__.py": "",
      "app/main.py": [
        "from fastapi import FastAPI",
        "",
        "app = FastAPI()",
        "",
        "",
        '@app.middleware("http")',
        "async def sessions(request, call_next):",
        "    try:",
        "        return await call_next(request)",
        "    except Exception as e:",
        "        raise e",
        "",
        "",
        "@app.get('/orchards')",
        "def orchards():",
        "    return {}",
        "",
      ].join("\n"),
    });

    const middleware = summaries.find(
      (one) => one.identity.name === "sessions",
    );
    expect(
      middleware?.transitions.map(
        (one) => `${one.output.type} @${one.location.start}`,
      ),
    ).toEqual(["delegate @9", "throw @11"]);
  });
});

describe("a FastAPI error handler", () => {
  it("sends nothing of its own where it returns None", async () => {
    const summaries = await extractWritten({
      "app/__init__.py": "",
      "app/main.py": [
        "from fastapi import FastAPI, Request",
        "from fastapi.responses import JSONResponse",
        "",
        "app = FastAPI()",
        "",
        "",
        "class Busy(Exception):",
        "    pass",
        "",
        "",
        "@app.exception_handler(Busy)",
        "async def on_busy(request: Request, exc: Busy):",
        "    if request.url.path.startswith('/socket'):",
        "        return None",
        "    return JSONResponse(status_code=503, content={})",
        "",
        "",
        "@app.get('/orchards')",
        "def orchards():",
        "    raise Busy()",
        "",
      ].join("\n"),
    });

    const handler = summaries.find((one) => one.identity.name === "on_busy");
    expect(handler?.transitions.map((one) => one.output.type)).toEqual([
      "delegate",
      "response",
    ]);
    expect(statusesOf(handler as BehavioralSummary)).toEqual([503]);
  });

  const HANDLERS = [
    "from fastapi import FastAPI, Request",
    "from fastapi.responses import JSONResponse",
    "",
    "app = FastAPI()",
    "",
    "",
    "class AppError(Exception):",
    "    pass",
    "",
    "",
    "class Conflict(AppError):",
    "    pass",
    "",
    "",
    "@app.exception_handler(AppError)",
    "def on_app_error(request: Request, exc: AppError):",
    "    return JSONResponse(status_code=400, content={})",
    "",
    "",
    "@app.exception_handler(Conflict)",
    "def on_conflict(request: Request, exc: Conflict):",
    "    return JSONResponse(status_code=409, content={})",
    "",
    "",
    "@app.exception_handler(404)",
    "def on_missing(request: Request, exc):",
    "    return JSONResponse(status_code=404, content={})",
    "",
    "",
    "@app.exception_handler(ValueError)",
    "def on_value(request: Request, exc: ValueError):",
    "    return JSONResponse(status_code=422, content={})",
    "",
    "",
  ];

  it("sends its status for a class a helper raises, from the handler for the nearest class", async () => {
    const summaries = await extractWritten({
      "app/__init__.py": "",
      "app/main.py": [
        ...HANDLERS,
        "def check(item_id):",
        "    if item_id == 'x':",
        "        raise AppError()",
        "    if item_id == 'y':",
        "        raise Conflict()",
        "    if item_id == 'z':",
        "        raise UnicodeDecodeError('utf-8', b'', 0, 1, 'bad')",
        "    if item_id == 'w':",
        "        raise KeyError(item_id)",
        "    return item_id",
        "",
        "",
        "@app.get('/checks/{item_id}')",
        "def read_check(item_id: str):",
        "    check(item_id)",
        "    return JSONResponse(status_code=200, content={})",
        "",
      ].join("\n"),
    });

    const route = routeFor(summaries, "GET", "/checks/{item_id}");
    expect([...new Set(statusesOf(route))].sort()).toEqual([
      200, 400, 409, 422,
    ]);
    expect(fromOf(route)).not.toContain("on_missing");
  });

  it("leaves out a helper's raise that no handler registered for a class takes", async () => {
    const summaries = await extractWritten({
      "app/__init__.py": "",
      "app/main.py": [
        ...HANDLERS,
        "def check(item_id):",
        "    if item_id == 'w':",
        "        raise KeyError(item_id)",
        "    return item_id",
        "",
        "",
        "@app.get('/checks/{item_id}')",
        "def read_check(item_id: str):",
        "    check(item_id)",
        "    return JSONResponse(status_code=200, content={})",
        "",
      ].join("\n"),
    });

    expect(statusesOf(routeFor(summaries, "GET", "/checks/{item_id}"))).toEqual(
      [200],
    );
  });

  it("sends the status of a handler registered with add_exception_handler or exception_handlers=", async () => {
    const summaries = await extractWritten({
      "main.py": [
        "from fastapi import FastAPI, Request",
        "from fastapi.responses import JSONResponse",
        "",
        "",
        "class Locked(Exception):",
        "    pass",
        "",
        "",
        "class Gone(Exception):",
        "    pass",
        "",
        "",
        "async def locked_handler(request: Request, exc: Locked):",
        '    return JSONResponse(status_code=423, content={"detail": "locked"})',
        "",
        "",
        "async def gone_handler(request: Request, exc: Gone):",
        '    return JSONResponse(status_code=410, content={"detail": "gone"})',
        "",
        "",
        "app = FastAPI(exception_handlers={Gone: gone_handler})",
        "app.add_exception_handler(Locked, locked_handler)",
        "",
        "",
        "def find(item_id: str):",
        '    if item_id == "locked":',
        "        raise Locked()",
        '    if item_id == "gone":',
        "        raise Gone()",
        "    return item_id",
        "",
        "",
        '@app.get("/items/{item_id}")',
        "def read_item(item_id: str):",
        '    return {"id": find(item_id)}',
        "",
      ].join("\n"),
    });

    const route = routeFor(summaries, "GET", "/items/{item_id}");
    expect(statusesOf(route).sort()).toEqual([200, 410, 423]);
    expect(wrappersOf(route)).toEqual({
      applied: [
        {
          file: "main.py",
          name: "gone_handler",
          onThrow: true,
          catches: ["Gone"],
          picksNearestClass: true,
        },
        {
          file: "main.py",
          name: "locked_handler",
          onThrow: true,
          catches: ["Locked"],
          picksNearestClass: true,
        },
      ],
    });
  });

  it("reads a handler an app factory registers", async () => {
    const summaries = await extractWritten({
      "main.py": [
        "from fastapi import FastAPI, Request",
        "from fastapi.responses import JSONResponse",
        "",
        "",
        "class Locked(Exception):",
        "    pass",
        "",
        "",
        "async def locked_handler(request: Request, exc: Locked):",
        "    return JSONResponse(status_code=423, content={})",
        "",
        "",
        "def create_app() -> FastAPI:",
        "    app = FastAPI()",
        "    app.add_exception_handler(exc_class_or_status_code=Locked, handler=locked_handler)",
        "",
        '    @app.get("/items")',
        "    def read_items():",
        "        raise Locked()",
        "",
        "    return app",
        "",
      ].join("\n"),
    });

    expect(statusesOf(routeFor(summaries, "GET", "/items"))).toEqual([423]);
  });

  /** Each status the route sends, beside whether the handler that sends it only may catch the raise. */
  async function raisingAgain(
    caught: string,
    raise: string,
  ): Promise<Array<[number, boolean]>> {
    const summaries = await extractWritten({
      "app/__init__.py": "",
      "app/main.py": [
        ...HANDLERS,
        "def check(item_id):",
        "    try:",
        "        lookup(item_id)",
        `    except ${caught} as e:`,
        `        ${raise}`,
        "    return item_id",
        "",
        "",
        "@app.get('/checks/{item_id}')",
        "def read_check(item_id: str):",
        "    check(item_id)",
        "    return JSONResponse(status_code=200, content={})",
        "",
      ].join("\n"),
    });
    return statusesWithDoubtOf(routeFor(summaries, "GET", "/checks/{item_id}"));
  }

  it.each(["raise e", "raise e from None", "raise e.with_traceback(None)"])(
    "may send what the handler for a class under the one caught sends, after %s",
    async (raise) => {
      const outcomes = await raisingAgain("AppError", raise);
      expect(outcomes).toContainEqual([200, false]);
      expect(outcomes).toContainEqual([409, true]);
      expect(outcomes).toContainEqual([400, true]);
      expect(outcomes.map(([status]) => status)).not.toContain(422);
    },
  );

  it("may send what the handler for a class under one of Python's own sends", async () => {
    const outcomes = await raisingAgain("(KeyError, ValueError)", "raise e");
    expect(outcomes).toContainEqual([422, false]);
    expect(outcomes.map(([status]) => status)).not.toContain(400);
    expect(outcomes.map(([status]) => status)).not.toContain(409);
  });
});

describe("the class a function raises when it raises again what it caught", () => {
  /** Each throw of a function whose body is these lines, as its class and the flags on it. */
  async function thrownBy(
    lines: readonly string[],
    before: readonly string[] = [],
  ): Promise<unknown[]> {
    const summaries = await extractWritten({
      "app/__init__.py": "",
      "app/main.py": [
        "from fastapi import FastAPI",
        ...before,
        "",
        "app = FastAPI()",
        "",
        "",
        "def check():",
        ...lines.map((line) => `    ${line}`),
        "    return 1",
        "",
        "",
        "@app.get('/checks')",
        "def read_check():",
        "    return check()",
        "",
      ].join("\n"),
    });
    const check = summaries.find((one) => one.identity.name === "check");
    return (check?.transitions ?? []).flatMap(({ output }) =>
      output.type === "throw"
        ? [
            {
              exceptionType: output.exceptionType,
              ...(output.mayBeSubclass === undefined
                ? {}
                : { mayBeSubclass: output.mayBeSubclass }),
            },
          ]
        : [],
    );
  }

  const caught = (raise: string, listed = "KeyError") => [
    "try:",
    "    load()",
    `except ${listed} as e:`,
    `    ${raise}`,
  ];

  it.each([
    ["raise e"],
    ["raise e from None"],
    ["raise e.with_traceback(None)"],
    ['raise type(e)("again")'],
  ])(
    "raises the class the clause lists, or one under it, after %s",
    async (raise) => {
      expect(await thrownBy(caught(raise))).toEqual([
        { exceptionType: "KeyError", mayBeSubclass: "any" },
      ]);
    },
  );

  it("raises each class the clause lists once", async () => {
    expect(
      await thrownBy(caught("raise e", "(KeyError, LookupError, KeyError)")),
    ).toEqual([
      { exceptionType: "KeyError", mayBeSubclass: "any" },
      { exceptionType: "LookupError", mayBeSubclass: "any" },
    ]);
  });

  it("lets a class the run didn't read be under a library's class", async () => {
    expect(
      await thrownBy(caught("raise e", "RequestException"), [
        "from requests import RequestException",
      ]),
    ).toEqual([{ exceptionType: "RequestException", mayBeSubclass: "any" }]);
  });

  it("lets only a class the run read be under a project class", async () => {
    expect(
      await thrownBy(caught("raise e", "AppError"), [
        "class AppError(Exception):",
        "    pass",
      ]),
    ).toEqual([{ exceptionType: "AppError", mayBeSubclass: "read" }]);
  });

  // One path comes through the clause and one past the `try`, and the
  // condition on `error` doesn't tell them apart.
  it("follows the caught error to a raise after the clause", async () => {
    expect(
      new Set(
        (
          await thrownBy([
            "error = None",
            ...caught("error = e"),
            "if error:",
            "    raise error",
          ])
        ).map((one) => JSON.stringify(one)),
      ),
    ).toEqual(
      new Set([
        JSON.stringify({ exceptionType: "KeyError", mayBeSubclass: "any" }),
      ]),
    );
  });

  it("raises exactly the class a raise builds, even from the caught error", async () => {
    expect(await thrownBy(caught('raise ValueError("why") from e'))).toEqual([
      { exceptionType: "ValueError" },
    ]);
  });

  it("leaves the class unread when the clause writes the caught name again", async () => {
    const thrown = await thrownBy([
      "try:",
      "    load()",
      "except KeyError as e:",
      "    e = RuntimeError(str(e))",
      "    raise e",
    ]);
    expect(
      thrown.some((one) => Object.hasOwn(one as object, "mayBeSubclass")),
    ).toBe(false);
  });
});

describe("a project subclass of FastAPI's HTTPException", () => {
  it("sends the status its constructor passes on, or the one the raise passes", async () => {
    const summaries = await extractWritten({
      "app/__init__.py": "",
      "app/errors.py": [
        "from fastapi import HTTPException",
        "",
        "",
        "class Gone(HTTPException):",
        "    pass",
        "",
        "",
        "class Missing(HTTPException):",
        "    def __init__(self, detail):",
        "        super().__init__(status_code=404, detail=detail)",
        "",
        "",
        "class MissingOrder(Missing):",
        "    pass",
        "",
      ].join("\n"),
      "app/main.py": [
        "from fastapi import FastAPI",
        "from fastapi.responses import JSONResponse",
        "from app.errors import Gone, MissingOrder",
        "",
        "app = FastAPI()",
        "",
        "",
        "def find(order_id):",
        "    if order_id == '':",
        "        raise MissingOrder('no order')",
        "    return order_id",
        "",
        "",
        "@app.get('/orders/{order_id}')",
        "def read_order(order_id: str):",
        "    if order_id == 'old':",
        "        raise Gone(410)",
        "    find(order_id)",
        "    return JSONResponse(status_code=200, content={})",
        "",
      ].join("\n"),
    });

    const route = routeFor(summaries, "GET", "/orders/{order_id}");
    expect([...new Set(statusesOf(route))].sort()).toEqual([200, 404, 410]);
  });

  it("sends the status a raise's arguments come to through each __init__ on the way", async () => {
    const summaries = await extractWritten(
      {
        "main.py": [
          "from fastapi import FastAPI, HTTPException, status",
          "",
          "app = FastAPI()",
          "",
          "",
          "class AppError(HTTPException):",
          '    def __init__(self, status_code: int, detail: str = "error"):',
          "        super().__init__(status_code=status_code, detail=detail)",
          "",
          "",
          "class NotFoundError(AppError):",
          '    def __init__(self, detail: str = "not found"):',
          "        super().__init__(status.HTTP_404_NOT_FOUND, detail)",
          "",
          "",
          '@app.get("/a/{item_id}")',
          "def read_a(item_id: str):",
          '    if item_id == "x":',
          '        raise AppError(409, "conflict")',
          '    if item_id == "y":',
          "        raise NotFoundError()",
          '    return {"id": item_id}',
          "",
        ].join("\n"),
      },
      fastapiWithExceptions,
    );

    const route = routeFor(summaries, "GET", "/a/{item_id}");
    expect(statusesOf(route).sort()).toEqual([200, 404, 409]);
  });

  it("sends a handler's response in place of a raise of the subclass it is registered for", async () => {
    const summaries = await extractWritten(
      {
        "main.py": [
          "from fastapi import FastAPI, HTTPException, Request",
          "from fastapi.responses import JSONResponse",
          "",
          "app = FastAPI()",
          "",
          "",
          "class Handled(HTTPException):",
          "    def __init__(self):",
          '        super().__init__(status_code=400, detail="handled")',
          "",
          "",
          "@app.exception_handler(Handled)",
          "async def handled_handler(request: Request, exc: Handled):",
          '    return JSONResponse(status_code=499, content={"detail": "rewritten"})',
          "",
          "",
          '@app.get("/a/{item_id}")',
          "def read_a(item_id: str):",
          '    if item_id == "z":',
          "        raise Handled()",
          '    return {"id": item_id}',
          "",
        ].join("\n"),
      },
      fastapiWithExceptions,
    );

    const route = routeFor(summaries, "GET", "/a/{item_id}");
    expect(statusesOf(route).sort()).toEqual([200, 499]);
    expect(fromOf(route)).toContain("handled_handler");
  });

  it("sends each raise's own status through a handler for Starlette's HTTPException that sends the status it was handed", async () => {
    const summaries = await extractWritten(
      {
        "main.py": [
          "from fastapi import FastAPI, HTTPException",
          "from fastapi.responses import JSONResponse",
          "from starlette.exceptions import HTTPException as StarletteHTTPException",
          "",
          "app = FastAPI()",
          "",
          "",
          "@app.exception_handler(StarletteHTTPException)",
          "async def envelope(request, exc: StarletteHTTPException):",
          '    return JSONResponse(status_code=exc.status_code, content={"error": exc.detail})',
          "",
          "",
          "def find(item_id: str) -> str:",
          '    if item_id == "x":',
          '        raise HTTPException(status_code=404, detail="missing")',
          "    return item_id",
          "",
          "",
          '@app.get("/b/{item_id}")',
          "def read_b(item_id: str):",
          '    if item_id == "y":',
          '        raise HTTPException(status_code=403, detail="forbidden")',
          '    return {"id": find(item_id)}',
          "",
        ].join("\n"),
      },
      fastapiWithExceptions,
    );

    const route = routeFor(summaries, "GET", "/b/{item_id}");
    const through = route.transitions.flatMap((transition, at) =>
      fromOf(route)[at] === "envelope" &&
      transition.output.type === "response" &&
      transition.output.statusCode?.type === "literal"
        ? [Number(transition.output.statusCode.value)]
        : [],
    );
    expect(through.sort()).toEqual([403, 404]);
    expect(statusesOf(route).sort()).toEqual([200, 403, 404]);
  });
});

describe("a response a FastAPI project function builds", () => {
  it("reads its status where the route raises it or returns it", async () => {
    const summaries = await extractWritten({
      "app/__init__.py": "",
      "app/main.py": [
        "from fastapi import FastAPI, HTTPException",
        "from fastapi.responses import JSONResponse",
        "",
        "app = FastAPI()",
        "",
        "",
        "def gone() -> HTTPException:",
        "    return HTTPException(410, 'gone')",
        "",
        "",
        "def with_policy(response):",
        "    response.headers['Cache-Control'] = 'no-store'",
        "    return response",
        "",
        "",
        "@app.get('/orchards/{orchard_id}')",
        "def read_orchard(orchard_id: str):",
        "    if orchard_id == '':",
        "        raise gone()",
        "    accepted = JSONResponse(status_code=202, content={})",
        "    return with_policy(accepted)",
        "",
      ].join("\n"),
    });

    expect(
      statusesOf(routeFor(summaries, "GET", "/orchards/{orchard_id}")),
    ).toEqual([410, 202]);
  });
});

describe("a raise in a function a FastAPI route calls", () => {
  const ORCHARD = {
    "app/__init__.py": "",
    "app/service.py": [
      "from fastapi import HTTPException",
      "",
      "",
      "def unavailable() -> HTTPException:",
      "    return HTTPException(410, 'unavailable')",
      "",
      "",
      "def ripe_orchard(orchard_id: str):",
      "    if orchard_id == '':",
      "        raise unavailable()",
      "    return {'id': orchard_id}",
      "",
      "",
      "def count_branches(orchard):",
      "    if orchard.get('count', 0) > 32:",
      "        raise HTTPException(status_code=409, detail='too many')",
      "",
      "",
      "def prune(orchard_id: str):",
      "    orchard = ripe_orchard(orchard_id)",
      "    count_branches(orchard)",
      "    return {'pruned': orchard_id}",
      "",
    ].join("\n"),
    "app/main.py": [
      "from fastapi import FastAPI, HTTPException",
      "from app import service",
      "",
      "app = FastAPI()",
      "ORCHARDS = {}",
      "",
      "",
      "def find_orchard(orchard_id: str):",
      "    orchard = ORCHARDS.get(orchard_id)",
      "    if orchard is None:",
      "        raise HTTPException(404, 'no orchard')",
      "    return orchard",
      "",
      "",
      "@app.get('/orchards/{orchard_id}')",
      "def read_orchard(orchard_id: str):",
      "    return find_orchard(orchard_id)",
      "",
      "",
      "@app.post('/orchards/{orchard_id}/pick')",
      "def pick_orchard(orchard_id: str):",
      "    orchard = service.ripe_orchard(orchard_id)",
      "    if orchard.get('picked'):",
      "        raise service.unavailable()",
      "    return {'ok': True}",
      "",
      "",
      "@app.post('/orchards/{orchard_id}/prune')",
      "def prune_orchard(orchard_id: str):",
      "    return service.prune(orchard_id)",
      "",
    ].join("\n"),
  };

  it("sends the status a helper the route calls raises, under the call", async () => {
    const summaries = await extractWritten(ORCHARD);

    const read = routeFor(summaries, "GET", "/orchards/{orchard_id}");
    expect(statusesOf(read)).toEqual([200, 404]);
    expect(read.transitions[1]?.conditions).toEqual([
      {
        type: "opaque",
        sourceText: "find_orchard throws",
        reason: "complexExpression",
      },
    ]);
    const helper = summaries.find(
      (one) => one.identity.name === "find_orchard",
    );
    expect(helper?.transitions.map((one) => one.output.type)).toEqual([
      "response",
      "return",
    ]);
  });

  it("follows the raise through every helper between the route and it", async () => {
    const summaries = await extractWritten(ORCHARD);

    expect(
      statusesOf(routeFor(summaries, "POST", "/orchards/{orchard_id}/prune")),
    ).toEqual([200, 409, 410]);
  });

  it("sends both the route's own raise and the helper's", async () => {
    const summaries = await extractWritten(ORCHARD);

    // The first 410 is the route's own raise, the second the helper's.
    expect(
      statusesOf(routeFor(summaries, "POST", "/orchards/{orchard_id}/pick")),
    ).toEqual([410, 200, 410]);
  });
});
