import fastapiFramework from "@suss/packs/fastapi";

import { python } from "../../language.js";
import { pythonReader } from "../../readers.js";
import { comparedAsRoute } from "../../routes.js";
import { ROUTE_ORDER } from "./order.js";

import type { Import } from "../../language.js";
import type { CallUse, Parts } from "../../parts.js";
import type { ProgramSeed } from "../../seed.js";

function fastapi(...names: readonly string[]): Import[] {
  return [{ from: "fastapi", names }];
}

const JSON_RESPONSE: Import = {
  from: "fastapi.responses",
  names: ["JSONResponse"],
};

const CALLABLE: Import = { from: "typing", names: ["Callable"] };

const WRAPPED = `@wraps(other)
def run(*args, **kwargs):
    return other(*args, **kwargs)

return run`;

const WRAPPED_IMPORTS: Import[] = [{ from: "functools", names: ["wraps"] }];

const GUARD: CallUse = {
  kind: "call",
  on: "app",
  method: "middleware",
  args: () => `"http"`,
  takes: "middleware",
  isDecorator: true,
  asCall: {
    method: "add_middleware",
    args: (guard) => `BaseHTTPMiddleware, dispatch=${guard}`,
    imports: [
      { from: "starlette.middleware.base", names: ["BaseHTTPMiddleware"] },
    ],
  },
};

const FAILED: CallUse = {
  kind: "call",
  on: "app",
  method: "exception_handler",
  args: () => "ValueError",
  takes: "failed",
  isDecorator: true,
};

function route(on: "app" | "router"): CallUse {
  return {
    kind: "call",
    on,
    method: "get",
    args: () => `"/items"`,
    takes: "handler",
    isBoundable: true,
    isDecorator: true,
    asCall: {
      method: "add_api_route",
      args: (items) => `"/items", ${items}`,
    },
  };
}

const FASTAPI: Parts = {
  language: python,
  library: { "app/__init__.py": "", "requirements.txt": "fastapi==0.168.4\n" },
  main: "main",
  order: ROUTE_ORDER,
  objects: {
    app: {
      kind: "made",
      name: "app",
      value: "FastAPI()",
      imports: fastapi("FastAPI"),
      type: "FastAPI",
      typeImports: fastapi("FastAPI"),
    },
    router: {
      kind: "made",
      name: "shop",
      value: "APIRouter()",
      imports: fastapi("APIRouter"),
      type: "APIRouter",
      typeImports: fastapi("APIRouter"),
    },
    request: {
      kind: "given",
      ref: "request",
      type: "Request",
      typeImports: fastapi("Request"),
      usage: {
        inside: "handler",
        use: (request) => `${request}.query_params.get("id")`,
        gives: "a value",
        method: {
          name: "get",
          use: (get) => `${get}("id")`,
          bound: (request) => `${request}.query_params.get`,
        },
      },
    },
    response: {
      kind: "made",
      madeIn: "handler",
      name: "no_id",
      value: `HTTPException(status_code=400, detail="no id")`,
      imports: fastapi("HTTPException"),
      type: "HTTPException",
      typeImports: fastapi("HTTPException"),
    },
    next: {
      kind: "given",
      ref: "call_next",
      type: "RequestResponseEndpoint",
      typeImports: [
        {
          from: "starlette.middleware.base",
          names: ["RequestResponseEndpoint"],
        },
      ],
      usage: {
        inside: "middleware",
        use: (next) => `await ${next}(request)`,
        imports: fastapi("Request"),
        gives: "a value",
        isAwaited: true,
        alsoGiven: [{ name: "request", type: "Request" }],
      },
    },
    handler: {
      kind: "function",
      name: "items",
      imports: fastapi("HTTPException", "Request"),
      type: "Callable",
      typeImports: [CALLABLE],
      func: {
        parameters: [{ name: "request", type: "Request" }],
        body: ({ use }) => `if not ${use.request}:
    raise ${use.response}
return {"id": 1}`,
      },
      wrapped: WRAPPED,
      wrappedImports: WRAPPED_IMPORTS,
    },
    middleware: {
      kind: "function",
      name: "guard",
      imports: [JSON_RESPONSE, ...fastapi("Request")],
      type: "Callable",
      typeImports: [CALLABLE],
      func: {
        isAsync: true,
        parameters: [
          { name: "request", type: "Request" },
          { name: "call_next" },
        ],
        body: ({ use }) => `if "authorization" not in request.headers:
    return JSONResponse({"error": "no session"}, status_code=401)
return ${use.next}`,
      },
      wrapped: WRAPPED,
      wrappedImports: WRAPPED_IMPORTS,
    },
  },
  fixed: {
    failed: {
      kind: "function",
      name: "failed",
      imports: [JSON_RESPONSE, ...fastapi("Request")],
      func: {
        isAsync: true,
        parameters: [
          { name: "request", type: "Request" },
          { name: "error", type: "ValueError" },
        ],
        body: () => `return JSONResponse({"error": "failed"}, status_code=500)`,
      },
    },
  },
  uses: [GUARD, route("app"), FAILED],
  usesWith: {
    router: [
      GUARD,
      route("router"),
      {
        kind: "statement",
        text: ({ ref }) =>
          `${ref.app}.include_router(${ref.router}, prefix="/shop")`,
      },
      FAILED,
    ],
  },
};

export function fastapiSeed(): ProgramSeed {
  return {
    pack: "fastapi",
    parts: FASTAPI,
    read: pythonReader(() => [fastapiFramework()]),
    ...comparedAsRoute("200", "400", "401"),
  };
}
