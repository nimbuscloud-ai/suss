import { describe, expect, it } from "vitest";

import { controllerActionsPattern } from "./__fixtures__/railsControllerPattern.js";
import { ancestryOf } from "./ancestry.js";
import { NodeMap } from "./ast.js";
import { createConstantFileCache } from "./constantPath.js";
import { filterCoversAction } from "./filterCoverage.js";
import {
  controllerFilterChain,
  controllerFilters,
  filterOf,
  filterReference,
  filterUnit,
  unreadFilterReference,
} from "./filters.js";
import { parseRuby } from "./parser.js";
import { walkDefinitions } from "./scope.js";

import type { Ancestry, ReachedBody } from "./ancestry.js";
import type { FilterLink } from "./filters.js";
import type { ControllerActions } from "./pack.js";
import type { RbNode } from "./parser.js";

/** Rails' own filter vocabulary, the same values the pack supplies. */
const RAILS_LIKE: Partial<ControllerActions> = {
  filters: [
    {
      name: "before_action",
      methodFrom: "argument",
      skippedBy: "skip_before_action",
      actionKeywords: { include: "only", exclude: "except" },
    },
    { name: "rescue_from", methodFrom: "withKeyword", onThrow: true },
  ],
  responseStatusCalls: [
    { name: "render", statusKeyword: "status" },
    { name: "head", statusArgument: 0, statusKeyword: "status" },
  ],
  statusCodeNames: { unauthorized: 401, not_found: 404 },
};

/** The ancestry of the one class the source defines, read without touching the disk. */
async function ancestryOfSource(source: string): Promise<Ancestry> {
  const tree = await parseRuby(source);
  const blocks: ReachedBody[] = [];
  const knownClasses = new Set<string>();
  walkDefinitions(tree.rootNode as unknown as RbNode, (info) => {
    knownClasses.add(info.qualifiedName);
    blocks.push({ info, knownClasses, file: "/app/controllers/orders.rb" });
  });
  const self = blocks.filter(
    (block) => block.info.qualifiedName === "OrdersController",
  );
  return ancestryOf("OrdersController", self, {
    root: "/app/controllers",
    pathConvention: "railsUnderscore",
    ancestryRootClassNames: ["ActionController::Base"],
    constantFiles: createConstantFileCache(),
    parsedFile: async () => null,
    localDefinition: (name) => {
      const found = blocks.filter((block) => block.info.qualifiedName === name);
      return found.length === 0 ? null : found;
    },
  });
}

async function filtersOf(
  source: string,
  overrides: Partial<ControllerActions> = {},
) {
  return controllerFilters(
    controllerActionsPattern({ ...RAILS_LIKE, ...overrides }),
    await ancestryOfSource(source),
  );
}

describe("the filters a controller declares", () => {
  it("resolves the method a before_action names", async () => {
    const filters = await filtersOf(`
class OrdersController < ApplicationController
  before_action :require_login

  def show
  end

  private

  def require_login
    head :unauthorized
  end
end
`);

    expect(filters).toHaveLength(1);
    expect(filters[0]?.methodName).toBe("require_login");
    expect(filterCoversAction(filters[0] as never, "show")).toBe(true);
  });

  it("covers only the actions an only: keyword names", async () => {
    const filters = await filtersOf(`
class OrdersController < ApplicationController
  before_action :load_order, only: %i[show cancel]

  def load_order
  end
end
`);

    const filter = filters[0] as never;
    expect(filterCoversAction(filter, "show")).toBe(true);
    expect(filterCoversAction(filter, "cancel")).toBe(true);
    expect(filterCoversAction(filter, "index")).toBe(false);
  });

  it("covers only the actions a constant behind only: lists", async () => {
    const filters = await filtersOf(`
class OrdersController < ApplicationController
  GUARDED = %i[show cancel]

  before_action :load_order, only: GUARDED

  def load_order
  end
end
`);

    const filter = filters[0] as never;
    expect(filterCoversAction(filter, "show")).toBe(true);
    expect(filterCoversAction(filter, "index")).toBe(false);
  });

  it("reads a constant list every time the class body uses it", async () => {
    const filters = await filtersOf(`
class OrdersController < ApplicationController
  OPEN = %i[logo]

  before_action :require_login
  before_action :require_admin, except: OPEN
  skip_before_action :require_login, only: OPEN

  def require_login
  end

  def require_admin
  end
end
`);

    const named = (name: string) =>
      filters.find((filter) => filter.methodName === name) as never;
    expect(filterCoversAction(named("require_admin"), "show")).toBe(true);
    expect(filterCoversAction(named("require_admin"), "logo")).toBe(false);
    expect(filterCoversAction(named("require_login"), "show")).toBe(true);
    expect(filterCoversAction(named("require_login"), "logo")).toBe(false);
  });

  it("leaves out the actions an except: keyword names", async () => {
    const filters = await filtersOf(`
class OrdersController < ApplicationController
  before_action :require_login, except: [:index]

  def require_login
  end
end
`);

    expect(filterCoversAction(filters[0] as never, "index")).toBe(false);
    expect(filterCoversAction(filters[0] as never, "show")).toBe(true);
  });

  it("takes a filter off the actions a skip names, and leaves the rest", async () => {
    const filters = await filtersOf(`
class OrdersController < ApplicationController
  before_action :require_login
  skip_before_action :require_login, only: [:index]

  def require_login
  end
end
`);

    expect(filterCoversAction(filters[0] as never, "index")).toBe(false);
    expect(filterCoversAction(filters[0] as never, "show")).toBe(true);
  });

  it("takes a filter off altogether when the skip names no actions", async () => {
    const filters = await filtersOf(`
class OrdersController < ApplicationController
  before_action :require_login
  skip_before_action :require_login

  def require_login
  end
end
`);

    expect(filters).toEqual([]);
  });

  it("moves a filter declared again to the end, with its new options", async () => {
    const filters = await filtersOf(`
class OrdersController < ApplicationController
  before_action :require_login
  before_action :load_order
  before_action :require_login, except: [:show]

  def require_login
  end

  def load_order
  end
end
`);

    expect(filters.map((one) => one.methodName)).toEqual([
      "load_order",
      "require_login",
    ]);
    expect(filterCoversAction(filters[1] as never, "show")).toBe(false);
    expect(filterCoversAction(filters[1] as never, "index")).toBe(true);
  });

  it("puts a filter back when it is declared again after a skip", async () => {
    const filters = await filtersOf(`
class OrdersController < ApplicationController
  before_action :require_login
  skip_before_action :require_login
  before_action :require_login, only: [:update]

  def require_login
  end
end
`);

    expect(filters.map((one) => one.methodName)).toEqual(["require_login"]);
    expect(filterCoversAction(filters[0] as never, "update")).toBe(true);
    expect(filterCoversAction(filters[0] as never, "index")).toBe(false);
  });

  it("names both methods a before_action lists", async () => {
    const filters = await filtersOf(`
class OrdersController < ApplicationController
  before_action :require_login, :load_order

  def require_login
  end

  def load_order
  end
end
`);

    expect(filters.map((one) => one.methodName)).toEqual([
      "require_login",
      "load_order",
    ]);
  });

  it("reads the handler a rescue_from names under with:, and runs it last", async () => {
    const filters = await filtersOf(`
class OrdersController < ApplicationController
  rescue_from ActiveRecord::RecordNotFound, with: :not_found
  before_action :require_login

  def require_login
  end

  def not_found(error)
  end
end
`);

    expect(filters.map((one) => one.methodName)).toEqual([
      "require_login",
      "not_found",
    ]);
    expect(filters[1]?.filter.onThrow).toBe(true);
  });

  it("reads the method a rescue_from block hands the error to, and reads a longer block in place", async () => {
    const filters = await filtersOf(`
class OrdersController < ApplicationController
  rescue_from(AccessDenied) { |e| render_denied e }
  rescue_from LimitReached do
    render_limit
  end
  rescue_from(Timeout) { |e| log(e); render_denied e }

  def render_denied(error)
    head :forbidden
  end

  def render_limit
    head :too_many_requests
  end
end
`);

    expect(
      filters.map((one) => [one.methodName, one.nameKind, one.method.type]),
    ).toEqual([
      ["rescue_from#2", "label", "block"],
      ["render_limit", "binding", "method"],
      ["render_denied", "binding", "method"],
    ]);
    expect(filters.every((one) => one.filter.onThrow === true)).toBe(true);
  });

  it("reads a before_action block or lambda in place of a symbol, with its only: and except:", async () => {
    const filters = await filtersOf(`
class OrdersController < ApplicationController
  before_action(only: [:show, :refund]) { load_order }
  before_action -> { check_access(Order) }, except: [:index]
  before_action(only: :refund) do
    head :forbidden unless current_user.admin?
  end

  def load_order
    @order = Order.find(params[:id])
  end

  def check_access(model)
  end
end
`);

    expect(
      filters.map((one) => [
        one.methodName,
        one.nameKind,
        one.only === null ? null : [...one.only],
        [...one.except],
      ]),
    ).toEqual([
      ["load_order", "binding", ["show", "refund"], []],
      ["check_access", "binding", null, ["index"]],
      ["before_action#2", "label", ["refund"], []],
    ]);

    const unit = filterUnit(
      filters[2] as never,
      controllerActionsPattern({
        ...RAILS_LIKE,
        statusCodeNames: { ...RAILS_LIKE.statusCodeNames, forbidden: 403 },
      }),
      "app/controllers/orders.rb",
      { bodyContent: "statements" },
    );
    expect(unit.branches.map((branch) => branch.terminal.kind)).toEqual([
      "response",
      "delegate",
    ]);
  });

  it("keeps a block that calls a filter method apart from the symbol registration of that method", async () => {
    const filters = await filtersOf(`
class ApplicationController < ActionController::Base
  before_action :load_order, only: [:show, :update]
  before_action :audit
end

class OrdersController < ApplicationController
  before_action(only: [:refund]) { load_order }
  before_action(except: [:index]) { audit }
  skip_before_action :audit

  def load_order
    @order = Order.find(params[:id])
  end

  def audit
  end
end
`);

    expect(
      filters.map((one) => [
        one.methodName,
        one.only === null ? null : [...one.only],
        [...one.except],
      ]),
    ).toEqual([
      ["load_order", ["show", "update"], []],
      ["load_order", ["refund"], []],
      ["audit", null, ["index"]],
    ]);
  });

  it("reads a rescue_from block that responds in place, with a label that keeps through a class rename", async () => {
    const source = (closed: string) => `
class OrdersController < ApplicationController
  rescue_from ActiveRecord::RecordNotFound do
    render template: "errors/missing", status: :not_found
  end

  rescue_from ${closed} do
    respond_to do |format|
      format.any { redirect_back fallback_location: root_path }
      format.json { head :gone }
    end
  end
end
`;
    const before = await filtersOf(source("Billing::AccountClosed"));
    const after = await filtersOf(source("Billing::Errors::AccountClosed"));

    expect(
      before.map((one) => [
        one.methodName,
        one.rescues.refs.map((ref) => ref.text),
      ]),
    ).toEqual([
      ["rescue_from#1", ["Billing::AccountClosed"]],
      ["rescue_from#0", ["ActiveRecord::RecordNotFound"]],
    ]);
    expect(after.map((one) => one.methodName)).toEqual(
      before.map((one) => one.methodName),
    );

    const pattern = controllerActionsPattern({
      ...RAILS_LIKE,
      responseStatusCalls: [
        ...(RAILS_LIKE.responseStatusCalls ?? []),
        {
          name: "redirect_back",
          statusKeyword: "status",
          defaultStatusCode: 302,
        },
      ],
      statusCodeNames: { ...RAILS_LIKE.statusCodeNames, gone: 410 },
      formatSwitch: { name: "respond_to", matchesEvery: ["any", "all"] },
    });
    const [closed, missing] = before.map((one) =>
      filterUnit(one, pattern, "app/controllers/orders.rb", {
        bodyContent: "statements",
      }),
    );
    expect(closed?.identity).toMatchObject({
      name: "rescue_from#1",
      nameKind: "label",
      exportName: null,
      exportPath: ["OrdersController", "rescue_from#1"],
    });
    const statuses = (unit: typeof closed) =>
      unit?.branches.map((branch) => {
        const status = branch.statusCodeReading;
        return status?.reading.kind === "written"
          ? status.reading.value
          : status?.libraryDefault;
      });
    expect(statuses(closed)).toEqual([302, 410]);
    expect(statuses(missing)).toEqual([404]);
  });

  it("lists every registration in the order Rails tries them, last declared first, with a handler registered twice in both places", async () => {
    const filters = await filtersOf(`
class OrdersController < ApplicationController
  rescue_from AccessDenied, with: :render_denied
  rescue_from "Billing::LimitReached", with: :render_limit
  rescue_from Locked, with: :render_denied
  rescue_from error_class, with: :render_other

  def render_denied(error)
    head :forbidden
  end

  def render_limit
    head :too_many_requests
  end

  def render_other
    head :conflict
  end
end
`);

    expect(
      filters.map((one) => [
        one.methodName,
        one.rescues.refs.map((ref) => ref.candidates.at(-1)),
        one.rescues.someUnread,
      ]),
    ).toEqual([
      ["render_other", [], true],
      ["render_denied", ["Locked"], false],
      ["render_limit", ["Billing::LimitReached"], false],
      ["render_denied", ["AccessDenied"], false],
    ]);
  });

  it("takes a single symbol where only: usually gives a list", async () => {
    const filters = await filtersOf(`
class OrdersController < ApplicationController
  before_action :load_order, only: :show

  def load_order
  end
end
`);

    expect(filterCoversAction(filters[0] as never, "show")).toBe(true);
    expect(filterCoversAction(filters[0] as never, "index")).toBe(false);
  });

  it("covers every action when only: is a value this reader cannot settle", async () => {
    const filters = await filtersOf(`
class OrdersController < ApplicationController
  before_action :load_order, only: MEMBER_ACTIONS

  def load_order
  end
end
`);

    expect(filterCoversAction(filters[0] as never, "show")).toBe(true);
    expect(filterCoversAction(filters[0] as never, "index")).toBe(true);
  });

  it("says nothing about a filter whose method this run cannot see", async () => {
    const filters = await filtersOf(`
class OrdersController < ApplicationController
  before_action :from_a_gem

  def show
  end
end
`);

    expect(filters).toEqual([]);
  });

  it("keeps a filter whose method this run cannot see in the chain, in the order Rails runs it", async () => {
    const chain = controllerFilterChain(
      controllerActionsPattern(RAILS_LIKE),
      await ancestryOfSource(`
class OrdersController < ApplicationController
  before_action :authenticate_user!
  before_action :load_order, only: [:show]

  def show
  end

  def load_order
  end
end
`),
    );

    expect(
      chain.map((link) =>
        "read" in link
          ? `read ${link.read.methodName}`
          : `unread ${link.unread.methodName}`,
      ),
    ).toEqual(["unread authenticate_user!", "read load_order"]);
    const unread = chain[0] as Extract<FilterLink, { unread: unknown }>;
    expect(filterCoversAction(filterOf(chain[0] as FilterLink), "index")).toBe(
      true,
    );
    expect(
      unreadFilterReference(unread.unread, "app/controllers/orders.rb"),
    ).toEqual({
      file: "app/controllers/orders.rb",
      name: "authenticate_user!",
    });
  });

  it("keeps a filter a base class defines when the controller includes a module this run did not read", async () => {
    const filters = await filtersOf(`
class ApplicationController < ActionController::Base
  before_action :require_login

  def require_login
    head :unauthorized
  end
end

class OrdersController < ApplicationController
  include Sortable::FromGem

  def show
  end
end
`);

    expect(filters.map((filter) => filter.enclosingQualifiedName)).toEqual([
      "ApplicationController",
    ]);
  });
});

describe("the unit a filter method gets", () => {
  it("responds on the path that renders and hands on down the other", async () => {
    const filters = await filtersOf(`
class OrdersController < ApplicationController
  before_action :require_login

  def require_login
    head :unauthorized if session[:user_id].nil?
  end
end
`);

    const unit = filterUnit(
      filters[0] as never,
      controllerActionsPattern(RAILS_LIKE),
      "app/controllers/orders.rb",
      { bodyContent: "statements" },
    );

    expect(unit.identity.kind).toBe("middleware");
    expect(unit.boundaryBinding).toBeNull();
    expect(unit.branches.map((branch) => branch.terminal.kind)).toEqual([
      "response",
      "delegate",
    ]);
  });

  it("rejects with the pack's status or hands on, for a check the library makes itself", async () => {
    const filters = await filtersOf(
      `
class OrdersController < ApplicationController
  password_protect "admin", "let-me-in", only: %i[show]
  password_protect "admin", "let-me-in", only: %i[edit]
end
`,
      {
        filters: [
          {
            name: "password_protect",
            methodFrom: "library",
            rejectsWith: 401,
            actionKeywords: { include: "only", exclude: "except" },
          },
        ],
      },
    );

    expect(
      filters.map((filter) => [
        filter.methodName,
        filterCoversAction(filter, "show"),
        filterCoversAction(filter, "edit"),
      ]),
    ).toEqual([
      ["password_protect#0", true, false],
      ["password_protect#1", false, true],
    ]);
    const unit = filterUnit(
      filters[0] as never,
      controllerActionsPattern(RAILS_LIKE),
      "app/controllers/orders.rb",
      { bodyContent: "statements" },
    );
    expect(
      unit.branches.map(({ terminal, statusCodeReading, conditions }) => ({
        kind: terminal.kind,
        reading: statusCodeReading?.reading,
        conditions: conditions.map(
          (one) => `${one.polarity} ${one.sourceText}`,
        ),
      })),
    ).toMatchObject([
      {
        kind: "response",
        reading: { kind: "written", value: 401 },
        conditions: ["negative password_protect"],
      },
      { kind: "delegate", conditions: ["positive password_protect"] },
    ]);
  });

  it("hands on at a bare return, which writes no response", async () => {
    const filters = await filtersOf(`
class OrdersController < ApplicationController
  before_action :require_login

  def require_login
    return if session[:user_id].present?
    head :unauthorized
  end
end
`);

    const unit = filterUnit(
      filters[0] as never,
      controllerActionsPattern(RAILS_LIKE),
      "app/controllers/orders.rb",
      { bodyContent: "statements" },
    );

    expect(
      unit.branches.map((branch) => [
        branch.terminal.kind,
        branch.conditions.map((condition) => condition.polarity),
      ]),
    ).toEqual([
      ["response", ["negative"]],
      ["delegate", ["positive"]],
    ]);
  });

  it("hands on down every path when the method responds nowhere", async () => {
    const filters = await filtersOf(`
class OrdersController < ApplicationController
  before_action :load_order

  def load_order
    @order = Order.find(params[:id])
  end
end
`);

    const unit = filterUnit(
      filters[0] as never,
      controllerActionsPattern(RAILS_LIKE),
      "app/controllers/orders.rb",
      { bodyContent: "statements" },
    );

    expect(unit.branches.map((branch) => branch.terminal.kind)).toEqual([
      "delegate",
    ]);
  });

  it("hands on when the pack declares no call that responds at all", async () => {
    const filters = await filtersOf(`
class OrdersController < ApplicationController
  before_action :load_order

  def load_order
    @order = Order.find(params[:id])
  end
end
`);

    const unit = filterUnit(
      filters[0] as never,
      controllerActionsPattern({ filters: RAILS_LIKE.filters ?? [] }),
      "app/controllers/orders.rb",
      { bodyContent: "statements" },
    );

    expect(unit.branches).toHaveLength(1);
    expect(unit.branches[0]?.terminal.kind).toBe("delegate");
    expect(unit.branches[0]?.isDefault).toBe(true);
  });

  it("points the reference at the file the method is written in, and marks a throw filter", async () => {
    const filters = await filtersOf(`
class OrdersController < ApplicationController
  rescue_from ActiveRecord::RecordNotFound, with: :not_found

  def not_found(error)
  end
end
`);

    expect(
      filterReference(filters[0] as never, "app/controllers/orders.rb"),
    ).toEqual({
      file: "app/controllers/orders.rb",
      name: "not_found",
      onThrow: true,
    });
  });

  it("lists the classes a handler catches, and says when an unread class may inherit from one", async () => {
    const filters = await filtersOf(`
class OrdersController < ApplicationController
  rescue_from Locked, StandardError, with: :refuse

  def refuse(error)
  end
end
`);

    expect(
      filterReference(filters[0] as never, "app/controllers/orders.rb", {
        classes: [
          {
            name: "Locked",
            ancestors: ["StandardError", "Exception"],
            incomplete: false,
            subclassesFrom: null,
            unreadFrom: [],
          },
          {
            name: "StandardError",
            ancestors: ["Exception"],
            incomplete: false,
            subclassesFrom: { from: "anyLibrary" },
            unreadFrom: [],
          },
        ],
        someUnread: false,
      }),
    ).toEqual({
      file: "app/controllers/orders.rb",
      name: "refuse",
      onThrow: true,
      catches: ["Locked", "StandardError"],
      mayCatchUnreadClasses: true,
      catchesAncestry: {
        Locked: { ancestors: ["StandardError", "Exception"] },
        StandardError: {
          ancestors: ["Exception"],
          subclassesFrom: { from: "anyLibrary" },
        },
      },
    });
  });

  it("says a handler may catch any throw when one of its classes is not a constant", async () => {
    const filters = await filtersOf(`
class OrdersController < ApplicationController
  rescue_from(*NETWORK_ERRORS, with: :unavailable)

  def unavailable
  end
end
`);

    expect(
      filterReference(filters[0] as never, "app/controllers/orders.rb", {
        classes: [],
        someUnread: filters[0]?.rescues.someUnread ?? false,
      }),
    ).toEqual({
      file: "app/controllers/orders.rb",
      name: "unavailable",
      onThrow: true,
      catches: [],
      mayCatchAny: true,
    });
  });

  it("keeps the classes it can read beside a splat it can't", async () => {
    const filters = await filtersOf(`
class OrdersController < ApplicationController
  rescue_from(*NETWORK_ERRORS, Timeout::Error, with: :unavailable)

  def unavailable
  end
end
`);

    expect(
      filters.map((one) => [
        one.rescues.refs.map((ref) => ref.candidates.at(-1)),
        one.rescues.someUnread,
      ]),
    ).toEqual([[["Timeout::Error"], true]]);
  });

  it("throws on the path through a filter that raises", async () => {
    const filters = await filtersOf(`
class OrdersController < ApplicationController
  before_action :forbid_tokens

  def forbid_tokens
    return unless params[:token]

    raise AccessDenied, "tokens may not do this"
  end
end
`);

    const unit = filterUnit(
      filters[0] as never,
      controllerActionsPattern(RAILS_LIKE),
      "app/controllers/orders.rb",
      { bodyContent: "statements" },
      { raises: { raised: new NodeMap(), handlers: [] } },
    );

    expect(unit.branches.map((branch) => branch.terminal.kind)).toEqual([
      "delegate",
      "throw",
    ]);
  });
});
