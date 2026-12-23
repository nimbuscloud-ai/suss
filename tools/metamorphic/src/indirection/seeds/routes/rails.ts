import path from "node:path";

import railsFramework from "@suss/packs/rails";

import { indented, lines, ruby } from "../../language.js";
import { rubyReader } from "../../readers.js";
import { comparedAsRoute } from "../../routes.js";
import {
  inConcern,
  inTwoConcerns,
  methodForms,
  rubyLambda,
  rubyMethod,
} from "../rubyMethods.js";

import type { ByHandObject, CustomObject, StatementUse } from "../../parts.js";
import type { ProgramSeed } from "../../seed.js";

/** The action's statements, given what reaches the parameters and what sends the 400. */
function actionBody(id: string, answer: string): string {
  return `unless ${id}
  ${answer}
  return
end
render json: { id: 1 }, status: 200`;
}

const HANDLER: ByHandObject = {
  kind: "by hand",
  ref: "",
  forms: methodForms({
    name: "index",
    body: actionBody(
      "params[:id]",
      `render json: { error: "no id" }, status: 400`,
    ),
    folder: "controllers/concerns",
  }),
};

const BEFORE = "before_action :guard";

const GUARD = `unless request.headers["Authorization"]
  render json: { error: "no session" }, status: 401
end`;

const GUARD_METHOD = rubyMethod({ name: "guard", body: GUARD });
const GUARD_LAMBDA = rubyLambda({ body: GUARD });

const GUARD_CONCERN = {
  name: "Guard",
  folder: "controllers/concerns",
  body: GUARD_METHOD,
  after: `\n${BEFORE}`,
};

/** A filter is a method's name or a block. */
const MIDDLEWARE: ByHandObject = {
  kind: "by hand",
  ref: `${BEFORE}\n\n${GUARD_METHOD}`,
  forms: {
    "another name": {
      ref: `before_action :check\n\n${GUARD_METHOD}\n\nalias_method :check, :guard`,
    },
    "another file": inConcern(GUARD_CONCERN),
    "a re-export": inTwoConcerns(GUARD_CONCERN),
    "a field of an object": {
      ref: `HELD = { guard: ${GUARD_LAMBDA} }.freeze\n\nbefore_action(&HELD[:guard])`,
    },
    destructuring: {
      ref: `OTHER, _ = ${GUARD_LAMBDA}, nil\n\nbefore_action(&OTHER)`,
    },
    "a parameter of a helper": {
      ref: `def self.register(other)
  before_action(&other)
end

register(${GUARD_LAMBDA})`,
    },
    "the return value of a function": {
      ref: `def self.make\n${indented(GUARD_LAMBDA, "  ")}\nend\n\nbefore_action(&make)`,
    },
    "a bound method": {
      ref: "before_action(&Held.new.method(:guard))",
      files: {
        "controllers/held": {
          imports: [],
          text: `class Held
  def guard(controller)
    unless controller.request.headers["Authorization"]
      controller.render json: { error: "no session" }, status: 401
    end
  end
end`,
        },
      },
    },
  },
};

const ROUTES = "Rails.application.routes";

/** What draws the routes, which the routes file writes with a block. */
const APP: ByHandObject = {
  kind: "by hand",
  ref: `${ROUTES}.draw`,
  forms: {
    "another name": { ref: `other = ${ROUTES}\nother.draw` },
    "a field of an object": {
      ref: `held = { routes: ${ROUTES} }\nheld[:routes].draw`,
    },
    destructuring: { ref: `other, _ = ${ROUTES}, nil\nother.draw` },
    "the return value of a function": {
      ref: `def make\n  ${ROUTES}\nend\n\nmake.draw`,
    },
    "a bound method": {
      ref: `draw = ${ROUTES}.method(:draw)\ndraw.call`,
    },
  },
};

const ITEMS = `get "/items", to: "items#index"`;
const SHOP = `scope "/shop" do\n  ${ITEMS}\nend`;

/** A block of routes under one path. */
const ROUTER: ByHandObject = {
  kind: "by hand",
  ref: SHOP,
  forms: {
    "another name": {
      ref: `concern :items do\n  ${ITEMS}\nend\n\nscope "/shop" do\n  concerns :items\nend`,
    },
    "another file": {
      ref: "draw(:shop)",
      files: { "../config/routes/shop": { imports: [], text: SHOP } },
    },
  },
};

const CONTROLLER: CustomObject = {
  kind: "custom",
  name: "ItemsController",
  imports: [],
  text: ({ ref, use }, name, inside) => {
    const action = lines(
      ...inside,
      actionBody(use.request ?? "", use.response ?? ""),
    );
    const body = [
      ref.middleware ?? "",
      "rescue_from StandardError, with: :failed",
      ref.handler || rubyMethod({ name: "index", body: action }),
      rubyMethod({
        name: "failed",
        parameters: "error",
        body: `render json: { error: "failed" }, status: 500`,
      }),
    ].join("\n\n");
    return `class ${name} < ActionController::API\n${indented(body, "  ")}\nend`;
  },
};

function routes(what: (router: string) => string): StatementUse {
  return {
    kind: "statement",
    module: "../config/routes",
    text: ({ ref }) =>
      `${ref.app} do\n${indented(what(ref.router ?? ""), "  ")}\nend`,
  };
}

export function railsSeed(): ProgramSeed {
  return {
    pack: "rails",
    read: rubyReader((root) => [
      railsFramework({
        root: path.join(root, "app"),
        routesFile: path.join(root, "config/routes.rb"),
      }),
    ]),
    ...comparedAsRoute("200", "400", "401", "an error handler"),
    parts: {
      language: ruby,
      library: {},
      main: "controllers/items_controller",
      order: ["controller"],
      objects: {
        app: APP,
        router: ROUTER,
        request: {
          kind: "given",
          ref: "params",
          usage: {
            inside: "controller",
            use: (params) => `${params}[:id]`,
            gives: "a value",
            method: {
              name: "get",
              use: (get) => `${get}(:id)`,
              bound: (params) => `${params}.method(:[])`,
            },
          },
        },
        response: {
          kind: "given",
          ref: "self",
          name: "controller",
          usage: {
            inside: "controller",
            use: (controller) =>
              controller === "self"
                ? `render json: { error: "no id" }, status: 400`
                : `${controller}.render(json: { error: "no id" }, status: 400)`,
            gives: "nothing",
            method: {
              name: "answer",
              use: (answer) =>
                `${answer}(json: { error: "no id" }, status: 400)`,
              bound: () => "method(:render)",
            },
          },
        },
        handler: HANDLER,
        middleware: MIDDLEWARE,
      },
      fixed: { controller: CONTROLLER },
      uses: [routes(() => ITEMS)],
      usesWith: { router: [routes((router) => router)] },
    },
  };
}
