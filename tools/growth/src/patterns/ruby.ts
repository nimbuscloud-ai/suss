import { CIRCLE_CLIENTS, circleSize } from "./circle.js";

import type { Pattern } from "../types.js";

function range(n: number): number[] {
  return Array.from({ length: n }, (_, index) => index);
}

const RAILS_ENGINES_CONFIG = `${JSON.stringify(
  {
    root: "app",
    routesFile: "config/routes.rb",
    engineRoots: ["engines/*"],
  },
  null,
  2,
)}\n`;

export const RUBY_PATTERNS: readonly Pattern[] = [
  {
    id: "identity-reassign/ruby",
    family: "identity-reassign",
    language: "ruby",
    description:
      "A helper returning its argument, called from N methods as `options = with_defaults(options)`.",
    packs: ["faraday"],
    baseN: 15,
    expects: (n) => ({ clients: n, clientsWithPath: n }),
    generate: (n) => {
      const lines = [
        'require "faraday"',
        "",
        "def with_defaults(options)",
        "  options",
        "end",
        "",
      ];
      for (const i of range(n)) {
        lines.push(
          `def call_${i}`,
          `  options = { url: "https://api.example.com/item/${i}" }`,
          "  options = with_defaults(options)",
          "  Faraday.get(options[:url])",
          "end",
          "",
        );
      }
      return { "main.rb": `${lines.join("\n")}\n` };
    },
  },
  {
    id: "two-helpers-reassign/ruby",
    family: "two-helpers-reassign",
    language: "ruby",
    description:
      "Two helpers returning their argument wrapped around one value, called from N methods as `options = with_defaults(with_headers(options))`.",
    packs: ["faraday"],
    baseN: 75,
    expects: (n) => ({ clients: n, clientsWithPath: n }),
    generate: (n) => {
      const lines = [
        'require "faraday"',
        "",
        "def with_headers(options)",
        "  options",
        "end",
        "",
        "def with_defaults(options)",
        "  options",
        "end",
        "",
      ];
      for (const i of range(n)) {
        lines.push(
          `def call_${i}`,
          `  options = { url: "https://api.example.com/item/${i}" }`,
          "  options = with_defaults(with_headers(options))",
          "  Faraday.get(options[:url])",
          "end",
          "",
        );
      }
      return { "main.rb": `${lines.join("\n")}\n` };
    },
  },
  {
    id: "helper-many-callers/ruby",
    family: "helper-many-callers",
    language: "ruby",
    description:
      "One helper called from N places that each pass a different hash literal.",
    packs: ["faraday"],
    baseN: 40,
    expects: () => ({ clients: 1 }),
    generate: (n) => {
      const lines = [
        'require "faraday"',
        "",
        "def send_request(cfg)",
        "  Faraday.get(cfg[:url])",
        "end",
        "",
      ];
      for (const i of range(n)) {
        lines.push(
          `def caller_${i}`,
          `  send_request({ url: "https://api.example.com/r/${i}", tag: "t${i}" })`,
          "end",
          "",
        );
      }
      return { "main.rb": `${lines.join("\n")}\n` };
    },
  },
  {
    id: "common-method-name/ruby",
    family: "common-method-name",
    language: "ruby",
    description:
      "A method `get` that reads the environment, called from N Rails actions, and N other classes whose `get` methods call each other in a chain. The last one passes a name that suss can't read.",
    packs: ["rails"],
    baseN: 50,
    expects: (n) => ({ routes: n, variables: n }),
    generate: (n) => {
      const routes = ["Rails.application.routes.draw do"];
      const actions = ["class ItemsController < ApplicationController"];
      const stores = [
        "class Settings",
        "  def get(key)",
        "    ENV[key]",
        "  end",
        "end",
        "",
      ];
      for (const i of range(n)) {
        routes.push(`  get "/r/${i}", to: "items#action_${i}"`);
        actions.push(
          `  def action_${i}`,
          `    Store${i}.new.get(params[:row])`,
          `    render json: { value: Settings.new.get("KEY_${i}") }`,
          "  end",
        );
        // The tenant doesn't depend on `row`, so nobody further up the chain can say more about it.
        stores.push(
          `class Store${i}`,
          "  def get(row)",
          '    return if row.get("closed") || row.get("hidden")',
          "",
          i === 0
            ? "    Settings.new.get(Tenants.current)"
            : `    Store${i - 1}.new.get(row)`,
          "  end",
          "end",
          "",
        );
      }
      routes.push("end");
      actions.push("end");
      return {
        "config/routes.rb": `${routes.join("\n")}\n`,
        "app/controllers/application_controller.rb":
          "class ApplicationController < ActionController::API\nend\n",
        "app/controllers/items_controller.rb": `${actions.join("\n")}\n`,
        "app/lib/stores.rb": stores.join("\n"),
      };
    },
  },
  {
    id: "return-chain/ruby",
    family: "return-chain",
    language: "ruby",
    description: "A chain of N methods that return one another's calls.",
    packs: ["faraday"],
    baseN: 25,
    expects: () => ({ clients: 1, clientsWithPath: 1 }),
    generate: (n) => {
      const lines = [
        'require "faraday"',
        "",
        "def step_0",
        '  Faraday.new(url: "https://api.example.com/v1")',
        "end",
        "",
      ];
      for (let i = 1; i < n; i++) {
        lines.push(`def step_${i}`, `  step_${i - 1}`, "end", "");
      }
      lines.push(
        `CLIENT = step_${n - 1}`,
        "",
        "def load_items",
        '  CLIENT.get("/items")',
        "end",
      );
      return { "main.rb": `${lines.join("\n")}\n` };
    },
  },
  {
    id: "routes-on-router/ruby",
    family: "routes-on-router",
    language: "ruby",
    description: "N Rails routes on one controller.",
    packs: ["rails"],
    baseN: 50,
    expects: (n) => ({ routes: n }),
    generate: (n) => {
      const routes = ["Rails.application.routes.draw do"];
      const actions = ["class ItemsController < ApplicationController"];
      for (const i of range(n)) {
        routes.push(`  get "/r/${i}", to: "items#action_${i}"`);
        actions.push(
          `  def action_${i}`,
          `    render json: { id: ${i} }`,
          "  end",
        );
      }
      routes.push("end");
      actions.push("end");
      return {
        "config/routes.rb": `${routes.join("\n")}\n`,
        "app/controllers/application_controller.rb":
          "class ApplicationController < ActionController::API\nend\n",
        "app/controllers/items_controller.rb": `${actions.join("\n")}\n`,
      };
    },
  },
  {
    id: "mounted-routers/ruby",
    family: "mounted-routers",
    language: "ruby",
    description: "N Rails engines mounted on one host routes file.",
    packs: ["rails=suss.rails.json"],
    baseN: 20,
    expects: (n) => ({ routes: n }),
    generate: (n) => {
      const files: Record<string, string> = {
        "suss.rails.json": RAILS_ENGINES_CONFIG,
        "app/controllers/application_controller.rb":
          "class ApplicationController < ActionController::API\nend\n",
      };
      const hostRoutes = ["Rails.application.routes.draw do"];
      for (const i of range(n)) {
        hostRoutes.push(`  mount Mod${i}::Engine, at: "/m${i}"`);
        files[`engines/mod${i}/lib/mod${i}/engine.rb`] = [
          `module Mod${i}`,
          "  class Engine < ::Rails::Engine",
          `    isolate_namespace Mod${i}`,
          "  end",
          "end",
          "",
        ].join("\n");
        files[`engines/mod${i}/config/routes.rb`] = [
          `Mod${i}::Engine.routes.draw do`,
          '  get "/item", to: "items#show"',
          "end",
          "",
        ].join("\n");
        files[`engines/mod${i}/app/controllers/mod${i}/items_controller.rb`] = [
          `module Mod${i}`,
          "  class ItemsController < ActionController::API",
          "    def show",
          `      render json: { part: ${i} }`,
          "    end",
          "  end",
          "end",
          "",
        ].join("\n");
      }
      hostRoutes.push("end");
      files["config/routes.rb"] = `${hostRoutes.join("\n")}\n`;
      return files;
    },
  },
  {
    id: "middleware-stack/ruby",
    family: "middleware-stack",
    language: "ruby",
    description: "N Rails `before_action` filters on `ApplicationController`.",
    packs: ["rails"],
    baseN: 30,
    expects: (n) => ({
      routes: 4,
      middleware: n,
      handlerTransitions: 4 * (n + 1),
    }),
    generate: (n) => {
      const appController = [
        "class ApplicationController < ActionController::API",
      ];
      for (const i of range(n)) {
        appController.push(`  before_action :guard_${i}`);
      }
      appController.push("", "  private", "");
      for (const i of range(n)) {
        appController.push(
          `  def guard_${i}`,
          '    head :unauthorized unless request.headers["X-Token"]',
          "  end",
        );
      }
      appController.push("end");

      const routes = ["Rails.application.routes.draw do"];
      const items = ["class ItemsController < ApplicationController"];
      for (const j of range(4)) {
        routes.push(`  get "/route/${j}", to: "items#route_${j}"`);
        items.push(
          `  def route_${j}`,
          `    render json: { ok: ${j} }`,
          "  end",
        );
      }
      routes.push("end");
      items.push("end");

      return {
        "config/routes.rb": `${routes.join("\n")}\n`,
        "app/controllers/application_controller.rb": `${appController.join("\n")}\n`,
        "app/controllers/items_controller.rb": `${items.join("\n")}\n`,
      };
    },
  },
  {
    id: "shared-object/ruby",
    family: "shared-object",
    language: "ruby",
    description:
      "One shared hash written to in N methods and read in N methods.",
    packs: ["faraday"],
    baseN: 30,
    expects: (n) => ({ clients: n, clientsWithPath: n }),
    generate: (n) => {
      const lines = [
        'require "faraday"',
        "",
        'STATE = { url: "https://api.example.com/init", tag: "init" }',
        "",
      ];
      for (const i of range(n)) {
        lines.push(
          `def write_${i}`,
          `  STATE[:url] = "https://api.example.com/w/${i}"`,
          "end",
          "",
        );
      }
      for (const i of range(n)) {
        lines.push(`def read_${i}`, "  Faraday.get(STATE[:url])", "end", "");
      }
      return { "main.rb": `${lines.join("\n")}\n` };
    },
  },
  {
    id: "base-class-overrides/ruby",
    family: "base-class-overrides",
    language: "ruby",
    description:
      "N classes extending one base class whose method calls an overridden method.",
    packs: ["faraday"],
    baseN: 40,
    expects: () => ({ clients: 1, clientsWithPath: 1 }),
    generate: (n) => {
      const lines = [
        'require "faraday"',
        "",
        "class BaseClient",
        "  def endpoint",
        '    "https://api.example.com/base"',
        "  end",
        "  def run",
        "    Faraday.get(endpoint)",
        "  end",
        "end",
        "",
      ];
      for (const i of range(n)) {
        lines.push(
          `class Client${i} < BaseClient`,
          "  def endpoint",
          `    "https://api.example.com/s/${i}"`,
          "  end",
          "end",
          "",
          `def run_${i}`,
          `  Client${i}.new.run`,
          "end",
          "",
        );
      }
      return { "main.rb": `${lines.join("\n")}\n` };
    },
  },
  {
    id: "barrel-imports/ruby",
    family: "barrel-imports",
    language: "ruby",
    description:
      "N Rails controllers including one shared `ActiveSupport::Concern`.",
    packs: ["rails", "faraday"],
    baseN: 20,
    expects: (n) => ({
      routes: n,
      clients: n,
      clientsWithPath: n,
      middleware: 1,
    }),
    generate: (n) => {
      const concern = [
        "module SharedHelpers",
        "  extend ActiveSupport::Concern",
        "",
        "  included do",
        "    before_action :verify_shared",
        "  end",
        "",
        "  def verify_shared",
        '    head :unauthorized unless request.headers["X-Auth"]',
        "  end",
        "",
      ];
      const routes = ["Rails.application.routes.draw do"];
      const files: Record<string, string> = {
        "app/controllers/application_controller.rb":
          "class ApplicationController < ActionController::API\nend\n",
      };
      for (const i of range(n)) {
        concern.push(
          `  def url_${i}`,
          `    "https://api.example.com/h/${i}"`,
          "  end",
        );
        routes.push(`  get "/c/${i}", to: "c${i}#show"`);
        files[`app/controllers/c${i}_controller.rb`] = [
          'require "faraday"',
          "",
          `class C${i}Controller < ApplicationController`,
          "  include SharedHelpers",
          "",
          "  def show",
          `    Faraday.get(url_${i})`,
          `    render json: { id: ${i} }`,
          "  end",
          "end",
          "",
        ].join("\n");
      }
      concern.push("end");
      routes.push("end");
      files["app/controllers/concerns/shared_helpers.rb"] =
        `${concern.join("\n")}\n`;
      files["config/routes.rb"] = `${routes.join("\n")}\n`;
      return files;
    },
  },
  {
    id: "dispatch-table/ruby",
    family: "dispatch-table",
    language: "ruby",
    description:
      "A hash of N handler methods called through a computed key from a Rails action.",
    packs: ["rails", "faraday"],
    baseN: 40,
    expects: (n) => ({ routes: 1, clients: n, clientsWithPath: n }),
    generate: (n) => {
      const entries = range(n).map((i) => `    "k${i}" => :fn_${i},`);
      const methods = range(n).flatMap((i) => [
        `  def fn_${i}`,
        `    Faraday.get("https://api.example.com/table/${i}")`,
        "  end",
      ]);
      const controller = [
        'require "faraday"',
        "",
        "class DispatchController < ApplicationController",
        "  HANDLERS = {",
        ...entries,
        "  }",
        "",
        "  def show",
        "    target = HANDLERS[params[:kind]]",
        "    send(target) if target",
        "    render json: { ok: true }",
        "  end",
        "",
        "  private",
        "",
        ...methods,
        "end",
      ];
      return {
        "config/routes.rb":
          'Rails.application.routes.draw do\n  get "/dispatch/:kind", to: "dispatch#show"\nend\n',
        "app/controllers/application_controller.rb":
          "class ApplicationController < ActionController::API\nend\n",
        "app/controllers/dispatch_controller.rb": `${controller.join("\n")}\n`,
      };
    },
  },
  {
    id: "rest-entry-reads/ruby",
    family: "rest-entry-reads",
    language: "ruby",
    description:
      "One method that reads an entry of its `*args` and one of its `**options` N times each.",
    packs: ["faraday"],
    baseN: 900,
    expects: () => ({ clients: 1, clientsWithPath: 1 }),
    generate: (n) => {
      const lines = [
        'require "faraday"',
        "",
        "def load(*args, **options)",
        "  seen = []",
        ...range(n).flatMap((i) => [
          `  seen.push(args[${i % 8}])`,
          `  seen.push(options[:key${i % 8}])`,
        ]),
        '  Faraday.get("https://api.example.com/items")',
        "end",
      ];
      return { "main.rb": `${lines.join("\n")}\n` };
    },
  },
  {
    id: "client-factory/ruby",
    family: "client-factory",
    language: "ruby",
    description: "N Faraday clients built by one factory method.",
    packs: ["faraday"],
    baseN: 30,
    expects: (n) => ({ clients: n, clientsWithPath: n }),
    generate: (n) => {
      const lines = [
        'require "faraday"',
        "",
        "def make_client(base_url)",
        "  Faraday.new(url: base_url)",
        "end",
        "",
      ];
      for (const i of range(n)) {
        lines.push(
          `CLIENT_${i} = make_client("https://svc${i}.example.com/v1")`,
          `def load_${i}`,
          `  CLIENT_${i}.get("/items")`,
          "end",
          "",
        );
      }
      return { "main.rb": `${lines.join("\n")}\n` };
    },
  },
  {
    id: "circle-of-callers/ruby",
    family: "circle-of-callers",
    language: "ruby",
    description:
      "Twelve clients whose options go through methods that call each other in a circle, with N times as many pairs of them.",
    packs: ["faraday"],
    baseN: 50,
    expects: () => ({ clients: CIRCLE_CLIENTS }),
    generate: (n) => {
      const size = circleSize(n, 23);
      const steps = range(size).flatMap((i) => [
        `def step_${i}(options, depth)`,
        "  return options if depth == 0",
        "",
        `  step_${(i + 1) % size}(options, depth - 1)`,
        "end",
        "",
      ]);
      const clients = range(CIRCLE_CLIENTS).flatMap((i) => [
        `def load_${i}`,
        `  options = step_${i}({ url: "https://api.example.com/items" }, ${i})`,
        "  Faraday.get(options[:url])",
        "end",
        "",
      ]);
      const lines = ['require "faraday"', "", ...steps, ...clients];
      return { "main.rb": `${lines.join("\n")}\n` };
    },
  },
];
