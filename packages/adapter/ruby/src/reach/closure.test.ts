import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { summaryIdentifier } from "@suss/behavioral-ir";
import {
  association,
  callback,
  classBody,
  definesMethod,
} from "@suss/recognize";

import { graphqlRubyTestPack } from "../__fixtures__/graphqlRubyPattern.js";
import { controllerActionsPattern } from "../__fixtures__/railsControllerPattern.js";
import { extractRubyProject, findRubyFiles } from "../project.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { RubyPack } from "../pack.js";

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-ruby-reach-"));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function write(relPath: string, lines: string[]): void {
  const full = path.join(tmpDir, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, `${lines.join("\n")}\n`);
}

/**
 * A graphql-ruby object type declaring one field, its resolver method
 * holding `bodyLines`. The resolver takes `current_user` as a parameter
 * so that the body lines below can pass it around as a plain value; a
 * bare name a method never binds is a call on self, and would be read
 * as one.
 */
function writeQueryType(fieldName: string, bodyLines: string[]): void {
  write("app/graphql/types/query_type.rb", [
    "class Types::QueryType < Types::BaseObject",
    `  field :${fieldName}, String, null: false`,
    "",
    `  def ${fieldName}(current_user)`,
    ...bodyLines.map((line) => `    ${line}`),
    "  end",
    "end",
  ]);
}

async function extract(): Promise<BehavioralSummary[]> {
  const { summaries } = await extractRubyProject({
    files: findRubyFiles(tmpDir),
    packs: [
      graphqlRubyTestPack({
        root: path.join(tmpDir, "app", "graphql"),
      }) as RubyPack,
    ],
    workspaceRoot: tmpDir,
  });
  return summaries;
}

function unitNamed(
  summaries: BehavioralSummary[],
  name: string,
): BehavioralSummary {
  const found = summaries.find((summary) => summary.identity.name === name);
  if (found === undefined) {
    throw new Error(`no summary is named ${name}`);
  }
  return found;
}

function calls(
  summary: BehavioralSummary,
): Array<[string, string | undefined]> {
  return summary.transitions.flatMap((transition) =>
    transition.effects.flatMap((effect) =>
      effect.type === "invocation"
        ? [[effect.callee, effect.summary] as [string, string | undefined]]
        : [],
    ),
  );
}

describe("the methods a graphql-ruby field's resolver reaches", () => {
  it("gives a service method the resolver calls a library summary and links the call to it", async () => {
    writeQueryType("orders", ["OrderService.new.list_orders(current_user)"]);
    write("app/services/order_service.rb", [
      "class OrderService",
      "  def list_orders(user)",
      "    Order.where(user_id: user.id)",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    const helper = unitNamed(summaries, "list_orders");
    expect(helper.kind).toBe("library");
    expect(helper.location.file).toBe("app/services/order_service.rb");
    expect(helper.identity.exportPath).toEqual(["OrderService", "list_orders"]);
    expect(helper.identity.boundaryBinding).toMatchObject({
      transport: "in-process",
      semantics: { name: "function-call" },
      recognition: "reachable",
    });

    const field = unitNamed(summaries, "Query.orders");
    expect(calls(field)).toEqual([
      ["OrderService.new.list_orders", summaryIdentifier(helper)],
    ]);
  });

  it("follows a helper into the helper it calls", async () => {
    writeQueryType("orders", ["OrderService.new.list_orders(current_user)"]);
    write("app/services/order_service.rb", [
      "class OrderService",
      "  def list_orders(user)",
      "    totaled(user)",
      "  end",
      "end",
      "",
      "def totaled(user)",
      "  user.orders.count",
      "end",
    ]);

    const summaries = await extract();
    const service = unitNamed(summaries, "list_orders");
    const helper = unitNamed(summaries, "totaled");
    expect(service.kind).toBe("library");
    expect(helper.kind).toBe("library");
    expect(helper.identity.exportPath).toEqual(["totaled"]);
    expect(calls(unitNamed(summaries, "Query.orders"))).toEqual([
      ["OrderService.new.list_orders", summaryIdentifier(service)],
    ]);
    expect(calls(service)).toEqual([["totaled", summaryIdentifier(helper)]]);
  });

  it("records a bare call to a method on the field's own type through self", async () => {
    write("app/graphql/types/query_type.rb", [
      "class Types::QueryType < Types::BaseObject",
      "  field :orders, String, null: false",
      "",
      "  def orders(current_user)",
      "    load_orders(current_user)",
      "  end",
      "",
      "  def load_orders(user)",
      "    user.orders",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    const helper = unitNamed(summaries, "load_orders");
    expect(helper.identity.exportPath).toEqual([
      "Types::QueryType",
      "load_orders",
    ]);
    expect(calls(unitNamed(summaries, "Query.orders"))).toEqual([
      ["load_orders", summaryIdentifier(helper)],
    ]);
  });

  it("follows a class method called straight on the constant to its own def self.", async () => {
    writeQueryType("orders", ["OrderService.call(current_user)"]);
    write("app/services/order_service.rb", [
      "class OrderService",
      "  def self.call(user)",
      "    user.orders",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    const helper = unitNamed(summaries, "call");
    expect(helper.kind).toBe("library");
    expect(calls(unitNamed(summaries, "Query.orders"))).toEqual([
      ["OrderService.call", summaryIdentifier(helper)],
    ]);
  });

  it("numbers a class method and an instance method of one name by their order in the file, since their boundary has no key", async () => {
    writeQueryType("orders", ["OrderService.call(current_user)"]);
    write("app/services/order_service.rb", [
      "class OrderService",
      "  def self.call(user)",
      "    new.call(user)",
      "  end",
      "",
      "  def call(user)",
      "    user.orders",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    const onClass = "app/services/order_service.rb::OrderService.call";
    expect(calls(unitNamed(summaries, "Query.orders"))).toEqual([
      ["OrderService.call", onClass],
    ]);
    const classMethod = summaries.find(
      (summary) => summary.identity.id === onClass,
    );
    expect(classMethod === undefined ? [] : calls(classMethod)).toEqual([
      ["new.call", `${onClass}@2`],
    ]);
  });

  it("keeps the ids it gave when another file starts to call the first of two methods with one name", async () => {
    writeQueryType("orders", ["OrderService.new.call(current_user)"]);
    write("app/services/order_service.rb", [
      "class OrderService",
      "  def self.call(user)",
      "    user.name",
      "  end",
      "",
      "  def call(user)",
      "    user.orders",
      "  end",
      "end",
    ]);
    const before = await extract();
    write("app/graphql/types/account_type.rb", [
      "class Types::AccountType < Types::BaseObject",
      "  field :owner, String, null: false",
      "",
      "  def owner(current_user)",
      "    OrderService.call(current_user)",
      "  end",
      "end",
    ]);
    const after = await extract();

    const idsIn = (summaries: BehavioralSummary[]) =>
      summaries.map((summary) => summary.identity.id);
    const second = "app/services/order_service.rb::OrderService.call@2";
    expect(idsIn(before)).toContain(second);
    expect(calls(unitNamed(after, "Query.orders"))).toEqual(
      calls(unitNamed(before, "Query.orders")),
    );
    expect(idsIn(after)).toEqual(expect.arrayContaining(idsIn(before)));
  });

  it("follows a class method called through a local the constant was written to", async () => {
    writeQueryType("orders", [
      "service = OrderService",
      "service.call(current_user)",
    ]);
    write("app/services/order_service.rb", [
      "class OrderService",
      "  def self.call(user)",
      "    user.orders",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    const helper = unitNamed(summaries, "call");
    expect(calls(unitNamed(summaries, "Query.orders"))).toEqual([
      ["service.call", summaryIdentifier(helper)],
    ]);
  });

  it("follows tap with a symbol block into the method the symbol names, on the receiver", async () => {
    writeQueryType("report", ["ReportReader.call(current_user)"]);
    write("app/services/report_reader.rb", [
      "class ReportReader",
      "  def self.call(user)",
      "    new(user).tap(&:read!)",
      "  end",
      "",
      "  def initialize(user)",
      "    @user = user",
      "  end",
      "",
      "  def read!",
      "    @user.reports",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    const call = unitNamed(summaries, "call");
    const read = unitNamed(summaries, "read!");
    expect(read.identity.exportPath).toEqual(["ReportReader", "read!"]);
    expect(calls(call)).toContainEqual([
      "new(user).tap",
      summaryIdentifier(read),
    ]);
  });

  it("reads what tap hands back as its receiver", async () => {
    writeQueryType("report", [
      "reader = ReportReader.new(current_user).tap(&:warm!)",
      "reader.finish!",
    ]);
    write("app/services/report_reader.rb", [
      "class ReportReader",
      "  def initialize(user)",
      "    @user = user",
      "  end",
      "",
      "  def warm!",
      "    @user.reports",
      "  end",
      "",
      "  def finish!",
      "    @user.reports",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    const finish = unitNamed(summaries, "finish!");
    expect(calls(unitNamed(summaries, "Query.report"))).toContainEqual([
      "reader.finish!",
      summaryIdentifier(finish),
    ]);
  });

  it("follows a wired field's resolver the same way a plain field's is followed", async () => {
    write("app/graphql/types/query_type.rb", [
      "class Types::QueryType < Types::BaseObject",
      "  field :orders, resolver: Queries::OrdersQuery",
      "end",
    ]);
    write("app/graphql/queries/orders_query.rb", [
      "class Queries::OrdersQuery < Queries::BaseQuery",
      "  def resolve(current_user)",
      "    OrderService.new.list_orders(current_user)",
      "  end",
      "end",
    ]);
    write("app/services/order_service.rb", [
      "class OrderService",
      "  def list_orders(user)",
      "    user.orders",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    const helper = unitNamed(summaries, "list_orders");
    expect(helper.kind).toBe("library");
    expect(calls(unitNamed(summaries, "Query.orders"))).toEqual([
      ["OrderService.new.list_orders", summaryIdentifier(helper)],
    ]);
  });

  it("leaves a dynamic send as an unfollowed call", async () => {
    writeQueryType("orders", ["send(:load_orders, current_user)"]);

    const summaries = await extract();
    expect(summaries.filter((summary) => summary.kind === "library")).toEqual(
      [],
    );
    const field = unitNamed(summaries, "Query.orders");
    expect(calls(field)).toEqual([["send", undefined]]);
    expect(field.gaps).toContainEqual(
      expect.objectContaining({
        type: "unfollowedCall",
        callee: "send",
        description: expect.stringContaining("couldn't work out"),
      }),
    );
  });

  it("leaves a call into a class this run never defines as an unfollowed call with no gap", async () => {
    writeQueryType("orders", ["Rails.cache.delete(current_user)"]);

    const summaries = await extract();
    const field = unitNamed(summaries, "Query.orders");
    expect(calls(field)).toEqual([["Rails.cache.delete", undefined]]);
    expect(field.gaps.filter((gap) => gap.type === "unfollowedCall")).toEqual(
      [],
    );
  });

  it("follows a method defined with define_method when its inline block is readable", async () => {
    writeQueryType("orders", ["OrderService.new.list_orders(current_user)"]);
    write("app/services/order_service.rb", [
      "class OrderService",
      "  define_method(:list_orders) { |user| user.orders }",
      "end",
    ]);

    const summaries = await extract();
    const reached = summaries.filter((summary) => summary.kind === "library");
    expect(reached.map((summary) => summary.identity.exportPath)).toEqual([
      ["OrderService", "list_orders"],
    ]);
    const field = unitNamed(summaries, "Query.orders");
    expect(field.gaps).toEqual([]);
  });

  it("gaps a method defined with define_method when its body can't be read", async () => {
    writeQueryType("orders", ["OrderService.new.list_orders(current_user)"]);
    write("app/services/order_service.rb", [
      "class OrderService",
      "  define_method(:list_orders, order_lister)",
      "end",
    ]);

    const summaries = await extract();
    expect(summaries.filter((summary) => summary.kind === "library")).toEqual(
      [],
    );
    const field = unitNamed(summaries, "Query.orders");
    expect(calls(field)).toEqual([["OrderService.new.list_orders", undefined]]);
    expect(field.gaps).toContainEqual(
      expect.objectContaining({
        type: "unfollowedCall",
        callee: "OrderService.new.list_orders",
        description: expect.stringContaining(
          "lands on a method the project defines with define_method",
        ),
      }),
    );
  });

  it("gaps a call in a module's method on a name the module leaves to the class that includes it", async () => {
    write("app/graphql/concerns/guard.rb", [
      "module Guard",
      "  def ensure_user(user)",
      '    render_unauthorized("no") if user.nil?',
      "  end",
      "end",
    ]);
    write("app/graphql/types/query_type.rb", [
      "class Types::QueryType < Types::BaseObject",
      "  include Guard",
      "  field :orders, String, null: false",
      "",
      "  def orders(current_user)",
      "    ensure_user(current_user)",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    expect(unitNamed(summaries, "ensure_user").gaps).toContainEqual(
      expect.objectContaining({
        type: "unfollowedCall",
        callee: "render_unauthorized",
        description: expect.stringContaining("is made on self in a mixin"),
      }),
    );
    expect(
      unitNamed(summaries, "Query.orders").gaps.filter(
        (gap) => gap.type === "unfollowedCall",
      ),
    ).toEqual([]);
  });

  it("marks a mixin call whose result the method uses as a value", async () => {
    write("app/graphql/concerns/guard.rb", [
      "module Guard",
      "  def ensure_user(user)",
      "    account = current_account",
      "    raise ArgumentError if load_user(user).nil?",
      "    record_visit(account)",
      "  end",
      "end",
    ]);
    write("app/graphql/types/query_type.rb", [
      "class Types::QueryType < Types::BaseObject",
      "  include Guard",
      "  field :orders, String, null: false",
      "",
      "  def orders(current_user)",
      "    ensure_user(current_user)",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    const gaps = unitNamed(summaries, "ensure_user").gaps;
    const gapFor = (callee: string) =>
      gaps.find(
        (gap) => gap.type === "unfollowedCall" && gap.callee === callee,
      );
    expect(gapFor("current_account")?.usedAsValue).toBe(true);
    expect(gapFor("load_user")?.usedAsValue).toBe(true);
    // A statement can be where the method responds, so it stays unmarked.
    expect(gapFor("record_visit")).toBeDefined();
    expect(gapFor("record_visit")?.usedAsValue).toBeUndefined();
  });

  it("leaves a mixin call unmarked when one of its uses is a statement", async () => {
    write("app/graphql/concerns/guard.rb", [
      "module Guard",
      "  def ensure_user(user)",
      "    allowed = check_access(user)",
      "    check_access(user) unless allowed",
      "  end",
      "end",
    ]);
    write("app/graphql/types/query_type.rb", [
      "class Types::QueryType < Types::BaseObject",
      "  include Guard",
      "  field :orders, String, null: false",
      "",
      "  def orders(current_user)",
      "    ensure_user(current_user)",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    const gap = unitNamed(summaries, "ensure_user").gaps.find(
      (g) => g.type === "unfollowedCall" && g.callee === "check_access",
    );
    expect(gap).toBeDefined();
    expect(gap?.usedAsValue).toBeUndefined();
  });

  it("leaves a call in a module's method alone when every object has the method", async () => {
    write("app/graphql/concerns/guard.rb", [
      "module Guard",
      "  def ensure_user(user)",
      '    format("%s", user) if block_given?',
      "  end",
      "end",
    ]);
    write("app/graphql/types/query_type.rb", [
      "class Types::QueryType < Types::BaseObject",
      "  include Guard",
      "  field :orders, String, null: false",
      "",
      "  def orders(current_user)",
      "    ensure_user(current_user)",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    expect(
      unitNamed(summaries, "ensure_user").gaps.filter(
        (gap) => gap.type === "unfollowedCall",
      ),
    ).toEqual([]);
  });

  it("leaves a call in a module's method alone when the module includes one this run did not read", async () => {
    write("app/graphql/concerns/guard.rb", [
      "module Guard",
      "  include Authorization::Gem",
      "",
      "  def ensure_user(user)",
      "    authorize(user)",
      "  end",
      "end",
    ]);
    write("app/graphql/types/query_type.rb", [
      "class Types::QueryType < Types::BaseObject",
      "  include Guard",
      "  field :orders, String, null: false",
      "",
      "  def orders(current_user)",
      "    ensure_user(current_user)",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    expect(
      unitNamed(summaries, "ensure_user").gaps.filter(
        (gap) => gap.type === "unfollowedCall",
      ),
    ).toEqual([]);
  });

  it("follows a call on a name a define_method loop was read to define", async () => {
    writeQueryType("orders", [
      "Form::AdminSettings.new.update_site_title(current_user)",
    ]);
    write("app/forms/admin_settings.rb", [
      "class Form::AdminSettings",
      "  include ActiveModel::Model",
      "",
      "  KEYS = %i(site_title).freeze",
      "",
      "  KEYS.each do |key|",
      '    define_method("update_#{key}") { |value| value }',
      "  end",
      "end",
    ]);

    const summaries = await extract();
    const field = unitNamed(summaries, "Query.orders");
    expect(field.gaps).toEqual([]);
    expect(
      summaries
        .filter((summary) => summary.kind === "library")
        .map((summary) => summary.identity.exportPath),
    ).toEqual([["Form::AdminSettings", "update_site_title"]]);
  });

  it("gaps a call matching more than one define_method pattern in the receiver's ancestry", async () => {
    writeQueryType("orders", [
      "Form::AdminSettings.new.get_user(current_user)",
    ]);
    write("app/forms/admin_settings.rb", [
      "class Form::AdminSettings",
      '  OTHER_A.each { |a| define_method("get_\#{a}") { |v| v } }',
      '  OTHER_B.each { |b| define_method("\#{b}_user") { |v| v } }',
      "end",
    ]);

    const summaries = await extract();
    const field = unitNamed(summaries, "Query.orders");
    expect(field.gaps).toContainEqual(
      expect.objectContaining({
        type: "unfollowedCall",
        callee: "Form::AdminSettings.new.get_user",
        description: expect.stringContaining(
          "lands on a method the project defines with define_method",
        ),
      }),
    );
  });

  it("does not wildcard-match a define_method pattern on an unknown receiver", async () => {
    writeQueryType("orders", ["unknown_receiver.get_user(current_user)"]);
    write("app/forms/admin_settings.rb", [
      "class Form::AdminSettings",
      '  OTHER_A.each { |a| define_method("get_\#{a}") { |v| v } }',
      "end",
    ]);

    const summaries = await extract();
    expect(summaries.filter((summary) => summary.kind === "library")).toEqual(
      [],
    );
  });

  it("gaps a call whose lookup meets an unread module before the project's own definition", async () => {
    write("app/graphql/concerns/rendering.rb", [
      "module Rendering",
      "  def render_unauthorized(message)",
      "    message",
      "  end",
      "end",
    ]);
    write("app/graphql/types/query_type.rb", [
      "class Types::QueryType < Types::BaseObject",
      "  include Rendering",
      "  include Authorization::Gem",
      "  field :orders, String, null: false",
      "",
      "  def orders(current_user)",
      '    render_unauthorized("no")',
      "  end",
      "end",
    ]);

    const summaries = await extract();
    const field = unitNamed(summaries, "Query.orders");
    expect(field.gaps).toContainEqual(
      expect.objectContaining({
        type: "unfollowedCall",
        callee: "render_unauthorized",
        description: expect.stringContaining(
          "could land in an ancestor this run didn't read",
        ),
      }),
    );
  });

  it("leaves a call that only an unread module could define as a call into a dependency", async () => {
    write("app/graphql/types/query_type.rb", [
      "class Types::QueryType < Types::BaseObject",
      "  include Authorization::Gem",
      "  field :orders, String, null: false",
      "",
      "  def orders(current_user)",
      "    authorize(current_user)",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    const field = unitNamed(summaries, "Query.orders");
    expect(field.gaps.filter((gap) => gap.type === "unfollowedCall")).toEqual(
      [],
    );
  });

  it("follows a build past a class whose define_method loop defines no initialize", async () => {
    writeQueryType("orders", ["Form::AdminSettings.new(current_user)"]);
    write("app/forms/admin_settings.rb", [
      "class Form::AdminSettings",
      "  include ActiveModel::Model",
      "",
      "  KEYS = %i(site_title).freeze",
      "",
      "  KEYS.each do |key|",
      "    define_method(key) { 1 }",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    const field = unitNamed(summaries, "Query.orders");
    expect(field.gaps.filter((gap) => gap.type === "unfollowedCall")).toEqual(
      [],
    );
  });

  it("leaves a bare name two files each define at the top level as an unfollowed call", async () => {
    writeQueryType("orders", ["totaled(current_user)"]);
    write("app/lib/first.rb", ["def totaled(user)", "  1", "end"]);
    write("app/lib/second.rb", ["def totaled(user)", "  2", "end"]);

    const summaries = await extract();
    expect(summaries.filter((summary) => summary.kind === "library")).toEqual(
      [],
    );
    const field = unitNamed(summaries, "Query.orders");
    expect(field.gaps).toContainEqual(
      expect.objectContaining({
        type: "unfollowedCall",
        callee: "totaled",
        description: expect.stringContaining("more than one possible source"),
      }),
    );
  });

  it("follows a call written as a bare name, with no arguments and no parentheses", async () => {
    write("app/graphql/types/query_type.rb", [
      "class Types::QueryType < Types::BaseObject",
      "  field :orders, String, null: false",
      "",
      "  def orders",
      "    visible_orders",
      "  end",
      "",
      "  private",
      "",
      "  def visible_orders",
      "    OrderService.new.list_orders(1)",
      "  end",
      "end",
    ]);
    write("app/services/order_service.rb", [
      "class OrderService",
      "  def list_orders(user)",
      "    user.orders",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    const helper = unitNamed(summaries, "visible_orders");
    expect(helper.kind).toBe("library");
    expect(calls(unitNamed(summaries, "Query.orders"))).toEqual([
      ["visible_orders", summaryIdentifier(helper)],
    ]);
    expect(calls(helper).map(([callee]) => callee)).toEqual([
      "OrderService.new.list_orders",
    ]);
  });

  it("follows a bare name written inside another call's arguments", async () => {
    write("app/graphql/types/query_type.rb", [
      "class Types::QueryType < Types::BaseObject",
      "  field :orders, String, null: false",
      "",
      "  def orders",
      "    wrap(visible_orders)",
      "  end",
      "",
      "  def visible_orders",
      "    1",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    const helper = unitNamed(summaries, "visible_orders");
    expect(calls(unitNamed(summaries, "Query.orders"))).toEqual([
      ["wrap", undefined],
      ["visible_orders", summaryIdentifier(helper)],
    ]);
  });

  it("reads a bare name the method assigns as a local variable, so nothing is followed", async () => {
    write("app/graphql/types/query_type.rb", [
      "class Types::QueryType < Types::BaseObject",
      "  field :orders, String, null: false",
      "",
      "  def orders",
      "    visible_orders = 1",
      "    visible_orders",
      "  end",
      "",
      "  def visible_orders",
      "    2",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    expect(calls(unitNamed(summaries, "Query.orders"))).toEqual([]);
    expect(
      summaries.some((summary) => summary.identity.name === "visible_orders"),
    ).toBe(false);
  });

  it("mints one summary for a helper two fields both reach", async () => {
    write("app/graphql/types/query_type.rb", [
      "class Types::QueryType < Types::BaseObject",
      "  field :orders, String, null: false",
      "  field :recent_orders, String, null: false",
      "",
      "  def orders(current_user)",
      "    OrderService.new.list_orders(current_user)",
      "  end",
      "",
      "  def recent_orders(current_user)",
      "    OrderService.new.list_orders(current_user)",
      "  end",
      "end",
    ]);
    write("app/services/order_service.rb", [
      "class OrderService",
      "  def list_orders(user)",
      "    user.orders",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    const helpers = summaries.filter(
      (summary) => summary.identity.name === "list_orders",
    );
    expect(helpers).toHaveLength(1);
    expect(calls(unitNamed(summaries, "Query.orders"))).toEqual([
      [
        "OrderService.new.list_orders",
        summaryIdentifier(helpers[0] as BehavioralSummary),
      ],
    ]);
    expect(calls(unitNamed(summaries, "Query.recentOrders"))).toEqual([
      [
        "OrderService.new.list_orders",
        summaryIdentifier(helpers[0] as BehavioralSummary),
      ],
    ]);
  });

  it("shares one seed when two wired fields point at the same resolver", async () => {
    write("app/graphql/types/query_type.rb", [
      "class Types::QueryType < Types::BaseObject",
      "  field :orders, resolver: Queries::OrdersQuery",
      "end",
    ]);
    write("app/graphql/types/mutation_type.rb", [
      "class Types::MutationType < Types::BaseObject",
      "  field :order_list, resolver: Queries::OrdersQuery",
      "end",
    ]);
    write("app/graphql/queries/orders_query.rb", [
      "class Queries::OrdersQuery < Queries::BaseQuery",
      "  def resolve(current_user)",
      "    OrderService.new.list_orders(current_user)",
      "  end",
      "end",
    ]);
    write("app/services/order_service.rb", [
      "class OrderService",
      "  def list_orders(user)",
      "    user.orders",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    const helpers = summaries.filter(
      (summary) => summary.identity.name === "list_orders",
    );
    expect(helpers).toHaveLength(1);
    expect(calls(unitNamed(summaries, "Query.orders"))).toEqual([
      [
        "OrderService.new.list_orders",
        summaryIdentifier(helpers[0] as BehavioralSummary),
      ],
    ]);
    expect(calls(unitNamed(summaries, "Mutation.orderList"))).toEqual([
      [
        "OrderService.new.list_orders",
        summaryIdentifier(helpers[0] as BehavioralSummary),
      ],
    ]);
  });

  it("lists a reached method's parameters by position", async () => {
    writeQueryType("orders", ["OrderService.new.list_orders(current_user, 5)"]);
    write("app/services/order_service.rb", [
      "class OrderService",
      "  def list_orders(user, limit = 10)",
      "    user.orders.first(limit)",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    const helper = unitNamed(summaries, "list_orders");
    expect(
      helper.inputs.map((input) =>
        input.type === "parameter" ? input.name : null,
      ),
    ).toEqual(["user", "limit"]);
  });

  it("leaves a bare call to a method nothing here declares as unfollowed with no gap", async () => {
    writeQueryType("orders", ["puts(current_user)"]);

    const summaries = await extract();
    const field = unitNamed(summaries, "Query.orders");
    expect(calls(field)).toEqual([["puts", undefined]]);
    expect(field.gaps.filter((gap) => gap.type === "unfollowedCall")).toEqual(
      [],
    );
  });

  it("stops at a call on a local nothing in this run declares a value for", async () => {
    writeQueryType("orders", [
      "user = current_user",
      "user.notify(current_user)",
    ]);

    const summaries = await extract();
    expect(summaries.filter((summary) => summary.kind === "library")).toEqual(
      [],
    );
    const field = unitNamed(summaries, "Query.orders");
    expect(calls(field)).toEqual([["user.notify", undefined]]);
  });

  it("follows the one write it can read when the other write reaches no class", async () => {
    writeQueryType("orders", [
      "scope = OrderService.new",
      'scope = "text" if current_user',
      "scope.list_orders(current_user)",
    ]);
    write("app/services/order_service.rb", [
      "class OrderService",
      "  def list_orders(user)",
      "    user",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    // Nothing orders the two writes, so `scope` steps to each of them.
    // The string reaches no class with a `list_orders` on it, and the
    // run stops recording that a source went unread.
    const field = unitNamed(summaries, "Query.orders");
    expect(calls(field)).toEqual([
      [
        "scope.list_orders",
        "app/services/order_service.rb::OrderService.list_orders",
      ],
    ]);
    expect(field.gaps.filter((gap) => gap.type === "unfollowedCall")).toEqual(
      [],
    );
  });

  it("follows a call on a local a later write narrows with a call on itself", async () => {
    writeQueryType("orders", [
      "scope = OrderService.new",
      "scope = scope.only(1)",
      "scope.list_orders(current_user)",
    ]);
    write("app/services/order_service.rb", [
      "class OrderService",
      "  def only(n)",
      "    self",
      "  end",
      "  def list_orders(user)",
      "    user",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    expect(
      summaries
        .filter((summary) => summary.kind === "library")
        .map((summary) => summary.identity.name),
    ).toEqual(["only", "list_orders"]);
  });

  it("follows a chain through a method that returns self, and into that method", async () => {
    writeQueryType("orders", ["OrderService.new.only(1).list_orders(2)"]);
    write("app/services/order_service.rb", [
      "class OrderService",
      "  def only(n)",
      "    self",
      "  end",
      "  def list_orders(user)",
      "    user",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    expect(
      summaries
        .filter((summary) => summary.kind === "library")
        .map((summary) => summary.identity.name),
    ).toEqual(["list_orders", "only"]);
  });

  it("follows a call on a name aliased through two more", async () => {
    writeQueryType("orders", [
      "a = OrderService.new",
      "b = a",
      "c = b",
      "c.list_orders(current_user)",
    ]);
    write("app/services/order_service.rb", [
      "class OrderService",
      "  def list_orders(user)",
      "    user",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    expect(
      summaries
        .filter((summary) => summary.kind === "library")
        .map((summary) => summary.identity.name),
    ).toEqual(["list_orders"]);
  });

  it("runs a class's own initialize when the call makes one of it", async () => {
    writeQueryType("orders", ["OrderService.new(current_user)"]);
    write("app/services/order_service.rb", [
      "class OrderService",
      "  def initialize(user)",
      "    user",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    expect(
      summaries
        .filter((summary) => summary.kind === "library")
        .map((summary) => summary.identity.name),
    ).toEqual(["initialize"]);
  });

  it("reports a call on a local two branches build from different classes", async () => {
    writeQueryType("orders", [
      "scope = OrderService.new",
      "scope = AuditService.new if current_user",
      "scope.list_orders(current_user)",
    ]);
    write("app/services/order_service.rb", [
      "class OrderService",
      "  def list_orders(user)",
      "    user",
      "  end",
      "end",
    ]);
    write("app/services/audit_service.rb", [
      "class AuditService",
      "  def list_orders(user)",
      "    user",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    const field = unitNamed(summaries, "Query.orders");
    expect(field.gaps).toContainEqual(
      expect.objectContaining({
        type: "unfollowedCall",
        callee: "scope.list_orders",
        description: expect.stringContaining("more than one possible source"),
      }),
    );
  });

  it("runs a method the file declares at the top level when a name calls it", async () => {
    write("app/graphql/types/query_type.rb", [
      "def build_index(user)",
      "  user",
      "end",
      "",
      "class Types::QueryType < Types::BaseObject",
      "  field :orders, String, null: false",
      "",
      "  def orders(current_user)",
      "    handler = build_index",
      "    handler.call(current_user)",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    expect(
      summaries
        .filter((summary) => summary.kind === "library")
        .map((summary) => summary.identity.name),
    ).toEqual(["build_index"]);
  });

  it("leaves a name read off a value this file built to the language", async () => {
    write("app/graphql/types/query_type.rb", [
      "class Index",
      "end",
      "",
      "def build_index",
      "  Index.new",
      "end",
      "",
      "class Types::QueryType < Types::BaseObject",
      "  field :orders, String, null: false",
      "",
      "  def orders(current_user)",
      "    handler = build_index",
      "    handler.arity(current_user)",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    const field = unitNamed(summaries, "Query.orders");
    expect(calls(field)).toContainEqual(["handler.arity", undefined]);
    expect(field.gaps.filter((gap) => gap.type === "unfollowedCall")).toEqual(
      [],
    );
  });

  it("stops at a method called on an array, which the language rather than the project declares", async () => {
    writeQueryType("orders", ["rows = []", "rows.push(current_user)"]);

    const summaries = await extract();
    const field = unitNamed(summaries, "Query.orders");
    expect(calls(field)).toEqual([["rows.push", undefined]]);
    expect(field.gaps.filter((gap) => gap.type === "unfollowedCall")).toEqual(
      [],
    );
  });

  it("links no method called on a value to a method of the same name in the file, however often it is called", async () => {
    write("app/graphql/types/query_type.rb", [
      "class Types::QueryType < Types::BaseObject",
      "  field :orders, String, null: false",
      "",
      "  def orders(current_user)",
      "    rows = []",
      "    rows.delete(current_user)",
      "    rows.delete(nil)",
      "    delete(current_user)",
      "    self.delete(current_user)",
      "  end",
      "",
      "  def delete(user)",
      "    user",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    const own = summaryIdentifier(unitNamed(summaries, "delete"));
    expect(calls(unitNamed(summaries, "Query.orders"))).toEqual([
      ["rows.delete", undefined],
      ["rows.delete", undefined],
      ["delete", own],
      ["self.delete", own],
    ]);
  });

  it("links a bare name two classes in one file call to each class's own method", async () => {
    writeQueryType("orders", [
      "OrderReport.new.render(current_user)",
      "AccountReport.new.render(current_user)",
    ]);
    write("app/services/reports.rb", [
      "class OrderReport",
      "  def render(user)",
      "    helper(user)",
      "  end",
      "",
      "  def helper(user)",
      "    user",
      "  end",
      "end",
      "",
      "class AccountReport",
      "  def render(user)",
      "    helper(user)",
      "  end",
      "",
      "  def helper(user)",
      "    user",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    const inClass = (name: string, className: string) =>
      summaries.find(
        (summary) =>
          summary.identity.name === name &&
          summary.identity.exportPath?.[0] === className,
      ) as BehavioralSummary;
    for (const className of ["OrderReport", "AccountReport"]) {
      expect(calls(inClass("render", className))).toEqual([
        ["helper", summaryIdentifier(inClass("helper", className))],
      ]);
    }
  });

  it("links a bare name two class methods call to the class method of that name in the file", async () => {
    writeQueryType("orders", [
      "Trends.register(current_user)",
      "Trends.refresh(current_user)",
      "Trends.tags(current_user)",
    ]);
    write("app/models/trends.rb", [
      "module Trends",
      "  def self.tags(user)",
      "    user",
      "  end",
      "",
      "  def self.register(user)",
      "    tags(user)",
      "  end",
      "",
      "  def self.refresh(user)",
      "    tags(user)",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    const tags = summaryIdentifier(unitNamed(summaries, "tags"));
    expect(calls(unitNamed(summaries, "register"))).toEqual([["tags", tags]]);
    expect(calls(unitNamed(summaries, "refresh"))).toEqual([["tags", tags]]);
  });

  it("follows a bare call in a class method to the class method it runs, which nothing else calls", async () => {
    writeQueryType("orders", ["Trends.register(current_user)"]);
    write("app/models/trends.rb", [
      "module Trends",
      "  def self.links(user)",
      "    user",
      "  end",
      "",
      "  def self.register(user)",
      "    links(user)",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    const links = summaryIdentifier(unitNamed(summaries, "links"));
    expect(calls(unitNamed(summaries, "register"))).toEqual([["links", links]]);
  });

  it("reaches a class method written inside `class << self`, and the class method it calls", async () => {
    writeQueryType("orders", ["ReportFormatter.shorten(current_user)"]);
    write("app/lib/report_formatter.rb", [
      "class ReportFormatter",
      "  class << self",
      "    def shorten(user)",
      "      trim(user)",
      "    end",
      "",
      "    private",
      "",
      "    def trim(user)",
      "      user",
      "    end",
      "  end",
      "",
      "  def shorten(entity)",
      "    entity",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    const inLine = (name: string, line: number) =>
      summaries.find(
        (summary) =>
          summary.identity.name === name &&
          summary.location.range.start === line,
      ) as BehavioralSummary;
    const shorten = inLine("shorten", 3);
    expect(shorten.identity.exportPath).toEqual(["ReportFormatter", "shorten"]);
    expect(calls(unitNamed(summaries, "Query.orders"))).toEqual([
      ["ReportFormatter.shorten", summaryIdentifier(shorten)],
    ]);
    expect(calls(shorten)).toEqual([
      ["trim", summaryIdentifier(inLine("trim", 9))],
    ]);
  });

  it("follows a call on a local that a method inside `class << self` assigns", async () => {
    writeQueryType("orders", ["ReportFormatter.shorten(current_user)"]);
    write("app/lib/report_formatter.rb", [
      "class ReportFormatter",
      "  class << self",
      "    def shorten(user)",
      "      service = OrderService.new",
      "      service.list_orders(user)",
      "    end",
      "  end",
      "end",
    ]);
    write("app/services/order_service.rb", [
      "class OrderService",
      "  def list_orders(user)",
      "    user",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    expect(calls(unitNamed(summaries, "shorten"))).toContainEqual([
      "service.list_orders",
      summaryIdentifier(unitNamed(summaries, "list_orders")),
    ]);
  });

  it.each(["private", "protected", "public"])(
    "follows a bare call to a method written as `%s def`",
    async (modifier) => {
      writeQueryType("orders", ["OrderService.new.list_orders(current_user)"]);
      write("app/services/order_service.rb", [
        "class OrderService",
        "  def list_orders(user)",
        "    totaled(user)",
        "  end",
        "",
        `  ${modifier} def totaled(user)`,
        "    user",
        "  end",
        "end",
      ]);

      const summaries = await extract();
      const totaled = unitNamed(summaries, "totaled");
      expect(totaled.identity.exportPath).toEqual(["OrderService", "totaled"]);
      expect(calls(unitNamed(summaries, "list_orders"))).toEqual([
        ["totaled", summaryIdentifier(totaled)],
      ]);
    },
  );

  it("follows a call on a module to a method written as `module_function def`", async () => {
    writeQueryType("orders", ["Formats.wrap(current_user)"]);
    write("app/lib/formats.rb", [
      "module Formats",
      "  module_function def wrap(user)",
      "    user",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    expect(calls(unitNamed(summaries, "Query.orders"))).toEqual([
      ["Formats.wrap", summaryIdentifier(unitNamed(summaries, "wrap"))],
    ]);
  });

  it("follows a bare call in a class method to one written as `private_class_method def self.`", async () => {
    writeQueryType("orders", ["Formats.render(current_user)"]);
    write("app/lib/formats.rb", [
      "class Formats",
      "  def self.render(user)",
      "    wrap(user)",
      "  end",
      "",
      "  private_class_method def self.wrap(user)",
      "    user",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    expect(calls(unitNamed(summaries, "render"))).toEqual([
      ["wrap", summaryIdentifier(unitNamed(summaries, "wrap"))],
    ]);
  });

  it("links no bare call to a method of the same name that Ruby would not look up from there", async () => {
    writeQueryType("orders", [
      "DomainRule.suspended?(current_user)",
      "DomainRule.new.policies(current_user)",
      "DomainRule.new.stricter?(current_user)",
    ]);
    write("app/models/domain_rule.rb", [
      "class DomainRule",
      "  class << self",
      "    def suspended?(domain)",
      "      stricter?",
      "    end",
      "  end",
      "",
      "  def policies(user)",
      "    suspended?",
      "  end",
      "",
      "  def stricter?(user)",
      "    user",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    expect(calls(unitNamed(summaries, "suspended?"))).toEqual([
      ["stricter?", undefined],
    ]);
    expect(calls(unitNamed(summaries, "policies"))).toEqual([
      ["suspended?", undefined],
    ]);
  });

  it("follows a bare call in a class method of a module that extends itself to its instance method", async () => {
    writeQueryType("orders", ["Formats.render(current_user)"]);
    write("app/lib/formats.rb", [
      "module Formats",
      "  extend self",
      "",
      "  def self.render(user)",
      "    wrap(user)",
      "  end",
      "",
      "  def wrap(user)",
      "    user",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    expect(calls(unitNamed(summaries, "render"))).toEqual([
      ["wrap", summaryIdentifier(unitNamed(summaries, "wrap"))],
    ]);
  });

  it("follows a call on an instance variable another method of the class writes", async () => {
    write("app/graphql/types/query_type.rb", [
      "class Types::QueryType < Types::BaseObject",
      "  field :orders, String, null: false",
      "",
      "  def set_scope",
      "    @scope = OrderService.new",
      "  end",
      "",
      "  def orders(current_user)",
      "    @scope.list_orders(current_user)",
      "  end",
      "end",
    ]);
    write("app/services/order_service.rb", [
      "class OrderService",
      "  def list_orders(user)",
      "    user",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    expect(
      summaries
        .filter((summary) => summary.kind === "library")
        .map((summary) => summary.identity.name),
    ).toEqual(["list_orders"]);
  });

  it("follows a call on an instance variable a base class writes", async () => {
    write("app/graphql/types/base_object.rb", [
      "class Types::BaseObject",
      "  def set_scope",
      "    @scope = OrderService.new",
      "  end",
      "end",
    ]);
    write("app/graphql/types/query_type.rb", [
      "class Types::QueryType < Types::BaseObject",
      "  field :orders, String, null: false",
      "",
      "  def orders(current_user)",
      "    @scope.list_orders(current_user)",
      "  end",
      "end",
    ]);
    write("app/services/order_service.rb", [
      "class OrderService",
      "  def list_orders(user)",
      "    user",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    expect(
      summaries
        .filter((summary) => summary.kind === "library")
        .map((summary) => summary.identity.name),
    ).toEqual(["list_orders"]);
  });

  it("reports an instance variable two methods build from different classes", async () => {
    write("app/graphql/types/query_type.rb", [
      "class Types::QueryType < Types::BaseObject",
      "  field :orders, String, null: false",
      "",
      "  def one",
      "    @scope = OrderService.new",
      "  end",
      "",
      "  def two",
      "    @scope = AuditService.new",
      "  end",
      "",
      "  def orders(current_user)",
      "    @scope.list_orders(current_user)",
      "  end",
      "end",
    ]);
    for (const name of ["order_service", "audit_service"]) {
      write(`app/services/${name}.rb`, [
        `class ${name === "order_service" ? "OrderService" : "AuditService"}`,
        "  def list_orders(user)",
        "    user",
        "  end",
        "end",
      ]);
    }

    const summaries = await extract();
    const field = unitNamed(summaries, "Query.orders");
    expect(field.gaps).toContainEqual(
      expect.objectContaining({
        type: "unfollowedCall",
        callee: "@scope.list_orders",
        description: expect.stringContaining("more than one possible source"),
      }),
    );
  });

  it("reads a call written inside parentheses through them", async () => {
    writeQueryType("orders", [
      "scope = (",
      "  OrderService.new",
      ")",
      "scope.list_orders(current_user)",
    ]);
    write("app/services/order_service.rb", [
      "class OrderService",
      "  def list_orders(user)",
      "    user",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    expect(
      summaries
        .filter((summary) => summary.kind === "library")
        .map((summary) => summary.identity.name),
    ).toEqual(["list_orders"]);
  });

  it("resolves a class written as a namespaced path", async () => {
    writeQueryType("orders", [
      "Billing::OrderService.new.list_orders(current_user)",
    ]);
    write("app/services/order_service.rb", [
      "module Billing",
      "  class OrderService",
      "    def list_orders(user)",
      "      user.orders",
      "    end",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    const helper = unitNamed(summaries, "list_orders");
    expect(helper.identity.exportPath).toEqual([
      "Billing::OrderService",
      "list_orders",
    ]);
    expect(calls(unitNamed(summaries, "Query.orders"))).toEqual([
      ["Billing::OrderService.new.list_orders", summaryIdentifier(helper)],
    ]);
  });

  it("leaves a class method nothing here declares as unfollowed", async () => {
    write("app/services/order_service.rb", [
      "class OrderService",
      "  def self.call(user)",
      "    user.orders",
      "  end",
      "end",
      "",
      "# Reopened with nothing in it, ordinary Ruby.",
      "class OrderService; end",
    ]);
    writeQueryType("orders", ["OrderService.build(current_user)"]);

    const summaries = await extract();
    expect(summaries.filter((summary) => summary.kind === "library")).toEqual(
      [],
    );
    const field = unitNamed(summaries, "Query.orders");
    expect(field.gaps.filter((gap) => gap.type === "unfollowedCall")).toEqual(
      [],
    );
  });

  it("drops an anonymous splat from a reached method's positional parameters", async () => {
    writeQueryType("orders", ["OrderService.new.list_orders(current_user)"]);
    write("app/services/order_service.rb", [
      "class OrderService",
      "  def list_orders(user, *)",
      "    user.orders",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    const helper = unitNamed(summaries, "list_orders");
    expect(
      helper.inputs.map((input) =>
        input.type === "parameter" ? input.name : null,
      ),
    ).toEqual(["user"]);
  });

  it("stops at .new called on something other than a known class", async () => {
    writeQueryType("orders", ["service_class.new.list_orders(current_user)"]);

    const summaries = await extract();
    expect(summaries.filter((summary) => summary.kind === "library")).toEqual(
      [],
    );
    const field = unitNamed(summaries, "Query.orders");
    expect(calls(field)).toEqual([
      ["service_class.new.list_orders", undefined],
    ]);
  });

  it("stops at a proc called with the implicit .() syntax", async () => {
    writeQueryType("orders", ["current_user.()"]);

    const summaries = await extract();
    expect(summaries.filter((summary) => summary.kind === "library")).toEqual(
      [],
    );
  });

  it("reaches a method passed by name to a helper that calls it through a parameter", async () => {
    writeQueryType("orders", ["register(method(:build_index))"]);
    write("app/lib/register.rb", [
      "def build_index",
      "  1",
      "end",
      "",
      "def register(handler)",
      "  handler.call",
      "end",
    ]);

    const summaries = await extract();
    const buildIndex = unitNamed(summaries, "build_index");
    expect(buildIndex.kind).toBe("library");

    const field = unitNamed(summaries, "Query.orders");
    const passing = field.transitions
      .flatMap((t) => t.effects)
      .find((e) => e.type === "invocation" && e.callee === "register");
    expect(
      passing?.type === "invocation" ? passing.argsSummary : undefined,
    ).toEqual({ "0": buildIndex.identity.id });

    const register = unitNamed(summaries, "register");
    const called = register.transitions
      .flatMap((t) => t.effects)
      .find((e) => e.type === "invocation" && e.callee === "handler.call");
    expect(
      called?.type === "invocation" ? called.calleeParameter : undefined,
    ).toBe(0);
    expect(
      register.gaps.filter(
        (gap) => gap.type === "unfollowedCall" && gap.callee === "handler.call",
      ),
    ).toHaveLength(0);
  });

  it("reaches a method passed by name as an &-prefixed block argument", async () => {
    writeQueryType("orders", ["apply(1, &method(:build_index))"]);
    write("app/lib/apply.rb", [
      "def build_index(x)",
      "  x",
      "end",
      "",
      "def apply(x, &blk)",
      "  blk.call(x)",
      "end",
    ]);

    const summaries = await extract();
    const buildIndex = unitNamed(summaries, "build_index");
    expect(buildIndex.kind).toBe("library");

    const field = unitNamed(summaries, "Query.orders");
    const passing = field.transitions
      .flatMap((t) => t.effects)
      .find((e) => e.type === "invocation" && e.callee === "apply");
    expect(
      passing?.type === "invocation" ? passing.argsSummary : undefined,
    ).toEqual({ "1": buildIndex.identity.id });

    const apply = unitNamed(summaries, "apply");
    const called = apply.transitions
      .flatMap((t) => t.effects)
      .find((e) => e.type === "invocation" && e.callee === "blk.call");
    expect(
      called?.type === "invocation" ? called.calleeParameter : undefined,
    ).toBe(1);
  });

  it("gaps a call through a parameter nothing here passes a method into", async () => {
    writeQueryType("orders", ["apply { 1 }"]);
    write("app/lib/apply.rb", ["def apply(&blk)", "  blk.call", "end"]);

    const summaries = await extract();
    const apply = unitNamed(summaries, "apply");
    const gap = apply.gaps.find(
      (g) => g.type === "unfollowedCall" && g.callee === "blk.call",
    );
    expect(gap).toBeDefined();
    expect(gap?.description).toContain(
      "the callers in this run don't pass it a function by name",
    );
  });

  it("reaches a method passed by name to a helper that calls it with the .() shorthand", async () => {
    writeQueryType("orders", ["register(method(:build_index))"]);
    write("app/lib/register.rb", [
      "def build_index",
      "  1",
      "end",
      "",
      "def register(handler)",
      "  handler.()",
      "end",
    ]);

    const summaries = await extract();
    const buildIndex = unitNamed(summaries, "build_index");
    const register = unitNamed(summaries, "register");
    const called = register.transitions
      .flatMap((t) => t.effects)
      .find((e) => e.type === "invocation" && e.callee === "handler.call");
    expect(
      called?.type === "invocation" ? called.calleeParameter : undefined,
    ).toBe(0);
    expect(
      register.gaps.filter((gap) => gap.type === "unfollowedCall"),
    ).toHaveLength(0);
    expect(buildIndex.kind).toBe("library");
  });

  it("gives a reached method with no parameters and no body an empty summary", async () => {
    writeQueryType("orders", ["OrderService.call(current_user)"]);
    write("app/services/order_service.rb", [
      "class OrderService",
      "  def self.call",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    const helper = unitNamed(summaries, "call");
    expect(helper.inputs).toEqual([]);
    expect(helper.transitions[0]?.effects).toEqual([]);
  });

  it("follows a call written with no arguments through an alias chain", async () => {
    writeQueryType("orders", ["a = Entity.new", "b = a", "c = b", "c.run"]);
    write("app/services/entity.rb", [
      "class Entity",
      "  def run",
      "    1",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    const helper = unitNamed(summaries, "run");
    expect(helper.kind).toBe("library");
    expect(helper.identity.exportPath).toEqual(["Entity", "run"]);

    const field = unitNamed(summaries, "Query.orders");
    expect(calls(field)).toEqual([["c.run", summaryIdentifier(helper)]]);
  });

  it("follows a no-argument call on the object a memoized method gives back", async () => {
    write("app/graphql/types/query_type.rb", [
      "class Types::QueryType < Types::BaseObject",
      "  field :orders, String, null: false",
      "",
      "  def orders(current_user)",
      "    consumer.consume",
      "  end",
      "",
      "  def consumer",
      "    @consumer ||= Consumer.new",
      "  end",
      "end",
    ]);
    write("app/services/consumer.rb", [
      "class Consumer",
      "  def consume",
      "    1",
      "  end",
      "end",
    ]);

    const summaries = await extract();
    const consume = unitNamed(summaries, "consume");
    const field = unitNamed(summaries, "Query.orders");
    expect(calls(field)).toContainEqual([
      "consumer.consume",
      summaryIdentifier(consume),
    ]);
  });

  it("reads a no-argument call on a receiver nothing settles as a property read", async () => {
    writeQueryType("orders", ["config.host"]);

    const summaries = await extract();
    const field = unitNamed(summaries, "Query.orders");
    expect(calls(field)).toEqual([]);
    expect(field.gaps.filter((gap) => gap.type === "unfollowedCall")).toEqual(
      [],
    );
  });

  it("says nothing about a no-argument call whose class declares no such method", async () => {
    writeQueryType("orders", ["entity = Entity.new", "entity.name"]);
    write("app/services/entity.rb", [
      "class Entity",
      "  attr_reader :name",
      "end",
    ]);

    const summaries = await extract();
    const field = unitNamed(summaries, "Query.orders");
    expect(calls(field)).toEqual([]);
    expect(field.gaps.filter((gap) => gap.type === "unfollowedCall")).toEqual(
      [],
    );
  });

  it("follows a no-argument call to a define_method with an inline block", async () => {
    writeQueryType("orders", ["entity = Entity.new", "entity.run"]);
    write("app/services/entity.rb", [
      "class Entity",
      "  define_method(:run) { 1 }",
      "end",
    ]);

    const summaries = await extract();
    expect(
      summaries
        .filter((summary) => summary.kind === "library")
        .map((summary) => summary.identity.exportPath),
    ).toEqual([["Entity", "run"]]);
    expect(unitNamed(summaries, "Query.orders").gaps).toEqual([]);
  });

  it("reports the gap a define_method stop gives a no-argument call when its body can't be read", async () => {
    writeQueryType("orders", ["entity = Entity.new", "entity.run"]);
    write("app/services/entity.rb", [
      "class Entity",
      "  define_method(:run, runner_proc)",
      "end",
    ]);

    const summaries = await extract();
    expect(summaries.filter((summary) => summary.kind === "library")).toEqual(
      [],
    );
    const field = unitNamed(summaries, "Query.orders");
    expect(field.gaps).toContainEqual(
      expect.objectContaining({
        type: "unfollowedCall",
        callee: "entity.run",
      }),
    );
  });

  it("skips a reopened block that declares no body when scanning for a resolver", async () => {
    write("app/graphql/types/query_type.rb", [
      "class Types::QueryType < Types::BaseObject",
      "  field :orders, String, null: false",
      "",
      "  def orders",
      "    current_user",
      "  end",
      "end",
      "",
      "# Reopened with nothing in it, ordinary Ruby.",
      "class Types::QueryType; end",
    ]);

    const summaries = await extract();
    expect(unitNamed(summaries, "Query.orders").kind).toBe("resolver");
  });
});

/**
 * Rails' own vocabulary for a controller and a model, the same values a
 * project's pack config would supply. `givesBack` is what ActiveRecord
 * declares, and none of those methods is written anywhere in the run.
 */
function railsWithModels(): RubyPack {
  return {
    name: "rails",
    protocol: "http",
    discovery: [
      controllerActionsPattern({
        root: path.join(tmpDir, "app", "controllers"),
        filters: [
          {
            name: "before_action",
            methodFrom: "argument",
            skippedBy: "skip_before_action",
            actionKeywords: { include: "only", exclude: "except" },
          },
        ],
      }),
    ],
    storage: [
      {
        baseClasses: ["ActiveRecord::Base"],
        writes: ["update", "save", "destroy"],
        reads: ["find", "where", "first"],
        givesBack: ["find", "where", "first"],
        byPrimaryKey: { methods: ["find"], column: "id" },
        storageSystem: "postgresql",
      },
    ],
    classBodies: [
      classBody({
        calls: {
          scope: definesMethod({ name: { at: 0 }, body: { at: 1 } }),
        },
      }),
    ],
  };
}

describe("a scope a model declares", () => {
  it("follows a call on the model into the scope's lambda, as a class method", async () => {
    write("app/models/application_record.rb", [
      "class ApplicationRecord < ActiveRecord::Base",
      "end",
    ]);
    write("app/models/account.rb", [
      "class Account < ApplicationRecord",
      "  scope :recent, ->(days) { where(created_at: days) }",
      "end",
    ]);
    writeThroughAccount("Account.recent(3)");

    const summaries = await extractRails();
    const scope = unitNamed(summaries, "recent");
    expect(callTo(unitNamed(summaries, "suspend"), "Account.recent")).toBe(
      summaryIdentifier(scope),
    );
    expect(scope.location.file).toBe("app/models/account.rb");
    expect(scope.identity.exportPath).toEqual(["Account", "recent"]);
  });

  it("follows a scope a concern's included block declares, on the class that includes it", async () => {
    write("app/models/application_record.rb", [
      "class ApplicationRecord < ActiveRecord::Base",
      "end",
    ]);
    write("app/models/concerns/reviewable.rb", [
      "module Reviewable",
      "  included do",
      "    scope :reviewed, -> { where.not(reviewed_at: nil) }",
      "  end",
      "end",
    ]);
    write("app/models/account.rb", [
      "class Account < ApplicationRecord",
      "  include Reviewable",
      "end",
    ]);
    writeThroughAccount("Account.reviewed");

    const { summaries } = await extractRubyProject({
      files: findRubyFiles(tmpDir),
      packs: [
        {
          ...railsWithModels(),
          bodyBlocks: [{ name: "included", moduleOnly: true }],
        },
      ],
      workspaceRoot: tmpDir,
    });
    expect(callTo(unitNamed(summaries, "suspend"), "Account.reviewed")).toBe(
      summaryIdentifier(unitNamed(summaries, "reviewed")),
    );
  });

  it("follows nothing for a scope call no pack declares", async () => {
    write("app/models/application_record.rb", [
      "class ApplicationRecord < ActiveRecord::Base",
      "end",
    ]);
    write("app/models/account.rb", [
      "class Account < ApplicationRecord",
      "  scope :recent, -> { where(created_at: 1) }",
      "end",
    ]);
    writeThroughAccount("Account.recent");

    const { summaries } = await extractRubyProject({
      files: findRubyFiles(tmpDir),
      packs: [{ ...railsWithModels(), classBodies: [] }],
      workspaceRoot: tmpDir,
    });
    expect(callTo(unitNamed(summaries, "suspend"), "Account.recent")).toBe(
      undefined,
    );
  });
});

async function extractRails(): Promise<BehavioralSummary[]> {
  const { summaries } = await extractRubyProject({
    files: findRubyFiles(tmpDir),
    packs: [railsWithModels()],
    workspaceRoot: tmpDir,
  });
  return summaries;
}

/** The three events this library's writes run. */
const MODEL_CALLBACKS = {
  eventOf: {
    save: ["create", "update"],
    update: ["update"],
    destroy: ["destroy"],
  },
};

/** A call a model registers a method under, and the events it covers unless `on:` narrows them. */
function registers(events: string[]) {
  return callback({
    methods: { from: 0 },
    events,
    narrowedBy: { keyword: "on" },
  });
}

const CALLBACK_BODY = classBody({
  calls: {
    before_save: registers(["create", "update"]),
    after_commit: registers(["create", "update", "destroy"]),
    after_destroy: registers(["destroy"]),
  },
});

async function extractRailsWithCallbacks(): Promise<BehavioralSummary[]> {
  const pack = railsWithModels();
  const [storage] = pack.storage ?? [];
  const { summaries } = await extractRubyProject({
    files: findRubyFiles(tmpDir),
    packs: [
      {
        ...pack,
        storage: [{ ...storage, callbacks: MODEL_CALLBACKS }],
        classBodies: [...(pack.classBodies ?? []), CALLBACK_BODY],
      },
    ] as RubyPack[],
    workspaceRoot: tmpDir,
  });
  return summaries;
}

/** A controller whose one action writes through `Account`. */
function writeThroughAccount(line: string): void {
  write("app/controllers/accounts_controller.rb", [
    "class AccountsController < ApplicationController",
    "  def suspend",
    `    ${line}`,
    "  end",
    "end",
  ]);
}

describe("the callbacks a write through a model runs", () => {
  it("puts each registered method on the body that did the write", async () => {
    write("app/models/application_record.rb", [
      "class ApplicationRecord < ActiveRecord::Base",
      "end",
    ]);
    write("app/models/account.rb", [
      "class Account < ApplicationRecord",
      "  before_save :normalize",
      "",
      "  def normalize",
      "    Audit.where(kind: 'normalize')",
      "  end",
      "end",
    ]);
    writeThroughAccount("Account.find(params[:id]).save");

    const summaries = await extractRailsWithCallbacks();
    const action = unitNamed(summaries, "suspend");
    expect(callTo(action, "normalize")).toBe(
      summaryIdentifier(unitNamed(summaries, "normalize")),
    );
  });

  /** Whether a write through this receiver runs the model's callback. */
  async function runsNormalize(line: string): Promise<boolean> {
    write("app/models/application_record.rb", [
      "class ApplicationRecord < ActiveRecord::Base",
      "end",
    ]);
    write("app/models/account.rb", [
      "class Account < ApplicationRecord",
      "  before_save :normalize",
      "",
      "  def normalize",
      "    Audit.where(kind: 'normalize')",
      "  end",
      "end",
    ]);
    writeThroughAccount(line);
    const summaries = await extractRailsWithCallbacks();
    return summaries.some(({ identity }) => identity.name === "normalize");
  }

  it.each([
    "a = Account.new; a",
    "@a = Account.new; @a",
    "(@user.account || Account.new)",
    "a = @user.account || Account.new; a",
  ])("runs them for %s", async (receiver) => {
    expect(await runsNormalize(`${receiver}.save`)).toBe(true);
  });

  // A call without arguments may be a property read, so the walk only asks
  // about it when the rules could settle its receiver. One with arguments
  // is always asked about, so the two tell whether that check is complete.
  it.each([
    "(@user ? Account.first : Account.new)",
    "a = @user ? Account.first : Account.new; a",
    "a = if @user then Account.first else Account.new end; a",
    "a = case @user when 1 then Account.first else Account.new end; a",
    "a = begin Account.new end; a",
    "(@user && Account.new)",
    "a = { one: Account.new }; a[:one]",
    "a = { one: Account.new }; a[params[:id]]",
    "a = [Account.new]; a[0]",
  ])("treats %s the same with and without arguments", async (receiver) => {
    const without = await runsNormalize(`${receiver}.save`);
    expect(await runsNormalize(`${receiver}.save(validate: false)`)).toBe(
      without,
    );
  });

  it("leaves one narrowed to another event off a write that does not cause it", async () => {
    write("app/models/application_record.rb", [
      "class ApplicationRecord < ActiveRecord::Base",
      "end",
    ]);
    write("app/models/account.rb", [
      "class Account < ApplicationRecord",
      "  after_commit :index_account, on: :create",
      "",
      "  def index_account",
      "    Audit.where(kind: 'index')",
      "  end",
      "end",
    ]);
    writeThroughAccount("Account.find(params[:id]).update(state: 1)");

    const summaries = await extractRailsWithCallbacks();
    expect(
      summaries.some((summary) => summary.identity.name === "index_account"),
    ).toBe(false);
  });

  it("narrows a registration to every event in its list", async () => {
    write("app/models/application_record.rb", [
      "class ApplicationRecord < ActiveRecord::Base",
      "end",
    ]);
    write("app/models/account.rb", [
      "class Account < ApplicationRecord",
      "  after_commit :rewrite_cache, on: %i(create update)",
      "  after_commit :expire_cache, on: [:destroy]",
      "",
      "  def rewrite_cache",
      "    Audit.where(kind: 'rewrite')",
      "  end",
      "",
      "  def expire_cache",
      "    Audit.where(kind: 'expire')",
      "  end",
      "end",
    ]);
    writeThroughAccount("Account.find(params[:id]).update(state: 1)");

    const summaries = await extractRailsWithCallbacks();
    expect(callTo(unitNamed(summaries, "suspend"), "rewrite_cache")).toBe(
      summaryIdentifier(unitNamed(summaries, "rewrite_cache")),
    );
    expect(
      summaries.some((summary) => summary.identity.name === "expire_cache"),
    ).toBe(false);
  });

  it("keeps every event when one in the list does not settle", async () => {
    write("app/models/application_record.rb", [
      "class ApplicationRecord < ActiveRecord::Base",
      "end",
    ]);
    write("app/models/account.rb", [
      "class Account < ApplicationRecord",
      "  after_commit :expire_cache, on: [:destroy, later_event]",
      "",
      "  def expire_cache",
      "    Audit.where(kind: 'expire')",
      "  end",
      "end",
    ]);
    writeThroughAccount("Account.find(params[:id]).update(state: 1)");

    const summaries = await extractRailsWithCallbacks();
    expect(callTo(unitNamed(summaries, "suspend"), "expire_cache")).toBe(
      summaryIdentifier(unitNamed(summaries, "expire_cache")),
    );
  });

  it("runs a callback a base class registered on every model below it", async () => {
    write("app/models/application_record.rb", [
      "class ApplicationRecord < ActiveRecord::Base",
      "  after_commit :audit_change",
      "",
      "  def audit_change",
      "    Audit.where(kind: 'change')",
      "  end",
      "end",
    ]);
    write("app/models/account.rb", [
      "class Account < ApplicationRecord",
      "end",
    ]);
    writeThroughAccount("Account.find(params[:id]).save");

    const summaries = await extractRailsWithCallbacks();
    expect(callTo(unitNamed(summaries, "suspend"), "audit_change")).toBe(
      summaryIdentifier(unitNamed(summaries, "audit_change")),
    );
  });

  it("says nothing about a read, which runs no callback", async () => {
    write("app/models/application_record.rb", [
      "class ApplicationRecord < ActiveRecord::Base",
      "end",
    ]);
    write("app/models/account.rb", [
      "class Account < ApplicationRecord",
      "  before_save :normalize",
      "",
      "  def normalize",
      "    Audit.where(kind: 'normalize')",
      "  end",
      "end",
    ]);
    writeThroughAccount("Account.find(params[:id])");

    const summaries = await extractRailsWithCallbacks();
    expect(
      summaries.some((summary) => summary.identity.name === "normalize"),
    ).toBe(false);
  });

  it("says nothing about a callback written as a block, which names no method", async () => {
    write("app/models/application_record.rb", [
      "class ApplicationRecord < ActiveRecord::Base",
      "end",
    ]);
    write("app/models/account.rb", [
      "class Account < ApplicationRecord",
      "  after_commit do",
      "    Audit.where(kind: 'commit')",
      "  end",
      "end",
    ]);
    writeThroughAccount("Account.find(params[:id]).save");

    const summaries = await extractRailsWithCallbacks();
    expect(summaries.filter((summary) => summary.kind === "library")).toEqual(
      [],
    );
  });

  it("says nothing when the pack declares no callbacks at all", async () => {
    write("app/models/application_record.rb", [
      "class ApplicationRecord < ActiveRecord::Base",
      "end",
    ]);
    write("app/models/account.rb", [
      "class Account < ApplicationRecord",
      "  before_save :normalize",
      "",
      "  def normalize",
      "    Audit.where(kind: 'normalize')",
      "  end",
      "end",
    ]);
    writeThroughAccount("Account.find(params[:id]).save");

    const summaries = await extractRails();
    expect(
      summaries.some((summary) => summary.identity.name === "normalize"),
    ).toBe(false);
  });
});

/** `Account`, whose ancestry reaches the library base two classes up, with one method of its own. */
function writeAccountModel(): void {
  write("app/models/application_record.rb", [
    "class ApplicationRecord < ActiveRecord::Base",
    "end",
  ]);
  write("app/models/account.rb", [
    "class Account < ApplicationRecord",
    "  def suspend_account(reason)",
    "    update(suspended: true, reason: reason)",
    "  end",
    "end",
  ]);
}

/** The database work a summary reports, as what each access says it did. */
function storageAccessesOf(
  summary: BehavioralSummary,
): Array<Record<string, unknown>> {
  return summary.transitions.flatMap((transition) =>
    transition.effects.flatMap((effect) =>
      effect.type === "interaction" &&
      effect.interaction.class === "storage-access"
        ? [
            {
              kind: effect.interaction.kind,
              operation: effect.interaction.operation,
              ...(effect.interaction.selector === undefined
                ? {}
                : { selector: effect.interaction.selector }),
            },
          ]
        : [],
    ),
  );
}

/** The call an action makes, and the summary it was linked to. */
function callTo(
  summary: BehavioralSummary,
  callee: string,
): string | undefined {
  return calls(summary).find(([name]) => name === callee)?.[1];
}

/** A loader that runs the read in `fetch` on the source class it is picked with. */
const BATCH_LOADER = {
  loader: "dataloader",
  pick: "with",
  reads: ["load", "load_all"],
  shortcuts: ["dataload_record"],
  source: { at: 0, method: "fetch" },
};

async function extractWithLoader(
  loader: unknown = BATCH_LOADER,
): Promise<BehavioralSummary[]> {
  const pack = graphqlRubyTestPack({
    root: path.join(tmpDir, "app", "graphql"),
  }) as RubyPack;
  const { summaries } = await extractRubyProject({
    files: findRubyFiles(tmpDir),
    packs: [{ ...pack, loaders: [loader] } as RubyPack],
    workspaceRoot: tmpDir,
  });
  return summaries;
}

/** A source class whose `fetch` reads through a method of its own. */
function writeCampaignSource(): void {
  write("app/graphql/sources/campaign_source.rb", [
    "class Sources::CampaignSource < GraphQL::Dataloader::Source",
    "  def fetch(ids)",
    "    active_for(ids)",
    "  end",
    "",
    "  def active_for(ids)",
    "    Campaign.where(id: ids)",
    "  end",
    "end",
  ]);
}

describe("a read a loader takes off the caller", () => {
  it("reaches the method the library runs on the picked source", async () => {
    writeQueryType("campaigns", [
      "dataloader.with(Sources::CampaignSource, Campaign).load(current_user)",
    ]);
    writeCampaignSource();

    const summaries = await extractWithLoader();
    const fetch = unitNamed(summaries, "fetch");
    expect(fetch.kind).toBe("library");
    expect(
      callTo(
        unitNamed(summaries, "Query.campaigns"),
        "dataloader.with(Sources::CampaignSource, Campaign).load",
      ),
    ).toBe(summaryIdentifier(fetch));
  });

  it("carries on into what that method itself calls", async () => {
    writeQueryType("campaigns", [
      "dataloader.with(Sources::CampaignSource, Campaign).load(current_user)",
    ]);
    writeCampaignSource();

    const summaries = await extractWithLoader();
    expect(callTo(unitNamed(summaries, "fetch"), "active_for")).toBe(
      summaryIdentifier(unitNamed(summaries, "active_for")),
    );
  });

  it("reaches nothing through a loader whose pack says no source", async () => {
    writeQueryType("campaigns", [
      "dataloader.with(Sources::CampaignSource, Campaign).load(current_user)",
    ]);
    writeCampaignSource();

    const { source: _dropped, ...noSource } = BATCH_LOADER;
    const summaries = await extractWithLoader(noSource);
    expect(summaries.some((summary) => summary.identity.name === "fetch")).toBe(
      false,
    );
  });

  it("reaches nothing when the source class is not one this run defines", async () => {
    writeQueryType("campaigns", [
      "dataloader.with(Sources::Absent, Campaign).load(current_user)",
    ]);
    writeCampaignSource();

    const summaries = await extractWithLoader();
    expect(
      callTo(
        unitNamed(summaries, "Query.campaigns"),
        "dataloader.with(Sources::Absent, Campaign).load",
      ),
    ).toBeUndefined();
  });
});

describe("a call on what an ActiveRecord finder gave back", () => {
  it("follows a method read off an instance variable a before_action set", async () => {
    writeAccountModel();
    write("app/controllers/accounts_controller.rb", [
      "class AccountsController < ApplicationController",
      "  before_action :set_account",
      "",
      "  def suspend",
      "    @account.suspend_account(params[:reason])",
      "  end",
      "",
      "  def set_account",
      "    @account = Account.find(params[:id])",
      "  end",
      "end",
    ]);

    const summaries = await extractRails();
    const model = summaries.find(
      (summary) => summary.location.file === "app/models/account.rb",
    );
    expect(model?.identity.exportPath).toEqual(["Account", "suspend_account"]);
    const action = summaries.find(
      (summary) => summary.identity.exportPath?.[1] === "suspend",
    );
    expect(
      callTo(action as BehavioralSummary, "@account.suspend_account"),
    ).toBe(summaryIdentifier(model as BehavioralSummary));
  });

  it("follows a method read off a local a relation chain narrowed to one", async () => {
    writeAccountModel();
    write("app/controllers/accounts_controller.rb", [
      "class AccountsController < ApplicationController",
      "  def suspend",
      "    account = Account.where(handle: params[:handle]).first",
      "    account.suspend_account(params[:reason])",
      "  end",
      "end",
    ]);

    const summaries = await extractRails();
    const model = summaries.find(
      (summary) => summary.location.file === "app/models/account.rb",
    );
    expect(model?.identity.exportPath).toEqual(["Account", "suspend_account"]);
    const action = summaries.find(
      (summary) => summary.identity.exportPath?.[0] === "AccountsController",
    );
    expect(callTo(action as BehavioralSummary, "account.suspend_account")).toBe(
      summaryIdentifier(model as BehavioralSummary),
    );
  });

  it("says nothing about the receiver when the pack declares no such method", async () => {
    writeAccountModel();
    write("app/controllers/accounts_controller.rb", [
      "class AccountsController < ApplicationController",
      "  def suspend",
      "    account = Account.sample(params[:handle])",
      "    account.suspend_account(params[:reason])",
      "  end",
      "end",
    ]);

    const summaries = await extractRails();
    const action = summaries.find(
      (summary) => summary.identity.exportPath?.[0] === "AccountsController",
    );
    expect(
      callTo(action as BehavioralSummary, "account.suspend_account"),
    ).toBeUndefined();
  });

  it("follows a class method the project declares rather than calling it database work", async () => {
    write("app/models/application_record.rb", [
      "class ApplicationRecord < ActiveRecord::Base",
      "end",
    ]);
    write("app/models/account.rb", [
      "class Account < ApplicationRecord",
      "  def self.suspend_all(reason)",
      "    where(reason: reason).first",
      "  end",
      "end",
    ]);
    write("app/controllers/accounts_controller.rb", [
      "class AccountsController < ApplicationController",
      "  def suspend",
      "    Account.suspend_all(params[:reason])",
      "  end",
      "end",
    ]);

    const summaries = await extractRails();
    const model = summaries.find(
      (summary) => summary.location.file === "app/models/account.rb",
    );
    const action = summaries.find(
      (summary) => summary.identity.exportPath?.[0] === "AccountsController",
    );
    expect(storageAccessesOf(action as BehavioralSummary)).toEqual([]);
    expect(callTo(action as BehavioralSummary, "Account.suspend_all")).toBe(
      summaryIdentifier(model as BehavioralSummary),
    );
  });

  it("reports no gap for the finder it recorded as a read", async () => {
    writeAccountModel();
    write("app/controllers/accounts_controller.rb", [
      "class AccountsController < ApplicationController",
      "  def show",
      "    Account.find(params[:id])",
      "  end",
      "end",
    ]);

    const summaries = await extractRails();
    const action = summaries.find(
      (summary) => summary.identity.exportPath?.[1] === "show",
    ) as BehavioralSummary;

    expect(storageAccessesOf(action)).toEqual([
      { kind: "read", operation: "find", selector: ["id"] },
    ]);
    expect(action.gaps.filter((gap) => gap.type === "unfollowedCall")).toEqual(
      [],
    );
  });
});

/** The methods a job's entry script calls, written outside every class. */
function writeJobMethods(): void {
  write("app/sync.rb", [
    "def run_report",
    "  Account.where(state: 'stale').first",
    "end",
    "",
    "def build_pool(settings)",
    "  Account.find(settings)",
    "end",
  ]);
}

/** A class whose instance method and class method both read the database. */
function writeReportJob(): void {
  write("app/report_job.rb", [
    "class ReportJob",
    "  def run",
    "    Account.where(state: 'open').first",
    "  end",
    "",
    "  def self.run_nightly",
    "    Account.where(state: 'nightly').first",
    "  end",
    "end",
  ]);
}

/** The module-init unit for a file, which is what the walk scans a file's load-time statements as. */
function moduleInitOf(
  summaries: BehavioralSummary[],
  file: string,
): BehavioralSummary {
  const found = summaries.find(
    (summary) =>
      summary.kind === "module-init" && summary.location.file === file,
  );
  if (found === undefined) {
    throw new Error(`no module-init unit for ${file}`);
  }
  return found;
}

describe("what a file calls when it loads", () => {
  it("reaches a top-level method a bare call at module scope runs", async () => {
    writeAccountModel();
    writeJobMethods();
    write("bin/run_sync.rb", ["run_report"]);

    const summaries = await extractRails();
    const reached = unitNamed(summaries, "run_report");
    expect(reached.kind).toBe("library");
    expect(storageAccessesOf(reached)).toEqual([
      { kind: "read", operation: "first", selector: ["state"] },
    ]);
    expect(
      callTo(moduleInitOf(summaries, "bin/run_sync.rb"), "run_report"),
    ).toBe(summaryIdentifier(reached));
  });

  it.each([
    ["RSpec's describe", ["RSpec.describe Account do"]],
    ["Class.new", ["Reporter = Class.new do"]],
    ["a loop", ["[1, 2].each do |n|"]],
  ])(
    "leaves a bare call unlinked to a def inside a block of %s",
    async (_label, opening) => {
      writeAccountModel();
      write("spec/sync_spec.rb", [
        ...opening,
        "  def run_report",
        "    Account.where(state: 'stale').first",
        "  end",
        "end",
      ]);
      write("bin/run_sync.rb", ["run_report"]);

      const summaries = await extractRails();
      const linked = summaries
        .flatMap(calls)
        .filter(([callee, to]) => callee === "run_report" && to !== undefined);
      expect(linked).toEqual([]);
    },
  );

  it("reaches a def under a top-level if, which runs with the file's own self", async () => {
    writeAccountModel();
    write("app/sync.rb", [
      "if ENV['SYNC']",
      "  def run_report",
      "    Account.where(state: 'stale').first",
      "  end",
      "end",
    ]);
    write("bin/run_sync.rb", ["run_report"]);

    const summaries = await extractRails();
    expect(
      callTo(moduleInitOf(summaries, "bin/run_sync.rb"), "run_report"),
    ).toBe(summaryIdentifier(unitNamed(summaries, "run_report")));
  });

  it("reaches a method run on an instance module scope constructed", async () => {
    writeAccountModel();
    writeReportJob();
    write("bin/run_sync.rb", ["ReportJob.new.run"]);

    const summaries = await extractRails();
    const reached = unitNamed(summaries, "run");
    expect(reached.identity.exportPath).toEqual(["ReportJob", "run"]);
    expect(
      callTo(moduleInitOf(summaries, "bin/run_sync.rb"), "ReportJob.new.run"),
    ).toBe(summaryIdentifier(reached));
  });

  it("reaches a class method module scope calls on the constant", async () => {
    writeAccountModel();
    writeReportJob();
    write("bin/run_sync.rb", ["ReportJob.run_nightly"]);

    const summaries = await extractRails();
    const reached = unitNamed(summaries, "run_nightly");
    expect(
      callTo(
        moduleInitOf(summaries, "bin/run_sync.rb"),
        "ReportJob.run_nightly",
      ),
    ).toBe(summaryIdentifier(reached));
  });

  it("reaches a call written under the guard a script runs itself with", async () => {
    writeAccountModel();
    writeJobMethods();
    write("bin/run_sync.rb", ["if __FILE__ == $0", "  run_report", "end"]);

    const summaries = await extractRails();
    expect(
      callTo(moduleInitOf(summaries, "bin/run_sync.rb"), "run_report"),
    ).toBe(summaryIdentifier(unitNamed(summaries, "run_report")));
  });

  it("reaches a call written as the value a module-scope name is bound to", async () => {
    writeAccountModel();
    writeJobMethods();
    write("bin/run_sync.rb", ["pool = build_pool(1)", "run_report"]);

    const summaries = await extractRails();
    const init = moduleInitOf(summaries, "bin/run_sync.rb");
    expect(callTo(init, "build_pool")).toBe(
      summaryIdentifier(unitNamed(summaries, "build_pool")),
    );
  });

  it("leaves out a call written inside a method the file only declares", async () => {
    writeAccountModel();
    write("bin/run_sync.rb", ["def never_run", "  Account.find(1)", "end"]);

    const summaries = await extractRails();
    expect(summaries.some((s) => s.identity.name === "never_run")).toBe(false);
    expect(summaries.some((s) => s.location.file === "bin/run_sync.rb")).toBe(
      false,
    );
  });

  it("lists a call written in a block, whose library decides whether to run it, as one it did not follow", async () => {
    writeAccountModel();
    writeJobMethods();
    write("bin/run_sync.rb", ["schedule :nightly do", "  run_report", "end"]);

    const summaries = await extractRails();
    const entry = moduleInitOf(summaries, "bin/run_sync.rb");
    expect(summaries.some((s) => s.identity.name === "run_report")).toBe(false);
    expect(calls(entry).some(([name]) => name === "run_report")).toBe(false);
    expect(entry.gaps).toEqual([
      expect.objectContaining({
        type: "unfollowedCall",
        callee: "run_report",
      }),
    ]);
  });

  it("follows a call written in a block Ruby runs in place", async () => {
    writeAccountModel();
    writeJobMethods();
    write("bin/run_sync.rb", [
      "%w[eu us].each do |region|",
      "  run_report",
      "end",
    ]);

    const summaries = await extractRails();
    const entry = moduleInitOf(summaries, "bin/run_sync.rb");
    const reached = summaries.find((s) => s.identity.name === "run_report");
    expect(reached).toBeDefined();
    expect(callTo(entry, "run_report")).toBe(
      summaryIdentifier(reached as BehavioralSummary),
    );
    expect(entry.gaps).toEqual([]);
  });

  it("gives an action one summary when module scope calls it as well", async () => {
    writeAccountModel();
    write("app/controllers/accounts_controller.rb", [
      "class AccountsController < ApplicationController",
      "  def refresh",
      "    Account.where(state: 'stale').first",
      "  end",
      "end",
    ]);
    write("bin/run_sync.rb", ["AccountsController.new.refresh"]);

    const summaries = await extractRails();
    const named = summaries.filter((s) => s.identity.name === "refresh");
    expect(named).toHaveLength(1);
    expect(named[0]?.kind).toBe("handler");
    expect(
      callTo(
        moduleInitOf(summaries, "bin/run_sync.rb"),
        "AccountsController.new.refresh",
      ),
    ).toBe(summaryIdentifier(named[0] as BehavioralSummary));
  });

  it("reports no load-time unit for a file whose module scope does nothing", async () => {
    writeAccountModel();
    writeJobMethods();

    const summaries = await extractRails();
    expect(summaries.some((s) => s.kind === "module-init")).toBe(false);
  });
});

describe("a call on what a method called on self gave back", () => {
  /** A base class whose `finish` calls a method on what `ledger` returns, and two subclasses that each return their own ledger. */
  function writeJobs(): void {
    write("app/graphql/types/query_type.rb", [
      "class Types::QueryType < Types::BaseObject",
      "  field :create_job, String, null: false",
      "  field :any_job, String, null: false",
      "",
      "  def create_job(current_user)",
      "    CreateJob.new.finish",
      "  end",
      "",
      "  def any_job(current_user)",
      "    BaseJob.new.finish",
      "  end",
      "end",
    ]);
    write("app/jobs/base_job.rb", [
      "class BaseJob",
      "  def finish",
      "    ledger.post!",
      "  end",
      "end",
    ]);
    for (const kind of ["Create", "Void"]) {
      write(`app/jobs/${kind.toLowerCase()}_job.rb`, [
        `class ${kind}Job < BaseJob`,
        "  def ledger",
        `    ${kind}Ledger.new`,
        "  end",
        "end",
      ]);
      write(`app/ledgers/${kind.toLowerCase()}_ledger.rb`, [
        `class ${kind}Ledger`,
        "  def post!",
        "    puts 'posted'",
        "  end",
        "end",
      ]);
    }
  }

  function finishOn(
    summaries: BehavioralSummary[],
    receiverClass: string | undefined,
  ): BehavioralSummary | undefined {
    return summaries.find(
      (summary) =>
        summary.identity.name === "finish" &&
        summary.receiverClass?.name === receiverClass,
    );
  }

  it("reads the method the subclass's own lookup finds, on the subclass the method runs on", async () => {
    writeJobs();

    const summaries = await extract();
    const posted = summaries.find(
      (summary) =>
        summary.identity.name === "post!" &&
        summary.location.file === "app/ledgers/create_ledger.rb",
    );
    const onCreate = finishOn(summaries, "CreateJob");
    expect(onCreate).toBeDefined();
    expect(calls(onCreate as BehavioralSummary)).toContainEqual([
      "ledger.post!",
      summaryIdentifier(posted as BehavioralSummary),
    ]);
    expect(onCreate?.gaps).toEqual([]);
  });

  it("reads the call in the base class's own summary against the base class, which declares no ledger", async () => {
    writeJobs();

    const summaries = await extract();
    const own = finishOn(summaries, undefined);
    expect(calls(own as BehavioralSummary)).toEqual([]);
    expect(own?.gaps).toEqual([]);
  });

  /** A class whose `fetch` calls `perform` on what `new_request` returns, with `new_request` declared one way or the other as the file loads, the other way as `other`. */
  function writeFetching(other: string[]): void {
    write("app/lib/fetching.rb", [
      "class Fetching",
      "  def fetch(uri)",
      "    new_request(uri).perform",
      "  end",
      "",
      "  if ENV['SIGNED']",
      "    def new_request(uri)",
      ...other.map((line) => `      ${line}`),
      "    end",
      "  else",
      "    def new_request(uri)",
      "      Request.new(:get, uri).tap do |request|",
      "        request.add_headers('Accept' => 'json')",
      "      end",
      "    end",
      "  end",
      "end",
    ]);
    write("app/lib/request.rb", [
      "class Request",
      "  def initialize(verb, uri)",
      "    @verb = verb",
      "  end",
      "",
      "  def add_headers(headers)",
      "    puts headers",
      "  end",
      "",
      "  def perform",
      "    puts @verb",
      "  end",
      "end",
    ]);
    writeQueryType("page", ["Fetching.new.fetch('/home')"]);
  }

  it("follows a call on what every method the call may run returns as one of the same class", async () => {
    writeFetching([
      "Request.new(:post, uri).tap do |request|",
      "  request.add_headers('Signed' => 'yes')",
      "end",
    ]);

    const summaries = await extract();
    const performed = unitNamed(summaries, "perform");
    const fetched = unitNamed(summaries, "fetch");
    expect(calls(fetched)).toContainEqual([
      "new_request(uri).perform",
      summaryIdentifier(performed),
    ]);
    expect(fetched.gaps).toEqual([]);
  });

  it("stops at a call on what the methods the call may run return when one of them returns what it was passed", async () => {
    writeFetching(["uri"]);

    const summaries = await extract();
    const fetched = unitNamed(summaries, "fetch");
    expect(fetched.gaps.map((gap) => [gap.callee, gap.description])).toEqual([
      [
        "new_request(uri).perform",
        expect.stringContaining("more than one possible source"),
      ],
    ]);
  });

  it("reads nothing off a call on self the subclass answers with an attribute", async () => {
    writeJobs();
    write("app/jobs/refund_job.rb", [
      "class RefundJob < BaseJob",
      "  attr_accessor :ledger",
      "end",
    ]);
    writeQueryType("refund_job", ["RefundJob.new.finish"]);

    const summaries = await extract();
    // With nothing to tell it from the base class's own walk, RefundJob
    // keeps no summary of its own.
    const onRefund =
      finishOn(summaries, "RefundJob") ?? finishOn(summaries, undefined);
    expect(calls(onRefund as BehavioralSummary)).toEqual([]);
    expect(onRefund?.gaps).toEqual([]);
  });

  /**
   * `finish` written in `owner` as `ledger.post!` and then `call`, run on
   * CreateJob, whose `ledger` the base can't see. CreateJob's own lines
   * are `declared`, and it extends or includes `owner` as `relation` says.
   */
  function writeFinishing(
    owner: string[],
    call: string,
    relation: string,
    declared: string[],
  ): void {
    write("app/jobs/finishing.rb", [
      ...owner,
      "  def finish",
      "    ledger.post!",
      `    ${call}`,
      "  end",
      "end",
    ]);
    write("app/jobs/create_job.rb", [
      `class CreateJob${relation.startsWith("<") ? ` ${relation}` : ""}`,
      ...(relation.startsWith("include") ? [`  ${relation}`] : []),
      ...declared.map((line) => `  ${line}`),
      "  def ledger",
      "    CreateLedger.new",
      "  end",
      "end",
    ]);
    write("app/ledgers/create_ledger.rb", [
      "class CreateLedger",
      "  def post!",
      "    puts 'posted'",
      "  end",
      "end",
    ]);
    writeQueryType("create_job", ["CreateJob.new.finish"]);
  }

  /** The gaps `finish` records for `callee` run on CreateJob, which keeps a summary since it links `ledger.post!`, and on its own class. */
  function gapsFor(
    summaries: BehavioralSummary[],
    callee: string,
  ): { onCreate: string[]; own: string[] } {
    const onCreate = finishOn(summaries, "CreateJob");
    expect(calls(onCreate as BehavioralSummary)).toContainEqual([
      "ledger.post!",
      summaryIdentifier(unitNamed(summaries, "post!")),
    ]);
    const described = (summary: BehavioralSummary | undefined) =>
      (summary?.gaps ?? [])
        .filter((gap) => gap.callee === callee)
        .map((gap) => gap.description ?? "");
    return {
      onCreate: described(onCreate),
      own: described(finishOn(summaries, undefined)),
    };
  }

  it("reads a call on what a library method returned as its own class does, on a subclass", async () => {
    writeFinishing(
      ["class BaseJob < ActiveJob::Base"],
      "client.publish('done')",
      "< BaseJob",
      [],
    );

    const gaps = gapsFor(await extract(), "client.publish");
    expect(gaps.onCreate).toEqual(gaps.own);
  });

  it("reads a call on what a method no class declares returned as its mixin does, on a class that includes it", async () => {
    writeFinishing(
      ["module Finishing"],
      "redis.publish('done')",
      "include Finishing",
      [],
    );

    const gaps = gapsFor(await extract(), "redis.publish");
    expect(gaps.onCreate).toEqual(gaps.own);
  });

  it("reads a call on what an association the pack declares returned as the rules do, on a class that includes the mixin", async () => {
    write("app/models/application_record.rb", [
      "class ApplicationRecord < ActiveRecord::Base",
      "end",
    ]);
    write("app/models/entry.rb", ["class Entry < ApplicationRecord", "end"]);
    writeFinishing(
      ["module Finishing"],
      "entries.pluck(:id)",
      "< ApplicationRecord",
      ["include Finishing", "has_many :entries"],
    );

    const { summaries } = await extractRubyProject({
      files: findRubyFiles(tmpDir),
      packs: [
        {
          ...(graphqlRubyTestPack({
            root: path.join(tmpDir, "app", "graphql"),
          }) as RubyPack),
          classBodies: [
            classBody({
              calls: {
                has_many: association({
                  name: { at: 0 },
                  target: { keyword: "class_name" },
                  plural: true,
                }),
              },
            }),
          ],
        },
      ],
      workspaceRoot: tmpDir,
    });
    const gaps = gapsFor(summaries, "entries.pluck");
    expect(gaps.onCreate).toEqual(gaps.own);
  });

  it("reads a call on what an attribute the subclass declares returned as its own class does", async () => {
    writeFinishing(["class BaseJob"], "notifier.publish('done')", "< BaseJob", [
      "attr_accessor :notifier",
    ]);

    const gaps = gapsFor(await extract(), "notifier.publish");
    expect(gaps.onCreate).toEqual(gaps.own);
  });
});
