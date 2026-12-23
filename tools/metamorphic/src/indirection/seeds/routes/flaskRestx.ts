import flaskRestxFramework from "@suss/packs/flask-restx";

import { python } from "../../language.js";
import { pythonReader } from "../../readers.js";
import { comparedAsRoute } from "../../routes.js";

import type { Import } from "../../language.js";
import type { CallUse, Parts } from "../../parts.js";
import type { ProgramSeed } from "../../seed.js";

function restx(...names: readonly string[]): Import[] {
  return [{ from: "flask_restx", names }];
}

const REQUEST: Import = { from: "flask", names: ["request"] };

const REQUEST_TYPE: Import = { from: "flask", names: ["Request"] };

const GUARD: CallUse = {
  kind: "call",
  on: "wiring",
  method: "before_request",
  args: () => null,
  takes: "middleware",
  isDecorator: true,
  asCall: { method: "before_request", args: (guard) => guard },
};

const FAILED: CallUse = {
  kind: "call",
  on: "app",
  method: "errorhandler",
  args: () => "Exception",
  takes: "failed",
  isDecorator: true,
};

function route(on: "app" | "router"): CallUse {
  return {
    kind: "call",
    on,
    method: "route",
    args: () => `"/items"`,
    takes: "handler",
    isBoundable: true,
    isDecorator: true,
    asCall: {
      method: "add_resource",
      args: (items) => `${items}, "/items"`,
    },
  };
}

const FLASK_RESTX: Parts = {
  language: python,
  library: {
    "app/__init__.py": "",
    "requirements.txt": "Flask==3.1.3\nflask-restx==1.3.2\n",
  },
  main: "main",
  order: ["wiring", "app", "router", "middleware", "handler", "failed"],
  objects: {
    app: {
      kind: "made",
      name: "api",
      value: "Api(server)",
      imports: restx("Api"),
      type: "Api",
      typeImports: restx("Api"),
      needs: ["wiring"],
    },
    router: {
      kind: "made",
      name: "shop",
      value: `Namespace("shop")`,
      imports: restx("Namespace"),
      type: "Namespace",
      typeImports: restx("Namespace"),
    },
    request: {
      kind: "given",
      ref: "request",
      type: "Request",
      typeImports: [REQUEST_TYPE],
      usage: {
        inside: "handler",
        use: (request) => `${request}.args.get("id")`,
        gives: "a value",
        method: {
          name: "get",
          use: (get) => `${get}("id")`,
          bound: (request) => `${request}.args.get`,
        },
      },
    },
    response: {
      kind: "made",
      madeIn: "handler",
      name: "no_id",
      value: `({"error": "no id"}, 400)`,
      imports: [],
      type: "tuple",
    },
    handler: {
      kind: "custom",
      name: "Items",
      imports: [REQUEST, ...restx("Resource")],
      type: "type[Resource]",
      typeImports: restx("Resource"),
      text: ({ use }, name, inside) => `class ${name}(Resource):
    def get(self):
        ${[...inside, `if not ${use.request}:`].join("\n        ")}
            return ${use.response}
        return {"id": 1}`,
    },
    middleware: {
      kind: "function",
      name: "guard",
      imports: [REQUEST],
      type: "Callable",
      typeImports: [{ from: "typing", names: ["Callable"] }],
      func: {
        parameters: [],
        body: () => `if "Authorization" not in request.headers:
    return {"error": "no session"}, 401`,
      },
      wrapped: `@wraps(other)
def run(*args, **kwargs):
    return other(*args, **kwargs)

return run`,
      wrappedImports: [{ from: "functools", names: ["wraps"] }],
    },
  },
  fixed: {
    wiring: {
      kind: "custom",
      name: "server",
      imports: [{ from: "flask", names: ["Flask"] }],
      text: (_written, name) => `${name} = Flask(__name__)`,
    },
    failed: {
      kind: "function",
      name: "failed",
      imports: [],
      func: {
        parameters: [{ name: "error" }],
        body: () => `return {"error": "failed"}, 500`,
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
          `${ref.app}.add_namespace(${ref.router}, path="/shop")`,
      },
      FAILED,
    ],
  },
};

export function flaskRestxSeed(): ProgramSeed {
  return {
    pack: "flask-restx",
    parts: FLASK_RESTX,
    read: pythonReader(() => [flaskRestxFramework()]),
    ...comparedAsRoute("200", "400", "401", "an error handler"),
  };
}
