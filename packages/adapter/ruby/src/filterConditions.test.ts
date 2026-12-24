/**
 * What `if:` and `unless:` on a filter come to for the actions `a`, `b`
 * and `c`. An action is listed when the filter can run for it, with the
 * tests a request has to pass in brackets and a `?` when suss can't tell
 * whether it runs. Every case that runs was compared with a Rails 8.1.3
 * app written the same way.
 */

import { describe, expect, it } from "vitest";

import { chainIn } from "./__fixtures__/filterChain.js";

type Cases = ReadonlyArray<
  readonly [name: string, body: string, chain: string]
>;

/** The one filter the body declares, read in a controller that has the methods the cases test, with what `beside` declares outside of it. */
async function loadIn(body: string, beside = ""): Promise<string[]> {
  return chainIn(`${beside}
class ApplicationController < ActionController::Base
  def signed_in? = session[:user].present?
  def is_a? = action_name == "a"
  def is_a = params[:action] == "a"
  def load = head(:locked)
end
class OrdersController < ApplicationController
  ${body}
end
`);
}

function check(cases: Cases): void {
  for (const [name, body, chain] of cases) {
    it(`reads ${name}`, async () => {
      expect(await loadIn(body)).toEqual(chain === "" ? ["load"] : [chain]);
    });
  }
}

describe("the ways to write a condition", () => {
  check([
    [
      "a symbol",
      "before_action :load, if: :signed_in?",
      "load a[signed_in?] b[signed_in?] c[signed_in?]",
    ],
    [
      "a symbol that has to be false",
      "before_action :load, only: :a, unless: :signed_in?",
      "load a[!(signed_in?)]",
    ],
    [
      "a symbol for a plain method",
      "before_action :load, only: :a, if: :current_user",
      "load a[current_user]",
    ],
    [
      "both keywords",
      "before_action :load, only: :a, if: :signed_in?, unless: :local?",
      "load a[signed_in? && !(local?)]",
    ],
    [
      "a list, where every one has to hold",
      "before_action :load, only: :a, if: [:signed_in?, -> { local? }]",
      "load a[signed_in? && local?]",
    ],
    [
      "a list of symbols that all have to be false",
      "before_action :load, only: :a, unless: %i[signed_in? local?]",
      "load a[!(signed_in?) && !(local?)]",
    ],
    [
      "a lambda",
      "before_action :load, only: :a, if: -> { signed_in? && local? }",
      "load a[signed_in? && local?]",
    ],
    [
      "a lambda that takes the controller",
      "before_action :load, only: :a, if: ->(c) { c.signed_in? }",
      "load a[signed_in?]",
    ],
    [
      "a lambda that uses `it`",
      "before_action :load, only: :a, if: -> { it.signed_in? }",
      "load a[signed_in?]",
    ],
    [
      "a proc",
      "before_action :load, only: :a, if: proc { signed_in? }",
      "load a[signed_in?]",
    ],
    [
      "a proc that takes the controller",
      "before_action :load, only: :a, unless: Proc.new { |c| c.signed_in? }",
      "load a[!signed_in?]",
    ],
    [
      "a lambda a class method is passed",
      "def self.guard(test) = before_action(:load, only: :a, if: test)\n  guard -> { signed_in? }",
      "load a[signed_in?]",
    ],
    [
      "a lambda of several statements",
      "before_action :load, only: :a, if: -> do\n    user = current_user\n    user.admin?\n  end",
      "load a[user = current_user; user.admin?]",
    ],
    [
      "a string",
      'before_action :load, only: :a, if: "signed_in?"',
      "load a[signed_in?]",
    ],
    [
      "the request, as a filter's own code reads it",
      "before_action :load, only: :a, if: -> { request.format.json? }",
      "load a[request.format.json?]",
    ],
    [
      "the request through the controller",
      "before_action :load, only: :a, if: ->(c) { c.request.format.json? }",
      "load a[request.format.json?]",
    ],
    [
      "a method of the controller that a lambda takes",
      "before_action :load, only: :a, if: ->(c) { c.current_user }",
      "load a[current_user]",
    ],
    [
      "a constant with a list that has a lambda in it",
      "CHECKS = [:signed_in?, -> { local? }]\n  before_action :load, only: :a, if: CHECKS",
      "load a[signed_in? && local?]",
    ],
    ["nothing, for nil", "before_action :load, if: nil", "load a b c"],
    [
      "an object that suss can't look into",
      "before_action :load, only: :a, if: Settings.check",
      "load a?",
    ],
    [
      "a method object",
      "before_action :load, only: :a, if: method(:signed_in?)",
      "load a?",
    ],
    [
      "options that aren't read",
      "before_action :load, only: :a, **Settings.options",
      "load a?",
    ],
    [
      "a list that is partly read",
      "before_action :load, only: :a, if: [:signed_in?, Settings.check]",
      "load a?[signed_in?]",
    ],
  ]);
});

describe("a condition on the action's own name", () => {
  check([
    [
      "an equality",
      'before_action :load, unless: -> { action_name == "a" }',
      "load b c",
    ],
    [
      "the name in the params",
      'before_action :load, if: -> { params[:action] == "a" }',
      "load a",
    ],
    [
      "the name through the controller",
      'before_action :load, if: ->(c) { c.action_name == "a" }',
      "load a",
    ],
    [
      "a list of names",
      "before_action :load, if: -> { %w[a b].include?(action_name) }",
      "load a b",
    ],
    [
      "the name as a symbol",
      "before_action :load, if: -> { %i[a b].include?(action_name.to_sym) }",
      "load a b",
    ],
    [
      "a constant with a list of names",
      "NAMES = %w[a b]\n  before_action :load, if: -> { NAMES.include?(action_name) }",
      "load a b",
    ],
    [
      "the name in the params as a symbol",
      "before_action :load, if: -> { params[:action].to_sym == :a }",
      "load a",
    ],
    ["a method that tests it", "before_action :load, if: :is_a?", "load a"],
    [
      "a method that tests the params",
      "before_action :load, unless: :is_a",
      "load b c",
    ],
    [
      "a test beside another",
      'before_action :load, if: -> { action_name != "a" && signed_in? }',
      "load b[signed_in?] c[signed_in?]",
    ],
    [
      "a test that is enough for one action",
      'before_action :load, if: -> { action_name == "a" || signed_in? }',
      "load a b[signed_in?] c[signed_in?]",
    ],
  ]);

  it("leaves a string compared with a symbol to the request, since Ruby never takes them for equal", async () => {
    expect(
      await loadIn("before_action :load, if: -> { action_name == :a }"),
    ).toEqual([
      "load a[action_name === :a] b[action_name === :a] c[action_name === :a]",
    ]);
    expect(
      await loadIn(
        "before_action :load, only: :a, if: -> { %i[a b].include?(action_name) }",
      ),
    ).toEqual(['load a[action_name === "a" || action_name === "b"]']);
  });

  describe("beside a constant", () => {
    const visitor = `
class Visitor
  ROLES = %i[guest member]
  def self.current = new(role: :guest)
  def self.staff? = Visitor.current.staff?
end
`;

    it("reads a call on one of the project's classes", async () => {
      expect(
        await loadIn(
          "before_action :load, only: :a, unless: -> { Visitor.current }",
          visitor,
        ),
      ).toEqual(["load a[!(Visitor.current)]"]);
    });

    it("settles the test of the action's name, whatever text the class has in it", async () => {
      expect(
        await loadIn(
          'before_action :load, if: -> { action_name == "a" && Visitor.staff? }',
          visitor,
        ),
      ).toEqual(["load a[Visitor.staff?]"]);
    });

    it.each([
      ["itself", 'PAGES = PAGES + ["a"]'],
      ["one that is written with it", 'PAGES = MORE + ["a"]\nMORE = [*PAGES]'],
    ])("comes to an end for a constant written with %s", async (_, pages) => {
      expect(
        await loadIn(
          "before_action :load, only: :a, if: -> { PAGES.include?(action_name) }",
          pages,
        ),
      ).toEqual(["load a[PAGES.include?(action_name)]"]);
    });

    it.each([
      ["itself", "CHECKS = [CHECKS, :signed_in?]"],
      ["one that has it", "CHECKS = [MORE, :signed_in?]\nMORE = [CHECKS]"],
    ])(
      "reads what it can of a list of conditions with %s in it",
      async (_, checks) => {
        expect(
          await loadIn("before_action :load, only: :a, if: CHECKS", checks),
        ).toEqual(["load a?[signed_in?]"]);
      },
    );
  });
});

describe("a condition on a skip", () => {
  check([
    [
      "the filter's condition and the opposite of the skip's",
      "before_action :load, only: :a, if: :signed_in?\n  skip_before_action :load, unless: :federated?",
      "load a[signed_in? && federated?]",
    ],
    [
      "a skip for some requests",
      "before_action :load, only: :a\n  skip_before_action :load, if: -> { request.format.rss? }",
      "load a[!request.format.rss?]",
    ],
    [
      "a skip for one action, and for some requests to the others",
      "before_action :load\n  skip_before_action :load, only: :a, unless: :federated?",
      "load b[federated?] c[federated?]",
    ],
    [
      "a skip for all but one action, and for some requests to it",
      "before_action :load\n  skip_before_action :load, except: :a, if: :federated?",
      "load a[!(federated?)]",
    ],
    [
      "two skips",
      "before_action :load, only: :a\n  skip_before_action :load, if: :local?\n  skip_before_action :load, if: :federated?",
      "load a[!(local?) && !(federated?)]",
    ],
    [
      "a skip that tests the action's name",
      'before_action :load\n  skip_before_action :load, if: -> { action_name == "a" }',
      "load b c",
    ],
    [
      "a skip with nil for its condition, which leaves the filter in place",
      "before_action :load\n  skip_before_action :load, if: nil",
      "load a b c",
    ],
    [
      "a skip whose condition isn't read",
      "before_action :load, only: :a\n  skip_before_action :load, if: Settings.check",
      "load a?",
    ],
  ]);
});

describe("the options of the block around a filter call", () => {
  check([
    [
      "the block's options",
      "with_options only: :a, if: :signed_in? do\n    before_action :load\n  end",
      "load a[signed_in?]",
    ],
    [
      "the call's own over them",
      "with_options only: :a, if: :signed_in? do\n    before_action :load, only: :b\n  end",
      "load b[signed_in?]",
    ],
    [
      "a call on the block's parameter",
      "with_options only: :a do |options|\n    options.before_action :load\n  end",
      "load a",
    ],
    [
      "a call beside the block's parameter",
      "with_options only: :a do |options|\n    before_action :load\n  end",
      "load a b c",
    ],
    [
      "a block in a block",
      "with_options only: :a do\n    with_options if: :signed_in? do\n      before_action :load\n    end\n  end",
      "load a[signed_in?]",
    ],
    [
      "a filter written as a block",
      "with_options only: :a do\n    before_action { head :gone }\n  end",
      "before_action#0 a",
    ],
    [
      "a skip in the block",
      "before_action :load\n  with_options only: :a do\n    skip_before_action :load\n  end",
      "load b c",
    ],
    [
      "a class method called in the block",
      "def self.guard(**options) = before_action(:load, **options)\n  with_options(only: :a) { guard }",
      "load a",
    ],
    [
      "options that aren't read",
      "with_options Settings.options do\n    before_action :load\n  end",
      "load a? b? c?",
    ],
  ]);
});
