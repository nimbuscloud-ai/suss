import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { extractRubyProject, findRubyFiles } from "@suss/adapter-ruby";
import { withActiveRecord } from "@suss/framework-activerecord";

import { railsFramework } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "..",
);
const fixtureRoot = path.join(repoRoot, "fixtures", "ruby-rails");
const appRoot = path.join(fixtureRoot, "app");

async function extractFixture(root = appRoot) {
  const files = findRubyFiles(appRoot);
  const pack = withActiveRecord(
    railsFramework({
      root,
      routesFile: path.join(fixtureRoot, "config/routes.rb"),
    }),
    { storageSystem: "postgresql" },
  );
  return extractRubyProject({
    files,
    packs: [pack],
    workspaceRoot: fixtureRoot,
  });
}

/** The one discovered action with `name`, written in a file whose path contains `fileIncludes`. Several controllers in this fixture share action names, so a lookup by name alone would pick whichever file the walk visited first. */
function action(
  summaries: BehavioralSummary[],
  fileIncludes: string,
  name: string,
): BehavioralSummary {
  const found = summaries.find(
    (s) =>
      s.kind === "handler" &&
      s.identity.name === name &&
      s.location.file.includes(fileIncludes),
  );
  expect(found, `${fileIncludes}#${name}`).toBeDefined();
  return found as BehavioralSummary;
}

/** The one reached method with `name`, whatever class it was written on. */
function method(
  summaries: BehavioralSummary[],
  name: string,
): BehavioralSummary {
  const found = summaries.find(
    (s) => s.kind === "library" && s.identity.name === name,
  );
  expect(found, name).toBeDefined();
  return found as BehavioralSummary;
}

/** Every storage access a reached method made, as the table, the kind and the operation. */
function accesses(summary: BehavioralSummary) {
  return summary.transitions
    .flatMap((transition) => transition.effects)
    .filter(
      (effect) =>
        effect.type === "interaction" &&
        effect.interaction.class === "storage-access",
    )
    .map((effect) => {
      const semantics = (
        effect as Extract<typeof effect, { type: "interaction" }>
      ).binding.semantics as { storageSystem?: string; container?: string };
      const interaction = (
        effect as Extract<typeof effect, { type: "interaction" }>
      ).interaction as { kind: string; operation: string };
      return {
        storageSystem: semantics.storageSystem,
        container: semantics.container,
        kind: interaction.kind,
        operation: interaction.operation,
      };
    });
}

/** Every method a summary's body calls, in the order it reports them. */
function reaches(summary: BehavioralSummary): string[] {
  return summary.transitions
    .flatMap((transition) => transition.effects)
    .filter((effect) => effect.type === "invocation")
    .map((effect) => effect.callee);
}

/** The transitions the action's own body produced, without the ones its filters contributed. */
function own(summary: BehavioralSummary): BehavioralSummary["transitions"] {
  return summary.transitions.filter(
    (transition) =>
      (transition.metadata?.wrappers as { from?: unknown } | undefined)
        ?.from === undefined,
  );
}

/** Each outcome as its status, or its kind when it has none, beside the wrapper that added it. */
function outcomes(summary: BehavioralSummary): Array<[unknown, unknown]> {
  return summary.transitions.map((transition) => {
    const { output } = transition;
    const status =
      output.type === "response" && output.statusCode?.type === "literal"
        ? output.statusCode.value
        : output.type;
    const from = (
      transition.metadata?.wrappers as { from?: { name: string } } | undefined
    )?.from?.name;
    return [status, from ?? null];
  });
}

describe("extraction over fixtures/ruby-rails", () => {
  it("discovers every action a controller defines, routed or not", async () => {
    const { summaries } = await extractFixture();
    const actionNames = summaries
      .filter((s) => s.kind === "handler")
      .map((s) => s.identity.name)
      .sort();
    // OrdersController, ItemsController, Admin::ReportsController and
    // Admin::AuditsController each define their own index. Each of the
    // three updates is routed under PATCH and PUT, so it appears twice.
    expect(actionNames).toEqual(
      [
        "index",
        "index",
        "index",
        "index",
        "show",
        "show",
        "show",
        "show",
        "show",
        "update",
        "update",
        "update",
        "update",
        "update",
        "update",
        "archive",
        "cancel",
        "create",
        "create",
        "destroy",
        "destroy",
        "summary",
        "preview",
      ].sort(),
    );
  });

  it("reads the same controllers when root is the application's own directory, with app and config in it", async () => {
    const fromApp = await extractFixture(appRoot);
    const fromProject = await extractFixture(fixtureRoot);
    expect(fromProject.summaries).toEqual(fromApp.summaries);
  });

  it("binds a conventional resources action at its method and path", async () => {
    const { summaries } = await extractFixture();
    const index = action(summaries, "orders_controller", "index");
    expect(index.identity.boundaryBinding).toMatchObject({
      semantics: { name: "rest", method: "GET", path: "/orders" },
    });
  });

  it("says Rails also serves a route with a format after its path", async () => {
    const { summaries } = await extractFixture();
    const index = action(summaries, "orders_controller", "index");
    expect(index.identity.boundaryBinding?.semantics).toMatchObject({
      path: "/orders",
      optionalFormat: true,
    });
  });

  it("binds show, the other conventional action the controller defines", async () => {
    const { summaries } = await extractFixture();
    const show = action(summaries, "orders_controller", "show");
    expect(show.identity.boundaryBinding).toMatchObject({
      semantics: { name: "rest", method: "GET", path: "/orders/:id" },
    });
  });

  it("binds a member route to the action it names", async () => {
    const { summaries } = await extractFixture();
    const cancel = action(summaries, "orders_controller", "cancel");
    expect(cancel.identity.boundaryBinding).toMatchObject({
      semantics: { name: "rest", method: "POST", path: "/orders/:id/cancel" },
    });
  });

  it("binds a bare get ... to: route at its own literal path", async () => {
    const { summaries } = await extractFixture();
    const summary = action(summaries, "orders_controller", "summary");
    expect(summary.identity.boundaryBinding).toMatchObject({
      semantics: {
        name: "rest",
        method: "GET",
        path: "/orders/:id/summary",
      },
    });
  });

  it("gives an action that writes no status of its own Rails' own default", async () => {
    const { summaries } = await extractFixture();
    const index = action(summaries, "orders_controller", "index");
    expect(own(index)[0]?.output).toMatchObject({
      type: "response",
      statusCode: { type: "literal", value: 200 },
    });
  });

  it("reads the status a render call gives, written as a Rack symbol", async () => {
    const { summaries } = await extractFixture();
    const create = action(summaries, "items_controller", "create");
    expect(own(create)[0]?.output).toMatchObject({
      type: "response",
      statusCode: { type: "literal", value: 201 },
    });
  });

  it("reports one transition per branch an action responds on", async () => {
    const { summaries } = await extractFixture();
    const update = action(summaries, "items_controller", "update");
    expect(own(update).map((transition) => transition.output)).toMatchObject([
      { type: "response", statusCode: { type: "literal", value: 422 } },
      { type: "response", statusCode: { type: "literal", value: 200 } },
    ]);
  });

  it("reads the JSON body render writes as a hash, and leaves one it cannot read unknown", async () => {
    const { summaries } = await extractFixture();
    const update = action(summaries, "items_controller", "update");
    expect(own(update).map((transition) => transition.output)).toMatchObject([
      {
        body: {
          type: "record",
          properties: {
            error: { type: "literal", value: "name is required" },
          },
        },
      },
      { body: { type: "record", properties: {} } },
    ]);
    const create = action(summaries, "items_controller", "create");
    expect(own(create)[0]?.output).toMatchObject({ body: null });
  });

  it("gates each of those transitions on the test the action branched on", async () => {
    const { summaries } = await extractFixture();
    const update = action(summaries, "items_controller", "update");
    // Every action here runs behind the base controller's login filter,
    // so its own test comes after that filter's.
    expect(own(update)[0]?.conditions).toContainEqual({
      type: "opaque",
      sourceText: "params[:name].blank?",
      reason: "complexExpression",
    });
    expect(own(update)[1]?.conditions).toContainEqual({
      type: "negation",
      operand: {
        type: "opaque",
        sourceText: "params[:name].blank?",
        reason: "complexExpression",
      },
    });
  });

  it("puts a call written in one arm on that arm's transition alone", async () => {
    const { summaries } = await extractFixture();
    const update = action(summaries, "items_controller", "update");
    expect(own(update)[0]?.effects).toEqual([]);
    expect(
      own(update)[1]?.effects.map((effect) =>
        effect.type === "invocation" ? effect.callee : effect.type,
      ),
    ).toEqual(["OrderService.new.list_items"]);
  });

  it("gives an action that only redirects the 302 a redirect sends", async () => {
    const { summaries } = await extractFixture();
    const archive = action(summaries, "items_controller", "archive");
    expect(archive.identity.boundaryBinding).toMatchObject({
      semantics: {
        name: "rest",
        method: "POST",
        path: "/orders/:order_id/items/:id/archive",
      },
    });
    expect(own(archive)).toHaveLength(1);
    expect(own(archive)[0]?.output).toMatchObject({
      type: "response",
      statusCode: { type: "literal", value: 302 },
    });
  });

  it("reads each respond_to format block as a branch of the action", async () => {
    const { summaries } = await extractFixture();
    const show = action(summaries, "receipts_controller", "show");
    expect(own(show).map((transition) => transition.output)).toMatchObject([
      { type: "response", statusCode: { type: "literal", value: 302 } },
      { type: "response", statusCode: { type: "literal", value: 200 } },
    ]);
    expect(own(show).map((transition) => transition.conditions)).toEqual([
      [expect.objectContaining({ sourceText: "format.html" })],
      [
        expect.objectContaining({
          type: "negation",
          operand: expect.objectContaining({ sourceText: "format.html" }),
        }),
        expect.objectContaining({ sourceText: "format.json" }),
      ],
    ]);
  });

  it("reads the status a responding helper gets from the call that passes it", async () => {
    const { summaries } = await extractFixture();
    const destroy = action(summaries, "receipts_controller", "destroy");
    expect(own(destroy).map((transition) => transition.output)).toEqual([
      expect.objectContaining({
        type: "response",
        statusCode: { type: "literal", value: 410 },
      }),
    ]);
  });

  it("reads the status a head call gives", async () => {
    const { summaries } = await extractFixture();
    const destroy = action(summaries, "items_controller", "destroy");
    expect(own(destroy)[0]?.output).toMatchObject({
      type: "response",
      statusCode: { type: "literal", value: 204 },
    });
  });

  it("leaves an action the routes file never reaches unbound, calls still followed", async () => {
    const { summaries } = await extractFixture();
    const preview = action(summaries, "orders_controller", "preview");
    expect(preview.identity.boundaryBinding).toBeNull();
    expect(own(preview)[0]?.effects.length).toBeGreaterThan(0);
  });

  it("records config/routes.rb's mount declaration as one gap, not repeated per action", async () => {
    const { summaries } = await extractFixture();
    const gapMessages = summaries.flatMap((s) =>
      s.gaps
        .map((g) => g.description)
        .filter((description) => description.includes("mount")),
    );
    expect(gapMessages).toHaveLength(1);
    expect(gapMessages[0]).toContain("routes.rb");
  });

  it("reaches ActiveRecord storage two calls below a bound action", async () => {
    const { summaries } = await extractFixture();
    const index = action(summaries, "orders_controller", "index");
    expect(
      own(index)[0]?.effects.some(
        (effect) =>
          effect.type === "invocation" && effect.callee.includes("list_orders"),
      ),
    ).toBe(true);

    const service = summaries.find(
      (s) => s.kind === "library" && s.identity.name === "list_orders",
    );
    expect(service).toBeDefined();
    expect(
      service?.transitions[0]?.effects.some(
        (effect) =>
          effect.type === "interaction" &&
          effect.binding.semantics.name === "storage" &&
          effect.binding.semantics.storageSystem === "postgresql" &&
          effect.binding.semantics.container === "Order",
      ),
    ).toBe(true);
  });

  it("reaches a private helper an action calls by its bare name", async () => {
    const { summaries } = await extractFixture();
    const show = action(summaries, "items_controller", "show");
    expect(
      own(show)[0]?.effects.some(
        (effect) =>
          effect.type === "invocation" &&
          effect.callee.includes("visible_items"),
      ),
    ).toBe(true);

    const helper = summaries.find(
      (s) => s.kind === "library" && s.identity.name === "visible_items",
    );
    expect(helper).toBeDefined();
    expect(
      helper?.transitions[0]?.effects.some(
        (effect) =>
          effect.type === "invocation" && effect.callee.includes("list_items"),
      ),
    ).toBe(true);
  });

  it("leaves the methods Rails defines off an action's effects", async () => {
    const { summaries } = await extractFixture();
    const index = action(summaries, "items_controller", "index");
    const callees = (own(index)[0]?.effects ?? [])
      .filter((effect) => effect.type === "invocation")
      .map((effect) => effect.callee);
    expect(callees).toEqual(["OrderService.new.list_items"]);
  });

  it("leaves render and head off an action's effects while still reading their status", async () => {
    const { summaries } = await extractFixture();
    const create = action(summaries, "items_controller", "create");
    const callees = (own(create)[0]?.effects ?? [])
      .filter((effect) => effect.type === "invocation")
      .map((effect) => effect.callee);
    expect(callees).toEqual(["OrderService.new.list_items"]);
    expect(own(create)[0]?.output).toMatchObject({
      statusCode: { type: "literal", value: 201 },
    });
  });

  it("binds a resource nested one level inside another, with the parent's own id param", async () => {
    const { summaries } = await extractFixture();
    const itemsIndex = action(summaries, "items_controller", "index");
    expect(itemsIndex.identity.boundaryBinding).toMatchObject({
      semantics: {
        name: "rest",
        method: "GET",
        path: "/orders/:order_id/items",
      },
    });
  });

  it("binds a singular resource's actions with no :id, on the plural controller", async () => {
    const { summaries } = await extractFixture();
    expect(
      action(summaries, "profiles_controller", "show").identity.boundaryBinding,
    ).toMatchObject({
      semantics: { name: "rest", method: "GET", path: "/profile" },
    });
    expect(
      action(summaries, "profiles_controller", "update").identity
        .boundaryBinding,
    ).toMatchObject({
      semantics: { name: "rest", method: "PATCH", path: "/profile" },
    });
  });

  it("binds the namespaced action under its module and path prefix", async () => {
    const { summaries } = await extractFixture();
    const reportsIndex = action(summaries, "admin/reports_controller", "index");
    expect(reportsIndex.identity.boundaryBinding).toMatchObject({
      semantics: { name: "rest", method: "GET", path: "/admin/reports" },
    });
  });

  it("lists each filter's response once, whatever its pass-through branches", async () => {
    const { summaries } = await extractFixture();
    const reportsIndex = action(summaries, "admin/reports_controller", "index");
    // set_scope and set_window each hand the request on two ways, so
    // pairing them off against the action would give four copies of it.
    expect(own(reportsIndex)).toHaveLength(1);
    expect(
      reportsIndex.transitions.map(
        (transition) =>
          (
            transition.metadata?.wrappers as
              | { from?: { name: string } }
              | undefined
          )?.from?.name,
      ),
    ).toEqual(["require_login", undefined]);
  });

  it("does not discover a private controller method as an action", async () => {
    const { summaries } = await extractFixture();
    expect(
      summaries.some(
        (s) => s.kind === "handler" && s.identity.name === "authorize_order!",
      ),
    ).toBe(false);
  });

  it("still gives a private controller method a summary once the action that calls it is reached", async () => {
    const { summaries } = await extractFixture();
    const cancel = action(summaries, "orders_controller", "cancel");
    expect(
      own(cancel)[0]?.effects.some(
        (effect) =>
          effect.type === "invocation" &&
          effect.callee.includes("authorize_order!"),
      ),
    ).toBe(true);

    const helper = summaries.find(
      (s) => s.kind === "library" && s.identity.name === "authorize_order!",
    );
    expect(helper).toBeDefined();
    expect(
      helper?.transitions[0]?.effects.some(
        (effect) =>
          effect.type === "invocation" && effect.callee.includes("find_order"),
      ),
    ).toBe(true);
  });

  it("gives a before_action a unit that responds on one path and hands on down the other", async () => {
    const { summaries } = await extractFixture();
    const filter = summaries.find(
      (s) => s.kind === "middleware" && s.identity.name === "require_login",
    );
    expect(filter?.transitions.map((t) => t.output.type)).toEqual([
      "response",
      "delegate",
    ]);
    expect(filter?.transitions[0]?.output).toMatchObject({
      statusCode: { type: "literal", value: 401 },
    });
  });

  it("reports the status a base controller's filter sends on every action it covers", async () => {
    const { summaries } = await extractFixture();
    const show = action(summaries, "profiles_controller", "show");
    const unauthorized = show.transitions.find(
      (t) =>
        t.output.type === "response" &&
        t.output.statusCode?.type === "literal" &&
        t.output.statusCode.value === 401,
    );
    expect(unauthorized).toBeDefined();
    expect(
      (unauthorized?.metadata?.wrappers as { from?: { name: string } })?.from
        ?.name,
    ).toBe("require_login");
  });

  it("leaves the filter off the action a skip_before_action names", async () => {
    const { summaries } = await extractFixture();
    const index = action(summaries, "orders_controller", "index");
    const applied = (
      index.metadata?.wrappers as { applied?: { name: string }[] }
    )?.applied;
    expect(applied?.map((one) => one.name)).not.toContain("require_login");
    expect(
      index.transitions.some(
        (t) =>
          t.output.type === "response" &&
          t.output.statusCode?.type === "literal" &&
          t.output.statusCode.value === 401,
      ),
    ).toBe(false);
  });

  it("runs a filter narrowed by only: on those actions alone", async () => {
    const { summaries } = await extractFixture();
    const covered = (name: string): string[] =>
      (
        (
          action(summaries, "orders_controller", name).metadata?.wrappers as {
            applied?: { name: string }[];
          }
        )?.applied ?? []
      ).map((one) => one.name);

    expect(covered("show")).toContain("load_order");
    expect(covered("summary")).not.toContain("load_order");
  });

  it("reads a statement run on the connection the base class hands out", async () => {
    const { summaries } = await extractFixture();
    expect(accesses(method(summaries, "close_lapsed"))).toEqual([
      {
        storageSystem: "postgresql",
        container: "dim_account",
        kind: "write",
        operation: "execute",
      },
    ]);
  });

  it("reads a statement run through a second call on that connection", async () => {
    const { summaries } = await extractFixture();
    expect(accesses(method(summaries, "tag_account"))).toEqual([
      {
        storageSystem: "postgresql",
        container: "dim_account",
        kind: "write",
        operation: "exec_query",
      },
    ]);
  });

  it("reads a statement run on the connection a model hands out", async () => {
    const { summaries } = await extractFixture();
    expect(accesses(method(summaries, "untiered_ids"))).toEqual([
      {
        storageSystem: "postgresql",
        container: "dim_account",
        kind: "read",
        operation: "select_values",
      },
    ]);
  });

  it("reads a statement run on the bare connection of a model's own class method", async () => {
    const { summaries } = await extractFixture();
    expect(accesses(method(summaries, "stale_ids"))).toEqual([
      {
        storageSystem: "postgresql",
        container: "dim_account",
        kind: "read",
        operation: "select_values",
      },
    ]);
  });

  it("reads the statement at the head of the array find_by_sql was given", async () => {
    const { summaries } = await extractFixture();
    expect(accesses(method(summaries, "created_since"))).toEqual([
      {
        storageSystem: "postgresql",
        container: "dim_account",
        kind: "read",
        operation: "find_by_sql",
      },
    ]);
  });

  it("reads the table count_by_sql was given, not the model's own", async () => {
    const { summaries } = await extractFixture();
    expect(accesses(method(summaries, "total"))).toEqual([
      {
        storageSystem: "postgresql",
        container: "dim_account",
        kind: "read",
        operation: "count_by_sql",
      },
    ]);
  });

  it("runs a model's save callbacks from the body that wrote through the model", async () => {
    const { summaries } = await extractFixture();
    expect(reaches(method(summaries, "place_order"))).toEqual([
      "Order.create",
      "normalize_reference",
      "sync_search_index",
    ]);
  });

  it("leaves a callback narrowed to another event off a write that does not cause it", async () => {
    const { summaries } = await extractFixture();
    expect(reaches(method(summaries, "cancel_order"))).toEqual([
      "Order.find(id).update",
      "normalize_reference",
    ]);
  });

  it("runs the destroy callbacks from the body that destroyed the record", async () => {
    const { summaries } = await extractFixture();
    expect(reaches(method(summaries, "remove_order"))).toContain(
      "drop_search_index",
    );
  });

  it("puts what a callback reaches on its own summary, linked from the write", async () => {
    const { summaries } = await extractFixture();
    const callback = method(summaries, "sync_search_index");
    expect(accesses(callback)).toEqual([
      {
        storageSystem: "postgresql",
        container: "dim_account",
        kind: "read",
        operation: "count_by_sql",
      },
    ]);
    expect(
      method(summaries, "place_order")
        .transitions.flatMap((transition) => transition.effects)
        .some(
          (effect) =>
            effect.type === "invocation" &&
            effect.callee === "sync_search_index" &&
            effect.summary !== undefined,
        ),
    ).toBe(true);
  });

  it("records a rescue_from handler as a filter that runs after a raise", async () => {
    const { summaries } = await extractFixture();
    const applied = (
      action(summaries, "orders_controller", "show").metadata?.wrappers as {
        applied?: { name: string; onThrow?: boolean }[];
      }
    )?.applied;
    expect(applied).toContainEqual({
      file: expect.stringContaining("application_controller.rb"),
      name: "not_found",
      onThrow: true,
      catches: ["ActiveRecord::RecordNotFound"],
      mayCatchUnreadClasses: true,
    });
  });

  it("composes the handler registered for the class a filter raises, and no other", async () => {
    const { summaries } = await extractFixture();
    const show = action(summaries, "api/settings_controller", "show");
    expect(outcomes(show)).toEqual([
      ["throw", "forbid_token_users"],
      [200, null],
      [403, "respond_with_denied"],
    ]);
  });

  it("composes the handler for a project exception an action raises, found in its namespace's file", async () => {
    const { summaries } = await extractFixture();
    const update = action(summaries, "api/settings_controller", "update");
    expect(outcomes(update)).toEqual([
      ["throw", "forbid_token_users"],
      [200, null],
      ["throw", null],
      [402, "respond_with_limit"],
      [403, "respond_with_denied"],
    ]);
    const raised = own(update).find((t) => t.output.type === "throw");
    expect(raised?.output).toMatchObject({
      exceptionType: "Billing::LimitReached",
      exceptionAncestors: ["StandardError", "Exception"],
    });
  });

  it("applies a before_action declared in a concern under app/controllers/concerns", async () => {
    const { summaries } = await extractFixture();
    const index = action(summaries, "audits_controller", "index");
    const applied = (
      index.metadata?.wrappers as { applied?: { name: string }[] }
    )?.applied;
    expect(applied?.map((one) => one.name)).toEqual([
      "require_login",
      "require_audit_token",
      "not_found",
    ]);
    expect(
      index.transitions.some(
        (t) =>
          t.output.type === "response" &&
          t.output.statusCode?.type === "literal" &&
          t.output.statusCode.value === 403,
      ),
    ).toBe(true);
  });

  it("reaches a concern's method a namespaced controller includes by its bare name", async () => {
    const { summaries } = await extractFixture();
    const index = action(summaries, "audits_controller", "index");
    expect(reaches(index)).toContain("record_audit");
    const recorded = method(summaries, "record_audit");
    expect(recorded.location.file).toContain("concerns/audited.rb");
    expect(reaches(recorded)).toContain(
      "Account.find(params[:account_id]).lapse!",
    );
  });

  it("reaches a model concern's method on an instance of the model", async () => {
    const { summaries } = await extractFixture();
    const lapse = method(summaries, "lapse!");
    expect(lapse.location.file).toContain("models/concerns/lapsable.rb");
    expect(accesses(lapse)).toEqual([
      {
        storageSystem: "postgresql",
        container: "dim_account",
        kind: "write",
        operation: "execute",
      },
    ]);
  });

  it("takes the module in the enclosing namespace over a top-level one of the same name", async () => {
    const { summaries } = await extractFixture();
    const pages = summaries.filter(
      (s) => s.kind === "library" && s.identity.name === "page_size",
    );
    expect(pages.map((s) => s.location.file)).toEqual([
      expect.stringContaining("admin/pagination.rb"),
    ]);
  });
});
