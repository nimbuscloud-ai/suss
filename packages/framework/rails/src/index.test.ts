import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { preloadRubyGrammar } from "@suss/adapter-ruby";
import { routePathsMeet } from "@suss/ir-core";

import { railsFramework } from "./index.js";
import { loadedRoutesIn } from "./loadedRoutes.js";
import { readRoutes } from "./routes.js";

import type { ControllerActions } from "@suss/adapter-ruby";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "..",
);
const fixtureRoot = path.join(repoRoot, "fixtures", "ruby-rails");

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

beforeAll(async () => {
  await preloadRubyGrammar();
});

function pattern(pack: ReturnType<typeof railsFramework>): ControllerActions {
  const [first] = pack.discovery;
  expect(first?.type).toBe("controllerActions");
  return first as ControllerActions;
}

/** The first route the pattern gives an action, the one Rails declares first. */
function firstRoute(
  p: ControllerActions,
  controllerQualifiedName: string,
  actionName: string,
) {
  return p.routesFor(controllerQualifiedName, actionName)[0] ?? null;
}

describe("railsFramework", () => {
  it("states the pack's own shape, with Rails' vocabulary on the pattern", () => {
    const pack = railsFramework({
      root: path.join(fixtureRoot, "app"),
      routesFile: path.join(fixtureRoot, "config/routes.rb"),
    });
    expect(pack.name).toBe("rails");
    expect(pack.protocol).toBe("http");
    const p = pattern(pack);
    expect(p.baseClassNames).toEqual(["ApplicationController"]);
    expect(p.ancestryRootClassNames).toEqual([
      "ActionController::Base",
      "ActionController::API",
    ]);
    expect(p.pathConvention).toBe("railsUnderscore");
    expect(p.defaultStatusCode).toBe(200);
  });

  it("says ActiveSupport's presence gives back nil for a blank value, so `x.presence || y` falls back", () => {
    const pack = railsFramework({
      root: path.join(fixtureRoot, "app"),
      routesFile: path.join(fixtureRoot, "config/routes.rb"),
    });
    expect(pack.blankToNil).toEqual(["presence"]);
  });

  it("says ActiveSupport's present? is true and blank? is false of a value that is present", () => {
    const pack = railsFramework({
      root: path.join(fixtureRoot, "app"),
      routesFile: path.join(fixtureRoot, "config/routes.rb"),
    });
    expect(pack.presenceMethods).toEqual({ "present?": true, "blank?": false });
  });

  it("declares the calls Rails gives an action for sending a response, with the status each redirect defaults to and where render takes a JSON body", () => {
    const p = pattern(railsFramework({ configDirectory: "/repo" }));
    const checks = p.responseStatusCalls?.filter(
      ({ defaultStatusCode }) => defaultStatusCode === 401,
    );
    expect(p.responseStatusCalls).toEqual([
      {
        name: "render",
        statusKeyword: "status",
        bodyKeyword: "json",
        bodySerializers: ["to_json", "as_json"],
      },
      { name: "head", statusArgument: 0, statusKeyword: "status" },
      { name: "redirect_to", statusKeyword: "status", defaultStatusCode: 302 },
      {
        name: "redirect_back",
        statusKeyword: "status",
        defaultStatusCode: 302,
      },
      ...(checks ?? []),
    ]);
  });

  it("declares the ActiveSupport calls whose block runs as part of the body, and that concerning's block is a module's", () => {
    const pack = railsFramework({ configDirectory: "/repo" });
    expect(pack.bodyBlocks).toEqual([
      { name: "included", moduleOnly: true },
      { name: "prepended", moduleOnly: true },
      { name: "class_methods", moduleOnly: true, definesClassMethods: true },
      { name: "concerning", moduleBody: true },
      { name: "with_options", passesItsOptions: true },
    ]);
  });

  it("declares Rack's status symbols, including the ones Rack renamed", () => {
    const p = pattern(railsFramework({ configDirectory: "/repo" }));
    expect(p.statusCodeNames).toMatchObject({
      ok: 200,
      created: 201,
      no_content: 204,
      not_found: 404,
      unprocessable_entity: 422,
      unprocessable_content: 422,
      internal_server_error: 500,
      bandwidth_limit_exceeded: 509,
      not_extended: 510,
    });
  });

  it("declares the methods Rails gives every controller", () => {
    const p = pattern(railsFramework({ configDirectory: "/repo" }));
    expect(p.inheritedMethodNames).toContain("params");
    expect(p.inheritedMethodNames).toContain("render");
    expect(p.inheritedMethodNames).toContain("redirect_to");
    // Devise defines this one, so Rails' own list leaves it to a project.
    expect(p.inheritedMethodNames).not.toContain("current_user");
  });

  it("adds a project's own inherited methods alongside Rails' own", () => {
    const p = pattern(
      railsFramework({
        configDirectory: "/repo",
        inheritedMethodNames: ["current_user"],
      }),
    );
    expect(p.inheritedMethodNames).toContain("params");
    expect(p.inheritedMethodNames).toContain("current_user");
  });

  it("adds a project's own base class names alongside the default", () => {
    const pack = railsFramework({
      root: path.join(fixtureRoot, "app"),
      baseClassNames: ["Api::BaseController"],
    });
    expect(pattern(pack).baseClassNames).toEqual([
      "ApplicationController",
      "Api::BaseController",
    ]);
  });

  it("defaults root and routesFile to what rails new scaffolds", () => {
    const pack = railsFramework({ configDirectory: "/repo" });
    const p = pattern(pack);
    expect(p.root).toBe("/repo/app");
    expect(p.routesFile).toBe("/repo/config/routes.rb");
  });

  it("resolves a relative root and routesFile from the file options came from", () => {
    const pack = railsFramework({
      root: "app",
      routesFile: "config/routes.rb",
      configDirectory: "/repo",
    });
    const p = pattern(pack);
    expect(p.root).toBe("/repo/app");
    expect(p.routesFile).toBe("/repo/config/routes.rb");
  });

  it("leaves an absolute root and routesFile alone", () => {
    const pack = railsFramework({
      root: "/srv/app",
      routesFile: "/srv/config/routes.rb",
      configDirectory: "/repo",
    });
    const p = pattern(pack);
    expect(p.root).toBe("/srv/app");
    expect(p.routesFile).toBe("/srv/config/routes.rb");
  });

  it("declares the routes file as a discovery input so the cache key reads it", () => {
    const pack = railsFramework({
      routesFile: "config/routes.rb",
      configDirectory: "/repo",
    });
    expect(pack.discoveryInputs?.([])).toEqual(["/repo/config/routes.rb"]);
  });

  it("is the module's default export too", async () => {
    const mod = await import("./index.js");
    expect(mod.default).toBe(railsFramework);
  });

  describe("the route table fixtures/ruby-rails' routes.rb produces", () => {
    function routeFor(qualifiedName: string, actionName: string) {
      const pack = railsFramework({
        root: path.join(fixtureRoot, "app"),
        routesFile: path.join(fixtureRoot, "config/routes.rb"),
      });
      return firstRoute(pattern(pack), qualifiedName, actionName);
    }

    it("binds the conventional resources actions the controller defines", () => {
      expect(routeFor("OrdersController", "index")).toEqual({
        method: "GET",
        path: "/orders",
      });
      expect(routeFor("OrdersController", "show")).toEqual({
        method: "GET",
        path: "/orders/:id",
      });
    });

    it("binds a member route declared inside member do ... end", () => {
      expect(routeFor("OrdersController", "cancel")).toEqual({
        method: "POST",
        path: "/orders/:id/cancel",
      });
    });

    it("binds a bare get ... to: route with its own literal path", () => {
      expect(routeFor("OrdersController", "summary")).toEqual({
        method: "GET",
        path: "/orders/:id/summary",
      });
    });

    it("binds a resource nested one level inside another, with the parent's own id param", () => {
      expect(routeFor("ItemsController", "index")).toEqual({
        method: "GET",
        path: "/orders/:order_id/items",
      });
    });

    it("binds a namespaced resource under its module prefix and path prefix", () => {
      expect(routeFor("Admin::ReportsController", "index")).toEqual({
        method: "GET",
        path: "/admin/reports",
      });
    });

    it("leaves an action the routes file never reaches unbound", () => {
      expect(routeFor("OrdersController", "preview")).toBeNull();
    });

    it("reports the mount gap the same way on every call, not just the first", () => {
      const pack = railsFramework({
        root: path.join(fixtureRoot, "app"),
        routesFile: path.join(fixtureRoot, "config/routes.rb"),
      });
      const p = pattern(pack);
      expect(p.routingGaps?.()).toEqual([
        expect.stringContaining("also declares mount"),
      ]);
      expect(p.routingGaps?.()).toEqual([
        expect.stringContaining("also declares mount"),
      ]);
    });

    it("says the app it does not read serves every path under the mount, and nothing else", () => {
      const pack = railsFramework({
        root: path.join(fixtureRoot, "app"),
        routesFile: path.join(fixtureRoot, "config/routes.rb"),
      });
      expect(pattern(pack).routedElsewhere?.()).toEqual([
        {
          by: "mount",
          path: "/sidekiq/{path*}",
          file: path.join(fixtureRoot, "config/routes.rb"),
          line: 1,
          written: "mount",
          routerUnread: true,
        },
      ]);
    });

    it("lists every route the file declares with the action it sends to, each as its action's binding writes it", () => {
      const pack = railsFramework({
        root: path.join(fixtureRoot, "app"),
        routesFile: path.join(fixtureRoot, "config/routes.rb"),
      });
      const declared = pattern(pack).declaredRoutes?.() ?? [];

      expect(declared).toContainEqual({
        method: "GET",
        path: "/orders/:order_id/items",
        to: "items#index",
      });
      expect(
        declared.find((route) => route.to === "admin/reports#index"),
      ).toEqual({
        method: "GET",
        path: "/admin/reports",
        to: "admin/reports#index",
      });
    });
  });

  describe("when the routes file does not exist", () => {
    function routeFor(qualifiedName: string, actionName: string) {
      const pack = railsFramework({
        root: path.join(fixtureRoot, "app"),
        routesFile: path.join(
          fixtureRoot,
          "config/routes-that-do-not-exist.rb",
        ),
      });
      return firstRoute(pattern(pack), qualifiedName, actionName);
    }

    it("falls back to Rails' RESTful naming convention for a conventional action name", () => {
      expect(routeFor("OrdersController", "index")).toEqual({
        method: "GET",
        path: "/orders",
      });
      expect(routeFor("OrdersController", "destroy")).toEqual({
        method: "DELETE",
        path: "/orders/:id",
      });
    });

    it("has nothing to say about a custom action name", () => {
      expect(routeFor("OrdersController", "cancel")).toBeNull();
    });

    it("gives update both PATCH and PUT", () => {
      const pack = railsFramework({
        root: path.join(fixtureRoot, "app"),
        routesFile: path.join(
          fixtureRoot,
          "config/routes-that-do-not-exist.rb",
        ),
      });
      expect(pattern(pack).routesFor("OrdersController", "update")).toEqual([
        { method: "PATCH", path: "/orders/:id" },
        { method: "PUT", path: "/orders/:id" },
      ]);
    });

    it("records one gap saying the paths are assumed from naming", () => {
      const pack = railsFramework({
        root: path.join(fixtureRoot, "app"),
        routesFile: path.join(
          fixtureRoot,
          "config/routes-that-do-not-exist.rb",
        ),
      });
      const p = pattern(pack);
      expect(p.routingGaps?.()).toEqual([
        expect.stringContaining("RESTful naming convention"),
      ]);
    });
  });

  describe("the routes grammar, exercised through small snippets", () => {
    let dir: string;

    function routeFor(
      source: string,
      qualifiedName: string,
      actionName: string,
    ) {
      dir = makeTempDir("suss-rails-routes-");
      const file = path.join(dir, "routes.rb");
      fs.writeFileSync(file, source);
      const pack = railsFramework({ root: dir, routesFile: file });
      return firstRoute(pattern(pack), qualifiedName, actionName);
    }

    function routesFor(
      source: string,
      qualifiedName: string,
      actionName: string,
    ) {
      dir = makeTempDir("suss-rails-routes-");
      const file = path.join(dir, "routes.rb");
      fs.writeFileSync(file, source);
      const pack = railsFramework({ root: dir, routesFile: file });
      return pattern(pack).routesFor(qualifiedName, actionName);
    }

    it("routes update under both PATCH and PUT, the way resources does", () => {
      const plural =
        "Rails.application.routes.draw do\n" +
        "  resources :orders, only: [:update]\nend\n";
      expect(routesFor(plural, "OrdersController", "update")).toEqual([
        { method: "PATCH", path: "/orders/:id" },
        { method: "PUT", path: "/orders/:id" },
      ]);

      const singular =
        "Rails.application.routes.draw do\n  resource :profile\nend\n";
      expect(routesFor(singular, "ProfilesController", "update")).toEqual([
        { method: "PATCH", path: "/profile" },
        { method: "PUT", path: "/profile" },
      ]);
    });

    it("keeps both routes of an action declared in a member and a collection block", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  resources :accounts, only: [:index] do\n" +
        "    member do\n      post :suspend\n    end\n" +
        "    collection do\n      post :suspend\n    end\n" +
        "  end\nend\n";
      expect(routesFor(source, "AccountsController", "suspend")).toEqual([
        { method: "POST", path: "/accounts/:id/suspend" },
        { method: "POST", path: "/accounts/suspend" },
      ]);
    });

    it("keeps one copy of a route declared twice", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        '  get "status" => "health#show"\n' +
        '  get "status" => "health#show"\nend\n';
      expect(routesFor(source, "HealthController", "show")).toEqual([
        { method: "GET", path: "/status" },
      ]);
    });

    it("gives a singular resource its six actions, no index and no :id", () => {
      const source =
        "Rails.application.routes.draw do\n  resource :profile\nend\n";
      expect(routeFor(source, "ProfilesController", "show")).toEqual({
        method: "GET",
        path: "/profile",
      });
      expect(routeFor(source, "ProfilesController", "update")).toEqual({
        method: "PATCH",
        path: "/profile",
      });
      expect(routeFor(source, "ProfilesController", "index")).toBeNull();
    });

    it("restricts resources to only: the listed conventional actions", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  resources :orders, only: [:index]\nend\n";
      expect(routeFor(source, "OrdersController", "index")).toEqual({
        method: "GET",
        path: "/orders",
      });
      expect(routeFor(source, "OrdersController", "destroy")).toBeNull();
    });

    it("excludes an action listed under except:", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  resources :orders, except: [:destroy]\nend\n";
      expect(routeFor(source, "OrdersController", "index")).toEqual({
        method: "GET",
        path: "/orders",
      });
      expect(routeFor(source, "OrdersController", "destroy")).toBeNull();
    });

    it("reads only: and except: in every spelling of a list Rails takes", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  resources :orders, only: %i[index]\n" +
        "  resources :invoices, only: %w[show]\n" +
        '  resources :refunds, except: ["destroy", :update]\n' +
        "end\n";
      expect(routeFor(source, "OrdersController", "index")).toEqual({
        method: "GET",
        path: "/orders",
      });
      expect(routeFor(source, "OrdersController", "show")).toBeNull();
      expect(routeFor(source, "InvoicesController", "show")).toEqual({
        method: "GET",
        path: "/invoices/:id",
      });
      expect(routeFor(source, "InvoicesController", "index")).toBeNull();
      expect(routeFor(source, "RefundsController", "index")).toEqual({
        method: "GET",
        path: "/refunds",
      });
      expect(routeFor(source, "RefundsController", "destroy")).toBeNull();
      expect(routeFor(source, "RefundsController", "update")).toBeNull();
    });

    it("reads a namespace, a resource and a concern written as a string, as Rails does", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        '  concern "pageable" do\n' +
        '    get "page"\n' +
        "  end\n" +
        '  namespace "settings" do\n' +
        '    resources "tokens", only: [:index], concerns: ["pageable"]\n' +
        "  end\n" +
        "end\n";
      expect(routeFor(source, "Settings::TokensController", "index")).toEqual({
        method: "GET",
        path: "/settings/tokens",
      });
      expect(routeFor(source, "Settings::TokensController", "page")).toEqual({
        method: "GET",
        path: "/settings/tokens/:token_id/page",
      });
    });

    it("writes an optional scope as the set of paths it allows, which a client's plain path meets", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        '  scope "(/locale/:locale)", locale: /en|fr/ do\n' +
        "    resources :articles, only: [:index, :show]\n" +
        "  end\nend\n";
      const index = routeFor(source, "ArticlesController", "index");
      expect(index).toEqual({
        method: "GET",
        path: "/(|locale/:locale/)articles",
      });
      expect(routePathsMeet(index?.path ?? "", "/articles")).toBe(true);
      expect(routePathsMeet(index?.path ?? "", "/locale/fr/articles")).toBe(
        true,
      );
      expect(routePathsMeet(index?.path ?? "", "/fr/articles")).toBe(false);
      expect(routeFor(source, "ArticlesController", "show")).toEqual({
        method: "GET",
        path: "/(|locale/:locale/)articles/:id",
      });
    });

    it("binds a route declared inside collection do ... end, with no :id", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  resources :orders do\n" +
        "    collection do\n" +
        "      get :search\n" +
        "    end\n" +
        "  end\nend\n";
      expect(routeFor(source, "OrdersController", "search")).toEqual({
        method: "GET",
        path: "/orders/search",
      });
    });

    it("binds a bare verb route inside a resources block through on: :member", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  resources :orders do\n" +
        "    post :cancel, on: :member\n" +
        "  end\nend\n";
      expect(routeFor(source, "OrdersController", "cancel")).toEqual({
        method: "POST",
        path: "/orders/:id/cancel",
      });
    });

    it("binds a bare verb route inside a resources block through on: :collection", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  resources :orders do\n" +
        "    get :search, on: :collection\n" +
        "  end\nend\n";
      expect(routeFor(source, "OrdersController", "search")).toEqual({
        method: "GET",
        path: "/orders/search",
      });
    });

    it("takes a bare verb route's action from a string as well as a symbol", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  resources :orders do\n" +
        '    collection { get "search" }\n' +
        "  end\nend\n";
      expect(routeFor(source, "OrdersController", "search")).toEqual({
        method: "GET",
        path: "/orders/search",
      });
    });

    it("serves the action given by a bare verb's action: keyword at the path its first argument spells", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  resources :rooms, only: [] do\n" +
        "    member do\n" +
        "      post :recording, action: :start_recording\n" +
        "      delete :recording, action: :stop_recording\n" +
        "    end\n" +
        "  end\n" +
        '  get "status", controller: "health", action: "show"\n' +
        "end\n";
      expect(routeFor(source, "RoomsController", "start_recording")).toEqual({
        method: "POST",
        path: "/rooms/:id/recording",
      });
      expect(routeFor(source, "RoomsController", "stop_recording")).toEqual({
        method: "DELETE",
        path: "/rooms/:id/recording",
      });
      expect(routeFor(source, "RoomsController", "recording")).toBeNull();
      expect(routeFor(source, "HealthController", "show")).toEqual({
        method: "GET",
        path: "/status",
      });
    });

    it("takes a bare verb's action from a one-word path, with each hyphen as an underscore", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  resources :users, only: [] do\n" +
        '    member { post "reset-bounce-score" }\n' +
        "  end\n" +
        "end\n";
      expect(
        routesFor(source, "UsersController", "reset_bounce_score"),
      ).toEqual([{ method: "POST", path: "/users/:id/reset-bounce-score" }]);
      expect(
        routesFor(source, "UsersController", "reset-bounce-score"),
      ).toEqual([]);
    });

    it("routes a bare verb whose path is words joined by slashes to the controller and action they spell", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        '  post "/orders/refresh-totals", format: "json"\n' +
        '  get "reports/daily(.:format)"\n' +
        "  namespace :admin do\n" +
        '    get "audit/entries/recent"\n' +
        "  end\n" +
        '  get "/orders/:id/print"\n' +
        '  get "/orders/archive", to: redirect("/orders")\n' +
        '  get "/orders/pending", action: :index, controller: "orders"\n' +
        "end\n";
      expect(routesFor(source, "OrdersController", "refresh_totals")).toEqual([
        { method: "POST", path: "/orders/refresh-totals" },
      ]);
      expect(routesFor(source, "ReportsController", "daily")).toEqual([
        { method: "GET", path: "/reports(/daily|/daily.:format)" },
      ]);
      expect(
        routesFor(source, "Admin::Audit::EntriesController", "recent"),
      ).toEqual([{ method: "GET", path: "/admin/audit/entries/recent" }]);
      expect(routesFor(source, "OrdersController", "print")).toEqual([]);
      expect(routesFor(source, "OrdersController", "archive")).toEqual([]);
      expect(routesFor(source, "OrdersController", "pending")).toEqual([]);
      expect(routesFor(source, "OrdersController", "index")).toEqual([
        { method: "GET", path: "/orders/pending" },
      ]);
    });

    it("takes no action from a bare verb's path of more than one word", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  resources :stories, only: [] do\n" +
        '    get "/stories/:short_id", to: redirect("/s/%{short_id}")\n' +
        '    get "details/:id(/:tab)", action: options.fetch(:action, :show)\n' +
        "  end\n" +
        "end\n";
      expect(
        routesFor(source, "StoriesController", "/stories/:short_id"),
      ).toEqual([]);
      expect(
        routesFor(source, "StoriesController", "details/:id(/:tab)"),
      ).toEqual([]);
    });

    it("replays a block looped over a word list once per element", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  %w[users u].each_with_index do |root_path, index|\n" +
        '    get "#{root_path}" => "users#index", :constraints => { format: "html" }\n' +
        "    resources :users, only: %i[create], path: root_path do\n" +
        '      collection { get "check_username" }\n' +
        "    end\n" +
        '    get "#{root_path}/random-username" => "users#generate_random_username"\n' +
        '    get "#{root_path}/echo/#{index}" => "users#echo"\n' +
        "  end\n" +
        "  %w[guidelines rules conduct].each do |guidelines_alias|\n" +
        '    get guidelines_alias => "static#show", :id => "guidelines"\n' +
        "  end\n" +
        '  [:a, :b].each { |name| get name => "letters#show" }\n' +
        '  %i[c d].each { |name| get name => "symbols#show" }\n' +
        '  %w[e].map { |name| get name => "mapped#show" }\n' +
        '  %w[f].each { get "f" => "unbound#show" }\n' +
        '  [g].each { |name| get name => "unspelled#show" }\n' +
        "end\n";
      expect(routeFor(source, "UsersController", "index")).toEqual({
        method: "GET",
        path: "/users",
      });
      expect(routeFor(source, "UsersController", "create")).toEqual({
        method: "POST",
        path: "/users",
      });
      expect(routeFor(source, "UsersController", "check_username")).toEqual({
        method: "GET",
        path: "/users/check_username",
      });
      expect(
        routeFor(source, "UsersController", "generate_random_username"),
      ).toEqual({ method: "GET", path: "/users/random-username" });
      expect(routeFor(source, "UsersController", "echo")).toEqual({
        method: "GET",
        path: "/users/echo/0",
      });
      expect(routeFor(source, "StaticController", "show")).toEqual({
        method: "GET",
        path: "/guidelines",
      });
      expect(routeFor(source, "LettersController", "show")).toEqual({
        method: "GET",
        path: "/a",
      });
      expect(routeFor(source, "SymbolsController", "show")).toEqual({
        method: "GET",
        path: "/c",
      });
      expect(routeFor(source, "MappedController", "show")).toBeNull();
      expect(routeFor(source, "UnboundController", "show")).toBeNull();
      expect(routeFor(source, "UnspelledController", "show")).toBeNull();
    });

    it("reads action: written in Ruby 3.1's shorthand as the loop variable of that name", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  %w[diff annotate].each do |action|\n" +
        '    get "files/#{action}", controller: "repositories", action:\n' +
        "  end\n" +
        "end\n";
      expect(routesFor(source, "RepositoriesController", "diff")).toEqual([
        { method: "GET", path: "/files/diff" },
      ]);
      expect(routesFor(source, "RepositoriesController", "annotate")).toEqual([
        { method: "GET", path: "/files/annotate" },
      ]);
      expect(routesFor(source, "RepositoriesController", "files/diff")).toEqual(
        [],
      );
    });

    it("leaves a loop over anything but a literal list unread", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  Discourse.filters.each do |filter|\n" +
        '    get "#{filter}" => "list##{filter}"\n' +
        "  end\n" +
        "end\n";
      expect(routeFor(source, "ListController", "latest")).toBeNull();
    });

    it("continues a hash-rocket route inside member or collection from the resource", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  namespace :admin do\n" +
        "    resources :backups, only: [:index] do\n" +
        "      member do\n" +
        '        put "" => "backups#email", :constraints => { id: /.+/ }\n' +
        '        post "restore" => "backups#restore"\n' +
        "      end\n" +
        "      collection do\n" +
        '        get "logs/:id" => "backup_logs#show"\n' +
        "      end\n" +
        "    end\n" +
        "  end\nend\n";
      expect(routeFor(source, "Admin::BackupsController", "email")).toEqual({
        method: "PUT",
        path: "/admin/backups/:id",
      });
      expect(routeFor(source, "Admin::BackupsController", "restore")).toEqual({
        method: "POST",
        path: "/admin/backups/:id/restore",
      });
      expect(routeFor(source, "Admin::BackupLogsController", "show")).toEqual({
        method: "GET",
        path: "/admin/backups/logs/:id",
      });
    });

    it("reads a keyword written with a hash rocket the same as with a colon", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        '  get "dashboard" => "dashboard#index", :constraints => { format: /json/ }\n' +
        "  resources :orders, :only => [:index]\n" +
        "end\n";
      expect(routeFor(source, "DashboardController", "index")).toEqual({
        method: "GET",
        path: "/dashboard",
      });
      expect(routeFor(source, "OrdersController", "index")).toEqual({
        method: "GET",
        path: "/orders",
      });
      expect(routeFor(source, "OrdersController", "show")).toBeNull();
    });

    it("nests a bare verb route inside a resources block under the parent's id", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  resources :orders do\n" +
        "    get :search\n" +
        "  end\nend\n";
      expect(routeFor(source, "OrdersController", "search")).toEqual({
        method: "GET",
        path: "/orders/:order_id/search",
      });
    });

    it("hangs a bare verb route inside a singular resource block off the resource itself", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  resource :profile do\n" +
        "    get :avatar\n" +
        "  end\nend\n";
      expect(routeFor(source, "ProfilesController", "avatar")).toEqual({
        method: "GET",
        path: "/profile/avatar",
      });
    });

    it("nests a resource inside a singular resource under its path, with no id", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  resource :profile do\n" +
        "    resources :photos, only: [:index]\n" +
        "  end\nend\n";
      expect(routeFor(source, "PhotosController", "index")).toEqual({
        method: "GET",
        path: "/profile/photos",
      });
    });

    it("names the member segment after param:, and serves a shallow resource's nested members from the top", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  resources :accounts, param: :username, only: [:show] do\n" +
        "    resources :statuses, only: [:index]\n" +
        "  end\n" +
        "  resources :projects, only: [] do\n" +
        "    resources :categories, except: %i[index show], shallow: true\n" +
        "  end\nend\n";
      expect(routeFor(source, "AccountsController", "show")?.path).toBe(
        "/accounts/:username",
      );
      expect(routeFor(source, "StatusesController", "index")?.path).toBe(
        "/accounts/:account_username/statuses",
      );
      expect(routeFor(source, "CategoriesController", "new")?.path).toBe(
        "/projects/:project_id/categories/new",
      );
      expect(routeFor(source, "CategoriesController", "edit")?.path).toBe(
        "/categories/:id/edit",
      );
    });

    it("names the parameter a nested resource is under the way ActiveSupport singularizes its parent", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  resources :people do\n" +
        "    resources :photos, only: [:index]\n" +
        "  end\n" +
        "  resources :news do\n" +
        "    resources :comments, only: [:index]\n" +
        "  end\n" +
        "  resource :child, only: [:show]\nend\n";
      expect(routeFor(source, "PhotosController", "index")?.path).toBe(
        "/people/:person_id/photos",
      );
      expect(routeFor(source, "CommentsController", "index")?.path).toBe(
        "/news/:news_id/comments",
      );
      expect(routeFor(source, "ChildrenController", "show")?.path).toBe(
        "/child",
      );
    });

    it("routes a resource to the controller: it says, plural or singular", () => {
      const plural =
        "Rails.application.routes.draw do\n" +
        '  resources :items, controller: "widgets", only: [:index]\nend\n';
      expect(routeFor(plural, "WidgetsController", "index")).toEqual({
        method: "GET",
        path: "/items",
      });
      expect(routeFor(plural, "ItemsController", "index")).toBeNull();

      const singular =
        "Rails.application.routes.draw do\n" +
        '  resource :profile, controller: "users", only: [:show]\nend\n';
      expect(routeFor(singular, "UsersController", "show")).toEqual({
        method: "GET",
        path: "/profile",
      });
    });

    it("serves a resource at the path: it says, keyed by its own name", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        '  resources :items, path: "things" do\n' +
        "    resources :tags, only: [:index]\n" +
        "  end\nend\n";
      expect(routeFor(source, "ItemsController", "show")).toEqual({
        method: "GET",
        path: "/things/:id",
      });
      expect(routeFor(source, "TagsController", "index")).toEqual({
        method: "GET",
        path: "/things/:item_id/tags",
      });
    });

    it("applies scope path: and scope module: to everything nested inside it", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        '  scope module: "api", path: "v1" do\n' +
        "    resources :orders, only: [:index]\n" +
        "  end\nend\n";
      expect(routeFor(source, "Api::OrdersController", "index")).toEqual({
        method: "GET",
        path: "/v1/orders",
      });
    });

    it("applies a positional scope path to a bare verb route inside it", () => {
      const source =
        'API = "/api"\n' +
        "Rails.application.routes.draw do\n" +
        '  scope "#{API}/v1" do\n' +
        '    get "users/:id", to: "users#show"\n' +
        "  end\nend\n";
      expect(routeFor(source, "UsersController", "show")).toEqual({
        method: "GET",
        path: "/api/v1/users/:id",
      });
    });

    it("writes one slash between a scope path and the route under it", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        '  scope path: "/v1/" do\n' +
        '    get "/users/:id", to: "users#show"\n' +
        '    get "/", to: "home#index"\n' +
        "  end\nend\n";
      expect(routeFor(source, "UsersController", "show")).toEqual({
        method: "GET",
        path: "/v1/users/:id",
      });
      expect(routeFor(source, "HomeController", "index")).toEqual({
        method: "GET",
        path: "/v1",
      });
    });

    it("keys a verb route and root inside a namespace under its module", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  namespace :api do\n" +
        '    get "users/:id", to: "users#show"\n' +
        '    root to: "home#index"\n' +
        "  end\nend\n";
      expect(routeFor(source, "Api::UsersController", "show")).toEqual({
        method: "GET",
        path: "/api/users/:id",
      });
      expect(routeFor(source, "Api::HomeController", "index")).toEqual({
        method: "GET",
        path: "/api",
      });
      expect(routeFor(source, "UsersController", "show")).toBeNull();
    });

    it("marks a route that says format: false", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        '  get "search", to: "search#show", format: false\n' +
        '  get "feed", to: "search#feed"\n' +
        "end\n";
      expect(routeFor(source, "SearchController", "show")).toEqual({
        method: "GET",
        path: "/search",
        formatless: true,
      });
      expect(routeFor(source, "SearchController", "feed")).toEqual({
        method: "GET",
        path: "/feed",
      });
    });

    it("binds root to: to a GET on /", () => {
      const source =
        'Rails.application.routes.draw do\n  root to: "welcome#index"\nend\n';
      expect(routeFor(source, "WelcomeController", "index")).toEqual({
        method: "GET",
        path: "/",
      });
    });

    it('binds the bare root "controller#action" spelling the same way', () => {
      const source =
        'Rails.application.routes.draw do\n  root "welcome#index"\nend\n';
      expect(routeFor(source, "WelcomeController", "index")).toEqual({
        method: "GET",
        path: "/",
      });
    });

    it("has nothing to say when the file declares no routes at all", () => {
      const source = "Rails.application.routes.draw do\nend\n";
      expect(routeFor(source, "OrdersController", "index")).toBeNull();
    });

    it("skips a top-level call that carries no block before it finds the draw block", () => {
      const source =
        "SomeConfig.set(:x)\n" +
        "Rails.application.routes.draw do\n" +
        "  resources :orders, only: [:index]\nend\n";
      expect(routeFor(source, "OrdersController", "index")).toEqual({
        method: "GET",
        path: "/orders",
      });
    });

    it("skips a bare call written with a receiver inside the draw block", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  Rails.logger.info(:routing)\n" +
        "  resources :orders, only: [:index]\nend\n";
      expect(routeFor(source, "OrdersController", "index")).toEqual({
        method: "GET",
        path: "/orders",
      });
    });

    it("has nothing to say about a get ... to: target with no # separator", () => {
      const source =
        'Rails.application.routes.draw do\n  get "/reports", to: "reports"\nend\n';
      expect(routeFor(source, "ReportsController", "index")).toBeNull();
    });

    it("has nothing to say about resources with an unreadable name", () => {
      const source =
        "Rails.application.routes.draw do\n  resources name_variable\nend\n";
      expect(routeFor(source, "OrdersController", "index")).toBeNull();
    });

    it("has nothing to say about namespace with an unreadable name", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  namespace name_variable do\n" +
        "    resources :orders\n" +
        "  end\nend\n";
      expect(routeFor(source, "OrdersController", "index")).toBeNull();
    });

    it("has nothing to say about a member block outside a resources block", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  member do\n" +
        "    post :cancel\n" +
        "  end\nend\n";
      expect(routeFor(source, "OrdersController", "cancel")).toBeNull();
    });

    it("reads a namespace declared under an if", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  if Rails.env.development?\n" +
        "    namespace :private do\n" +
        "      resources :items, only: [:show]\n" +
        "    end\n" +
        "  end\nend\n";
      expect(routeFor(source, "Private::ItemsController", "show")).toEqual({
        method: "GET",
        path: "/private/items/:id",
      });
    });

    it("reads routes in every branch of an if, elsif, else", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  if Rails.env.test?\n" +
        "    resources :orders, only: [:index]\n" +
        "  elsif Rails.env.development?\n" +
        "    resources :items, only: [:index]\n" +
        "  else\n" +
        "    resources :users, only: [:index]\n" +
        "  end\nend\n";
      expect(routeFor(source, "OrdersController", "index")?.path).toBe(
        "/orders",
      );
      expect(routeFor(source, "ItemsController", "index")?.path).toBe("/items");
      expect(routeFor(source, "UsersController", "index")?.path).toBe("/users");
    });

    it("reads a route written with a trailing unless", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  mount Sidekiq::Web => '/sidekiq' unless Rails.env.production?\n" +
        "  get 'debug', to: 'debug#show' unless Rails.env.production?\n" +
        "end\n";
      expect(routeFor(source, "DebugController", "show")).toEqual({
        method: "GET",
        path: "/debug",
      });
    });

    it("reads a route under a case branch and one under a begin rescue", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  case ENV['MODE']\n" +
        "  when 'admin' then resources :admins, only: [:index]\n" +
        "  else resources :guests, only: [:index]\n" +
        "  end\n" +
        "  begin\n" +
        "    resources :reports, only: [:index]\n" +
        "  rescue NameError\n" +
        "    resources :fallbacks, only: [:index]\n" +
        "  end\nend\n";
      expect(routeFor(source, "AdminsController", "index")?.path).toBe(
        "/admins",
      );
      expect(routeFor(source, "GuestsController", "index")?.path).toBe(
        "/guests",
      );
      expect(routeFor(source, "ReportsController", "index")?.path).toBe(
        "/reports",
      );
      expect(routeFor(source, "FallbacksController", "index")?.path).toBe(
        "/fallbacks",
      );
    });

    it("does not take a call in the condition for a route", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  if feature_enabled?(:beta)\n" +
        "    resources :betas, only: [:index]\n" +
        "  end\nend\n";
      expect(routeFor(source, "BetasController", "index")?.path).toBe("/betas");
      const pack = railsFramework({
        root: dir,
        routesFile: path.join(dir, "routes.rb"),
      });
      expect(pattern(pack).routingGaps?.()).toEqual([]);
    });
  });

  describe("the routing calls a larger app spreads its routes across", () => {
    let dir: string;

    function packFor(source: string, drawn: Record<string, string> = {}) {
      dir = makeTempDir("suss-rails-routes-");
      const file = path.join(dir, "routes.rb");
      fs.writeFileSync(file, source);
      for (const [name, body] of Object.entries(drawn)) {
        fs.mkdirSync(path.join(dir, "routes"), { recursive: true });
        fs.writeFileSync(path.join(dir, "routes", `${name}.rb`), body);
      }
      return railsFramework({ root: dir, routesFile: file });
    }

    function routeFor(
      source: string,
      qualifiedName: string,
      actionName: string,
      drawn: Record<string, string> = {},
    ) {
      return firstRoute(
        pattern(packFor(source, drawn)),
        qualifiedName,
        actionName,
      );
    }

    it("reads a draw(:name) file under the scope the draw was written in", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  namespace :api do\n" +
        "    draw(:v1)\n" +
        "  end\nend\n";
      const drawn = { v1: "resources :orders, only: [:index]\n" };
      expect(routeFor(source, "Api::OrdersController", "index", drawn)).toEqual(
        { method: "GET", path: "/api/orders" },
      );
    });

    it("lists the drawn files beside the routes file as discovery inputs", () => {
      const pack = packFor(
        "Rails.application.routes.draw do\n  draw :v1\nend\n",
        {
          v1: "",
        },
      );
      expect(pack.discoveryInputs?.([])).toEqual([
        path.join(dir, "routes.rb"),
        path.join(dir, "routes", "v1.rb"),
      ]);
    });

    it("reports a draw whose file is missing as a gap", () => {
      const pack = packFor(
        "Rails.application.routes.draw do\n  draw(:missing)\nend\n",
      );
      const p = pattern(pack);
      expect(firstRoute(p, "OrdersController", "index")).toBeNull();
      expect(p.routingGaps?.()).toEqual([
        expect.stringContaining(
          "draws missing, but there is no missing.rb under routes/",
        ),
      ]);
    });

    it("walks a constraints block as if the block were not there", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  constraints(->(req) { req.format == :json }) do\n" +
        "    resources :orders, only: [:index]\n" +
        "  end\nend\n";
      expect(routeFor(source, "OrdersController", "index")).toEqual({
        method: "GET",
        path: "/orders",
      });
    });

    it("binds match ... via: to its first listed verb, and via: :all as a wildcard", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  match '/hook', to: 'hooks#receive', via: [:get, :post]\n" +
        "  match '/any', to: 'hooks#any', via: :all\n" +
        "end\n";
      expect(routeFor(source, "HooksController", "receive")).toEqual({
        method: "GET",
        path: "/hook",
      });
      expect(routeFor(source, "HooksController", "any")).toEqual({
        method: "*",
        path: "/any",
      });
    });

    it("replays a concern where a resource asks for it, in both spellings", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  concern :archivable do\n" +
        "    post :archive, on: :member\n" +
        "  end\n" +
        "  resources :orders, concerns: :archivable\n" +
        "  resources :invoices do\n" +
        "    concerns :archivable\n" +
        "  end\nend\n";
      expect(routeFor(source, "OrdersController", "archive")).toEqual({
        method: "POST",
        path: "/orders/:id/archive",
      });
      expect(routeFor(source, "InvoicesController", "archive")).toEqual({
        method: "POST",
        path: "/invoices/:id/archive",
      });
    });

    it("gives every call inside with_options its keywords, the call's own winning", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  with_options only: [:index] do\n" +
        "    resources :orders\n" +
        "    resources :invoices, only: [:show]\n" +
        "  end\nend\n";
      expect(routeFor(source, "OrdersController", "index")).not.toBeNull();
      expect(routeFor(source, "OrdersController", "show")).toBeNull();
      expect(routeFor(source, "InvoicesController", "show")).not.toBeNull();
      expect(routeFor(source, "InvoicesController", "index")).toBeNull();
    });

    it("puts a resource's controller under module: and keeps its path where it was", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  resources :polls, only: [:show] do\n" +
        "    resources :votes, only: :create, module: :polls\n" +
        "  end\nend\n";
      expect(routeFor(source, "Polls::VotesController", "create")).toEqual({
        method: "POST",
        path: "/polls/:poll_id/votes",
      });
    });

    it("continues a scope inside a resource block from the resource's nested path", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  resources :users, only: [] do\n" +
        "    scope module: :users do\n" +
        "      resource :role, only: [:show]\n" +
        "    end\n" +
        "  end\n" +
        "  resource :instance, only: [:show] do\n" +
        "    namespace :stats do\n" +
        "      resources :peers, only: [:index]\n" +
        "    end\n" +
        "  end\nend\n";
      expect(routeFor(source, "Users::RolesController", "show")).toEqual({
        method: "GET",
        path: "/users/:user_id/role",
      });
      expect(routeFor(source, "Stats::PeersController", "index")).toEqual({
        method: "GET",
        path: "/instance/stats/peers",
      });
    });

    it("routes a singular resource whose name already ends in s to that controller", () => {
      const source =
        "Rails.application.routes.draw do\n" +
        "  resource :settings, only: [:show]\n" +
        "  resource :status, only: [:show]\n" +
        "end\n";
      expect(routeFor(source, "SettingsController", "show")).toEqual({
        method: "GET",
        path: "/settings",
      });
      expect(routeFor(source, "StatusesController", "show")).toEqual({
        method: "GET",
        path: "/status",
      });
    });
  });

  describe("a path written as something other than one literal", () => {
    function routeFor(source: string, controller = "ReportsController") {
      const dir = makeTempDir("suss-rails-routes-");
      const file = path.join(dir, "routes.rb");
      fs.writeFileSync(file, source);
      const pack = railsFramework({ root: dir, routesFile: file });
      return firstRoute(pattern(pack), controller, "index");
    }

    const drawn = (body: string, before = ""): string =>
      `${before}Rails.application.routes.draw do\n${body}\nend\n`;

    it("reads a local variable assigned inside the draw block", () => {
      const source = drawn(
        '  prefix = "/api"\n  get prefix + "/reports", to: "reports#index"',
      );
      expect(routeFor(source)).toEqual({ method: "GET", path: "/api/reports" });
    });

    it("reads a constant defined above the draw block", () => {
      const source = drawn(
        '  get "#{API}/reports", to: "reports#index"',
        'API = "/api"\n',
      );
      expect(routeFor(source)).toEqual({ method: "GET", path: "/api/reports" });
    });

    it("reads a variable from an enclosing block", () => {
      const source = drawn(
        '  version = "v1"\n' +
          "  namespace :api do\n" +
          '    get "/#{version}/reports", to: "reports#index"\n' +
          "  end",
      );
      expect(routeFor(source, "Api::ReportsController")).toEqual({
        method: "GET",
        path: "/api/v1/reports",
      });
    });

    it("reads File.join", () => {
      const source = drawn(
        '  get File.join("/api", "reports"), to: "reports#index"',
      );
      expect(routeFor(source)).toEqual({ method: "GET", path: "/api/reports" });
    });

    it("reads the default of an ENV.fetch", () => {
      const source = drawn(
        '  get ENV.fetch("PREFIX", "/api") + "/reports", to: "reports#index"',
      );
      expect(routeFor(source)).toEqual({ method: "GET", path: "/api/reports" });
    });

    it("reads a computed target and hash-rocket path", () => {
      const source = drawn(
        '  prefix = "/api"\n' +
          '  get prefix + "/reports" => "reports#" + "index"',
      );
      expect(routeFor(source)).toEqual({ method: "GET", path: "/api/reports" });
    });

    it("has nothing to say when the prefix cannot be read", () => {
      const source = drawn(
        '  get ENV["PREFIX"] + "/reports", to: "reports#index"',
      );
      expect(routeFor(source)).toBeNull();
    });
  });

  describe("a path the deployment sets", () => {
    function drawnFrom(body: string): ControllerActions {
      const dir = makeTempDir("suss-rails-routes-");
      const file = path.join(dir, "routes.rb");
      fs.writeFileSync(
        file,
        `Rails.application.routes.draw do\n${body}\nend\n`,
      );
      return pattern(railsFramework({ root: dir, routesFile: file }));
    }

    /** What each declaration the routing left unread may serve, with what the routes file writes there. */
    const elsewhere = (p: ControllerActions) =>
      (p.routedElsewhere?.() ?? []).map((entry) => [
        entry.by,
        entry.path ?? null,
        entry.written,
      ]);

    it("says a route whose own path does not read may serve any path", () => {
      const p = drawnFrom(
        '  get "#{ENV.fetch("SHOP_ROOT")}/reports", to: "reports#index"',
      );

      expect(firstRoute(p, "ReportsController", "index")).toBeNull();
      expect(elsewhere(p)).toEqual([["unread", null, "get"]]);
    });

    it("says every route under a scope whose path does not read may serve any path, and reads the routes outside it", () => {
      const p = drawnFrom(
        '  scope ENV.fetch("SHOP_BASE") do\n' +
          '    get "/carts", to: "carts#index"\n' +
          "    resources :reports, only: [:index]\n" +
          '    root to: "home#show"\n' +
          '    mount Ledger::Web => "/ledger"\n' +
          "  end\n" +
          '  get "/status", to: "status#show"',
      );

      expect(firstRoute(p, "CartsController", "index")).toBeNull();
      expect(firstRoute(p, "ReportsController", "index")).toBeNull();
      expect(firstRoute(p, "HomeController", "show")).toBeNull();
      expect(firstRoute(p, "StatusController", "show")).toEqual({
        method: "GET",
        path: "/status",
      });
      expect(elsewhere(p)).toEqual([
        ["unread", null, "get"],
        ["unread", null, "resources"],
        ["unread", null, "root"],
        ["unread", null, "mount"],
      ]);
    });

    const FROM_A_FOLDER = `Dir[Rails.root.join("config/routes/*.rb")]`;
    const each = `${FROM_A_FOLDER}.each`;

    it.each([
      [
        "a file it evaluates",
        `${each} { |file| instance_eval(File.read(file)) }`,
        each,
      ],
      ["a file it loads", `${each} { |file| load file }`, each],
      ["a text", `instance_eval(File.read("x.rb"))`, "instance_eval"],
      [
        "a list suss can't read",
        `COUNTRIES.each { |one| get "/#{one}", to: "countries#show" }`,
        "COUNTRIES.each",
      ],
      [
        "a function that gets the router",
        "AdminRoutes.draw(self)",
        "AdminRoutes.draw",
      ],
      ["a module it is extended with", "extend AdminRoutes", "extend"],
      ["a gem's own call", "devise_for :users", "devise_for"],
    ])(
      "says that routes may come from %s, under the scope it is in",
      (_from, line, written) => {
        expect(elsewhere(drawnFrom(`  ${line}`))).toEqual([
          ["unread", "/{path*}", written],
        ]);
        expect(
          elsewhere(drawnFrom(`  namespace :admin do\n    ${line}\n  end`)),
        ).toEqual([["unread", "/admin/{path*}", written]]);
      },
    );

    it("says nothing of a library it requires, or of a call that adds no route", () => {
      const p = drawnFrom(
        '  require "sidekiq/web"\n' +
          '  direct(:homepage) { "https://example.com" }\n' +
          '  resolve("Basket") { [:basket] }\n' +
          "  Rails.logger.info(Time.now)\n" +
          "  Reports::Engine.setup(:csv)",
      );
      expect(elsewhere(p)).toEqual([]);
    });

    it.each([
      [`${each} { |file| load file }`, ["load"]],
      [`${each} { |file| require file }`, ["require"]],
      ['require "sidekiq/web"', []],
      ['require_relative "../lib/tenant_constraint"', []],
    ])(
      "says what the routes file runs beside its routes, %s",
      (line, written) => {
        const dir = makeTempDir("suss-rails-routes-");
        const file = path.join(dir, "routes.rb");
        fs.writeFileSync(
          file,
          `Rails.application.routes.draw do\nend\n${line}\n`,
        );
        const p = pattern(railsFramework({ root: dir, routesFile: file }));
        expect(elsewhere(p)).toEqual(
          written.map((one) => ["unread", null, one]),
        );
      },
    );

    it.each(["more/admin", "more/admin.rb"])(
      "reads the routes of a file that the routes file requires by its name, %s",
      (name) => {
        const dir = makeTempDir("suss-rails-routes-");
        const draw = (line: string) =>
          `Rails.application.routes.draw do\n  ${line}\nend\n`;
        const file = path.join(dir, "routes.rb");
        fs.writeFileSync(
          file,
          `require_relative "${name}"\n${draw('get "/status", to: "status#show"')}`,
        );
        fs.mkdirSync(path.join(dir, "more"));
        fs.writeFileSync(
          path.join(dir, "more/admin.rb"),
          draw('get "/admin/users", to: "users#index"'),
        );
        const pack = railsFramework({ root: dir, routesFile: file });

        expect(firstRoute(pattern(pack), "UsersController", "index")).toEqual({
          method: "GET",
          path: "/admin/users",
        });
        expect(elsewhere(pattern(pack))).toEqual([]);
        expect(pack.discoveryInputs?.([])).toContain(
          path.join(dir, "more/admin.rb"),
        );
      },
    );

    it("says the same of a namespace and a resource path that do not read", () => {
      const p = drawnFrom(
        '  namespace ENV.fetch("SHOP_AREA") do\n' +
          "    resources :carts, only: [:index]\n" +
          "  end\n" +
          '  resources :reports, only: [:index], path: ENV.fetch("SHOP_REPORTS")',
      );

      expect(firstRoute(p, "ReportsController", "index")).toBeNull();
      expect(elsewhere(p)).toEqual([
        ["unread", null, "resources"],
        ["unread", null, "resources"],
      ]);
    });
  });

  describe("engines the project keeps in its own tree", () => {
    let dir: string;

    const ENGINE_CLASS =
      "module Billing\n  class Engine < ::Rails::Engine\n    isolate_namespace Billing\n  end\nend\n";
    const ENGINE_ROUTES =
      "Billing::Engine.routes.draw do\n  resources :invoices, only: [:index]\nend\n";

    function write(relative: string, source: string): string {
      const file = path.join(dir, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, source);
      return file;
    }

    function projectWith(
      routes: string,
      files: Record<string, string> = {
        "engines/billing/lib/billing/engine.rb": ENGINE_CLASS,
        "engines/billing/config/routes.rb": ENGINE_ROUTES,
      },
      options: { routesFiles?: string[]; engineRoots?: string[] } = {},
    ) {
      dir = makeTempDir("suss-rails-engines-");
      write("config/routes.rb", routes);
      for (const [relative, source] of Object.entries(files)) {
        write(relative, source);
      }
      return railsFramework({
        configDirectory: dir,
        engineRoots: options.engineRoots ?? ["engines/*"],
        ...(options.routesFiles === undefined
          ? {}
          : { routesFiles: options.routesFiles }),
      });
    }

    const app = (body: string) =>
      `Rails.application.routes.draw do\n${body}\nend\n`;

    it("serves a mounted engine's routes under the mount path, keyed by its isolated namespace", () => {
      const pack = projectWith(app('  mount Billing::Engine, at: "/billing"'));
      expect(
        firstRoute(pattern(pack), "Billing::InvoicesController", "index"),
      ).toEqual({ method: "GET", path: "/billing/invoices" });
      expect(pattern(pack).routingGaps?.()).toEqual([]);
    });

    it("reads an engine whose module is written with a leading ::, mounted at the root", () => {
      const pack = projectWith(
        'Discourse::Application.routes.draw { mount ::Billing::Engine, at: "/" }\n',
        {
          "engines/billing/lib/billing/engine.rb":
            "module ::Billing\n  class Engine < ::Rails::Engine\n    engine_name :billing\n    isolate_namespace Billing\n  end\nend\n",
          "engines/billing/config/routes.rb":
            'Billing::Engine.routes.draw do\n  get "/invoices" => "invoices#index"\nend\n',
        },
      );
      expect(
        firstRoute(pattern(pack), "Billing::InvoicesController", "index"),
      ).toEqual({ method: "GET", path: "/invoices" });
    });

    it("reads the hash-rocket spelling of a mount", () => {
      const pack = projectWith(app('  mount Billing::Engine => "/billing"'));
      expect(
        firstRoute(pattern(pack), "Billing::InvoicesController", "index"),
      ).toEqual({ method: "GET", path: "/billing/invoices" });
    });

    it("mounts under the scope the mount was written in, with the engine's own module prefix", () => {
      const pack = projectWith(
        app(
          '  scope "/api", module: "api" do\n    mount ::Billing::Engine, at: "billing"\n  end',
        ),
      );
      expect(
        firstRoute(pattern(pack), "Billing::InvoicesController", "index"),
      ).toEqual({ method: "GET", path: "/api/billing/invoices" });
      expect(
        firstRoute(pattern(pack), "Api::Billing::InvoicesController", "index"),
      ).toBeNull();
    });

    it("reads an engine that isolates no namespace at the top-level controller key", () => {
      const pack = projectWith(app('  mount Billing::Engine, at: "/billing"'), {
        "engines/billing/lib/billing/engine.rb":
          "module Billing\n  class Engine < Rails::Engine\n    engine_name :billing\n  end\nend\n",
        "engines/billing/config/routes.rb": ENGINE_ROUTES,
      });
      expect(firstRoute(pattern(pack), "InvoicesController", "index")).toEqual({
        method: "GET",
        path: "/billing/invoices",
      });
    });

    it("reads an engine class its file reopens once, under the namespace the body with the base isolates", () => {
      const pack = projectWith(app('  mount Billing::Engine, at: "/billing"'), {
        "engines/billing/lib/billing/engine.rb": `${ENGINE_CLASS}class Billing::Engine\n  config.x = 1\nend\n`,
        "engines/billing/config/routes.rb": ENGINE_ROUTES,
      });
      expect(
        firstRoute(pattern(pack), "Billing::InvoicesController", "index"),
      ).toEqual({ method: "GET", path: "/billing/invoices" });
      expect(
        firstRoute(pattern(pack), "InvoicesController", "index"),
      ).toBeNull();
    });

    it("adds an application draw block in an engine's routes file to the app's routes", () => {
      const pack = projectWith(app('  get "ping" => "status#show"'), {
        "engines/billing/lib/billing/engine.rb": ENGINE_CLASS,
        "engines/billing/config/routes.rb":
          `${ENGINE_ROUTES}\n` +
          'Rails.application.routes.draw do\n  get "health" => "billing/status#show"\nend\n',
      });
      expect(
        firstRoute(pattern(pack), "Billing::StatusController", "show"),
      ).toEqual({ method: "GET", path: "/health" });
    });

    it("reads a mount from a routes.append block nested inside another block in an extra file", () => {
      const pack = projectWith(
        app('  get "ping" => "status#show"'),
        {
          "engines/billing/lib/billing/engine.rb": ENGINE_CLASS,
          "engines/billing/config/routes.rb": ENGINE_ROUTES,
          "engines/billing/plugin.rb":
            "after_initialize do\n" +
            "  Rails.application.routes.append do\n" +
            '    mount ::Billing::Engine, at: "/billing"\n' +
            "  end\nend\n",
        },
        { routesFiles: ["engines/*/plugin.rb"] },
      );
      expect(
        firstRoute(pattern(pack), "Billing::InvoicesController", "index"),
      ).toEqual({ method: "GET", path: "/billing/invoices" });
    });

    it("runs prepend blocks before the draw block and append blocks after, and keeps every route in that order", () => {
      const pack = projectWith(
        app('  get "first" => "status#show"'),
        {
          "extra/routes.rb":
            "Rails.application.routes.append do\n" +
            '  get "appended" => "status#show"\nend\n' +
            "Rails.application.routes.prepend do\n" +
            '  get "prepended" => "status#show"\nend\n',
        },
        { routesFiles: ["extra/routes.rb"], engineRoots: [] },
      );
      expect(pattern(pack).routesFor("StatusController", "show")).toEqual([
        { method: "GET", path: "/prepended" },
        { method: "GET", path: "/first" },
        { method: "GET", path: "/appended" },
      ]);
    });

    it("reads a draw block owned by the app's own Application class", () => {
      const pack = projectWith(
        'Shop::Application.routes.draw do\n  mount Billing::Engine, at: "/billing"\nend\n',
      );
      expect(
        firstRoute(pattern(pack), "Billing::InvoicesController", "index"),
      ).toEqual({ method: "GET", path: "/billing/invoices" });
    });

    it("reports a mount of something it knows no engine for as unread", () => {
      const pack = projectWith(app('  mount Sidekiq::Web => "/sidekiq"'));
      expect(pattern(pack).routingGaps?.()).toEqual([
        expect.stringContaining("also declares mount"),
      ]);
    });

    it("reports a mount with no path as unread", () => {
      const pack = projectWith(app("  mount Billing::Engine"));
      expect(pattern(pack).routingGaps?.()).toEqual([
        expect.stringContaining("also declares mount"),
      ]);
    });

    it("leaves an engine with no routes file mounted and empty", () => {
      const pack = projectWith(app('  mount Billing::Engine, at: "/billing"'), {
        "engines/billing/lib/billing/engine.rb": ENGINE_CLASS,
      });
      expect(
        firstRoute(pattern(pack), "Billing::InvoicesController", "index"),
      ).toBeNull();
      expect(pattern(pack).routingGaps?.()).toEqual([]);
    });

    it("stops an engine that mounts itself", () => {
      const pack = projectWith(app('  mount Billing::Engine, at: "/billing"'), {
        "engines/billing/lib/billing/engine.rb": ENGINE_CLASS,
        "engines/billing/config/routes.rb":
          "Billing::Engine.routes.draw do\n" +
          "  resources :invoices, only: [:index]\n" +
          '  mount Billing::Engine, at: "/again"\nend\n',
      });
      expect(
        firstRoute(pattern(pack), "Billing::InvoicesController", "index"),
      ).toEqual({ method: "GET", path: "/billing/invoices" });
    });

    it("lists every engine class file, engine routes file and extra file as a discovery input", () => {
      const pack = projectWith(
        app('  mount Billing::Engine, at: "/billing"'),
        {
          "engines/billing/lib/billing/engine.rb": ENGINE_CLASS,
          "engines/billing/config/routes.rb": ENGINE_ROUTES,
          "engines/billing/plugin.rb": "",
        },
        { routesFiles: ["engines/*/plugin.rb"] },
      );
      expect(pack.discoveryInputs?.([])).toEqual([
        path.join(dir, "config", "routes.rb"),
        path.join(dir, "engines", "billing", "lib", "billing", "engine.rb"),
        path.join(dir, "engines", "billing", "config", "routes.rb"),
        path.join(dir, "engines", "billing", "plugin.rb"),
      ]);
    });

    it("skips an engine root pattern that matches nothing, and a root with no lib/", () => {
      const pack = projectWith(
        app('  get "ping" => "status#show"'),
        {},
        {
          engineRoots: ["nowhere/*", "also/missing", "config"],
        },
      );
      expect(firstRoute(pattern(pack), "StatusController", "show")).toEqual({
        method: "GET",
        path: "/ping",
      });
      expect(pack.discoveryInputs?.([])).toEqual([
        path.join(dir, "config", "routes.rb"),
      ]);
    });

    it("skips a routes.draw block with no owner in front of routes, and lists a gem's routing call as unread", () => {
      const pack = projectWith(
        'routes.draw do\n  get "orphan" => "status#show"\nend\n' +
          app('  devise_for :users\n  get "ping" => "status#show"'),
      );
      const p = pattern(pack);
      expect(firstRoute(p, "StatusController", "show")).toEqual({
        method: "GET",
        path: "/ping",
      });
      expect(p.routingGaps?.()).toEqual([
        expect.stringContaining("also declares devise_for"),
      ]);
    });

    it("walks a gem's block written in the routes grammar under the enclosing scope, and says so", () => {
      const pack = projectWith(
        app(
          "  namespace :auth do\n" +
            "    devise_scope :user do\n" +
            "      resource :setup, only: [:show, :update], controller: :setup\n" +
            '      post "challenge", to: "challenges#create"\n' +
            "    end\n" +
            "  end\n" +
            '  direct :homepage do\n    "https://example.com"\n  end\n' +
            "  direct :commentable do |model|\n    route_for(model)\n  end",
        ),
      );
      const p = pattern(pack);
      expect(firstRoute(p, "Auth::SetupController", "update")).toEqual({
        method: "PATCH",
        path: "/auth/setup",
      });
      expect(firstRoute(p, "Auth::ChallengesController", "create")).toEqual({
        method: "POST",
        path: "/auth/challenge",
      });
      expect(p.routingGaps?.()).toEqual([
        expect.stringContaining("also declares direct"),
        "config/routes.rb wraps routes in devise_scope, which this pack does not know; it read the routes inside as though the wrapper didn't change their path or controller",
      ]);
    });

    it("walks a gem's block whose only routing call is under a conditional", () => {
      const pack = projectWith(
        app(
          "  authenticated :admin do\n" +
            "    if Rails.env.production?\n" +
            '      get "jobs", to: "jobs#index"\n' +
            "    end\n" +
            "  end",
        ),
      );
      const p = pattern(pack);
      expect(firstRoute(p, "JobsController", "index")).toEqual({
        method: "GET",
        path: "/jobs",
      });
      expect(p.routingGaps?.()).toEqual([
        expect.stringContaining("wraps routes in authenticated"),
      ]);
    });

    it("reads nothing from an extra routes file that does not exist", () => {
      dir = makeTempDir("suss-rails-engines-");
      const table = readRoutes({
        routesFile: {
          file: write("config/routes.rb", app('  get "ping" => "status#show"')),
          displayPath: "config/routes.rb",
        },
        engines: [],
        routesFiles: [
          { file: path.join(dir, "missing.rb"), displayPath: "missing.rb" },
        ],
        addedFiles: [],
        loaded: loadedRoutesIn(dir),
        displayPathOf: (file) => path.relative(dir, file),
        inflections: {},
      });
      expect(table.routesFor("status", "show")).toEqual([
        { method: "GET", path: "/ping" },
      ]);
      expect(table.gaps).toEqual([]);
    });
  });

  describe("acronyms the project registers with the inflector", () => {
    let dir: string;

    function write(relative: string, source: string): string {
      const file = path.join(dir, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, source);
      return file;
    }

    function projectWith(inflections: string | null) {
      dir = makeTempDir("suss-rails-acronyms-");
      write(
        "config/routes.rb",
        'Rails.application.routes.draw do\n  namespace :activitypub do\n    post "/inbox", to: "inboxes#create"\n  end\nend\n',
      );
      if (inflections !== null) {
        write("config/initializers/inflections.rb", inflections);
      }
      return railsFramework({ configDirectory: dir });
    }

    const INFLECTIONS =
      "ActiveSupport::Inflector.inflections(:en) do |inflect|\n  inflect.acronym 'ActivityPub'\nend\n";

    it("keys a controller under a registered acronym the way Rails does", () => {
      const pack = projectWith(INFLECTIONS);
      expect(
        firstRoute(pattern(pack), "ActivityPub::InboxesController", "create"),
      ).toEqual({ method: "POST", path: "/activitypub/inbox" });
      expect(pattern(pack).acronyms).toEqual(["ActivityPub"]);
    });

    it("splits the same name the ordinary way when nothing registers it", () => {
      const pack = projectWith(null);
      expect(
        firstRoute(pattern(pack), "ActivityPub::InboxesController", "create"),
      ).toBeNull();
      expect(pattern(pack).acronyms).toEqual([]);
    });

    it("declares the initializer as a discovery input so the cache key reads it", () => {
      const pack = projectWith(INFLECTIONS);
      expect(pack.discoveryInputs?.([])).toContain(
        path.join(dir, "config", "initializers", "inflections.rb"),
      );
    });

    it("reads the initializer from the app's root when the config file is kept elsewhere", () => {
      projectWith(INFLECTIONS);
      const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "suss-config-"));
      try {
        const pack = railsFramework({
          configDirectory: elsewhere,
          root: path.join(dir, "app"),
          routesFile: path.join(dir, "config", "routes.rb"),
        });
        expect(pattern(pack).acronyms).toEqual(["ActivityPub"]);
      } finally {
        fs.rmSync(elsewhere, { recursive: true, force: true });
      }
    });
  });

  describe("a root that is the Rails application's own directory", () => {
    let dir: string;

    function project(relatives: readonly string[]): void {
      dir = makeTempDir("suss-rails-root-");
      for (const relative of relatives) {
        const file = path.join(dir, relative);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(
          file,
          relative.endsWith("inflections.rb")
            ? "ActiveSupport::Inflector.inflections(:en) do |inflect|\n  inflect.acronym 'ActivityPub'\nend\n"
            : "",
        );
      }
    }

    const SCAFFOLD = [
      "app/controllers/application_controller.rb",
      "config/routes.rb",
      "config/cable.yml",
      "config/initializers/inflections.rb",
    ];

    it("looks controllers up under its app directory", () => {
      project(SCAFFOLD);
      const p = pattern(railsFramework({ configDirectory: dir, root: "." }));
      expect(p.root).toBe(path.join(dir, "app"));
    });

    it("reads config from the same place as a root set to app", () => {
      project(SCAFFOLD);
      const fromProject = railsFramework({ configDirectory: dir, root: "." });
      const fromApp = railsFramework({ configDirectory: dir, root: "app" });
      expect(fromProject.bootTemplates?.()).toEqual([
        path.join(dir, "config", "cable.yml"),
      ]);
      expect(fromProject.bootTemplates?.()).toEqual(fromApp.bootTemplates?.());
      expect(pattern(fromProject).acronyms).toEqual(["ActivityPub"]);
      expect(fromProject.discoveryInputs?.([])).toEqual(
        fromApp.discoveryInputs?.([]),
      );
    });

    it("keeps a root with an app directory and no config beside it as given", () => {
      project(["app/controllers/application_controller.rb"]);
      const p = pattern(railsFramework({ configDirectory: dir, root: "." }));
      expect(p.root).toBe(dir);
    });
  });

  describe("the YAML files Rails renders through ERB as it boots", () => {
    it("lists each YAML file directly under config, and no locale file", () => {
      const dir = makeTempDir("suss-rails-templates-");
      for (const relative of [
        "config/database.yml",
        "config/cable.yml",
        "config/routes.rb",
        "config/locales/en.yml",
      ]) {
        const file = path.join(dir, relative);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, "");
      }
      const pack = railsFramework({ configDirectory: dir });
      expect(pack.bootTemplates?.()).toEqual([
        path.join(dir, "config", "cable.yml"),
        path.join(dir, "config", "database.yml"),
      ]);
    });

    it("lists nothing for a project with no config directory", () => {
      const dir = makeTempDir("suss-rails-templates-");
      const pack = railsFramework({ configDirectory: dir });
      expect(pack.bootTemplates?.()).toEqual([]);
    });

    it("preserves declaration order across controllers in declaredRoutes and marks constrained routes narrowed", () => {
      const dir = makeTempDir("suss-rails-order-");
      fs.mkdirSync(path.join(dir, "config"), { recursive: true });
      fs.mkdirSync(path.join(dir, "app/controllers"), { recursive: true });
      fs.writeFileSync(
        path.join(dir, "config/routes.rb"),
        [
          "Rails.application.routes.draw do",
          '  get "/:sitemap", to: "sitemaps#show", constraints: { format: /xml/ }',
          "  constraints(subdomain: 'api') do",
          '    get "/ping", to: "pings#show"',
          "  end",
          '  get "/items/:id", to: "items#show"',
          '  get "/items/special", to: "specials#show"',
          '  get "/:slug", to: "sitemaps#fallback"',
          "end",
        ].join("\n"),
      );
      const pack = railsFramework({ configDirectory: dir });
      expect(pack.routesInOrder).toBe(true);
      const declared = pattern(pack).declaredRoutes?.() ?? [];
      expect(declared.map((r) => [r.path, r.to, r.narrowed ?? false])).toEqual([
        ["/:sitemap", "sitemaps#show", true],
        ["/ping", "pings#show", true],
        ["/items/:id", "items#show", false],
        ["/items/special", "specials#show", false],
        ["/:slug", "sitemaps#fallback", false],
      ]);
    });
  });
});
