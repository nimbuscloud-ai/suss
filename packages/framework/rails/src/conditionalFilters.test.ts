/**
 * Filters with `if:` and `unless:`. Each case is a controller with the
 * actions `a`, `b` and `c`, and lists the requests that its filter stops:
 * `x` for one with `?x=1`, `xy` for one with both, `none` for one with
 * neither. The lists are what Rails 8.1.3.1 does for the same source, and
 * the test works out the same from the conditions on the 401 or the 403
 * of each route.
 */

import { beforeAll, describe, expect, it } from "vitest";

import { formatConditions, readWrapperMetadata } from "@suss/behavioral-ir";

import { extractRailsProject } from "./__fixtures__/railsProject.js";

import type {
  BehavioralSummary,
  Predicate,
  Transition,
} from "@suss/behavioral-ir";

const SHARED: Record<string, string> = {
  "app/controllers/application_controller.rb": `
class ApplicationController < ActionController::Base
  def a = head(:ok)
  def b = head(:ok)
  def c = head(:ok)

  private

  def x? = params[:x].present?
  def y? = params[:y].present?
  def on_a = action_name == "a"
  def check = head(:forbidden)
  def check_unless_x
    return if x?
    head :forbidden
  end
  def check_y
    head :forbidden if y?
  end
end
`,
  "app/controllers/concerns/checked.rb": `
module Checked
  extend ActiveSupport::Concern

  included do
    before_action :check, if: :x?
  end
end
`,
  "app/controllers/checked_controller.rb": `
class CheckedController < ApplicationController
  before_action :check, if: :y?
end
`,
};

const EVERY = "none x y xy";

/** A controller's class body, with the requests stopped for each of its actions `a`, `b` and `c`. */
type Case = readonly [
  name: string,
  body: string,
  stopped: readonly [a: string, b: string, c: string],
  parent?: string,
];

function onEach(stopped: string): Case[2] {
  return [stopped, stopped, stopped];
}

const COMPARED: readonly Case[] = [
  ["a symbol", "before_action :check, if: :x?", onEach("x xy")],
  ["unless:", "before_action :check, unless: :x?", onEach("none y")],
  ["both", "before_action :check, if: :x?, unless: :y?", onEach("x")],
  ["a lambda", "before_action :check, if: -> { x? }", onEach("x xy")],
  [
    "a lambda with the controller",
    "before_action :check, if: ->(c) { c.x? }",
    onEach("x xy"),
  ],
  [
    "a lambda with _1",
    "before_action :check, if: -> { _1.x? }",
    onEach("x xy"),
  ],
  ["a proc", "before_action :check, if: proc { x? }", onEach("x xy")],
  [
    "Proc.new",
    "before_action :check, unless: Proc.new { |c| c.x? }",
    onEach("none y"),
  ],
  [
    "a lambda in a constant",
    "WHEN_X = -> { x? }\n  before_action :check, if: WHEN_X",
    onEach("x xy"),
  ],
  [
    "a list in a constant",
    "BOTH = [:x?, proc { y? }].freeze\n  before_action :check, if: BOTH",
    onEach("xy"),
  ],
  ["a list", "before_action :check, if: [:x?, -> { y? }]", onEach("xy")],
  [
    "a list under unless:",
    "before_action :check, unless: [:x?, :y?]",
    onEach("none"),
  ],
  ["nil", "before_action :check, if: nil", onEach(EVERY)],
  [
    "the action's name",
    'before_action :check, unless: -> { action_name == "a" }',
    ["", EVERY, EVERY],
  ],
  [
    "the action's name in a list, beside another test",
    "before_action :check, if: -> { %w[a b].include?(action_name) && x? }",
    ["x xy", "x xy", ""],
  ],
  [
    "the action's name in a constant list",
    "LISTED = %w[a b].freeze\n  before_action :check, if: -> { LISTED.include?(action_name) }",
    [EVERY, EVERY, ""],
  ],
  [
    "the action's name as a symbol",
    "before_action :check, if: -> { %i[a b].include?(action_name.to_sym) }",
    [EVERY, EVERY, ""],
  ],
  [
    "the action in the params",
    'before_action :check, if: -> { params[:action] == "a" }',
    [EVERY, "", ""],
  ],
  [
    "a method that tests the action's name",
    "before_action :check, if: :on_a",
    [EVERY, "", ""],
  ],
  [
    "a skip with if:",
    "before_action :check\n  skip_before_action :check, if: :x?",
    onEach("none y"),
  ],
  [
    "a skip with unless:, of a filter with if:",
    "before_action :check, if: :y?\n  skip_before_action :check, unless: :x?",
    onEach("xy"),
  ],
  [
    "a skip with only: and unless:",
    "before_action :check\n  skip_before_action :check, only: :a, unless: :x?",
    ["", "x xy", "x xy"],
  ],
  [
    "a skip with except: and if:",
    "before_action :check\n  skip_before_action :check, except: :a, if: :x?",
    ["none y", "", ""],
  ],
  [
    "a skip with if: nil",
    "before_action :check\n  skip_before_action :check, if: nil",
    onEach(EVERY),
  ],
  [
    "a skip under the filter's own condition",
    "before_action :check, if: :x?\n  skip_before_action :check, if: :x?",
    onEach(""),
  ],
  [
    "two skips",
    "before_action :check\n  skip_before_action :check, if: :x?\n  skip_before_action :check, unless: :y?",
    onEach("y"),
  ],
  [
    "a filter that hands on under its own condition",
    "before_action :check_unless_x, if: :x?",
    onEach(""),
  ],
  [
    "a filter that has a test of its own",
    "before_action :check_y, if: :x?",
    onEach("xy"),
  ],
  [
    "a skip in a subclass",
    "skip_before_action :check, unless: :x?",
    onEach("xy"),
    "CheckedController",
  ],
  ["a concern's included block", "include Checked", onEach("x xy")],
  [
    "with_options",
    "with_options only: :a, if: :x? do\n    before_action :check\n  end",
    ["x xy", "", ""],
  ],
  [
    "with_options, with the call's own options over them",
    "with_options only: :a, if: :x? do\n    before_action :check, only: :b\n  end",
    ["", "x xy", ""],
  ],
  [
    "with_options with a parameter",
    "with_options only: :a do |options|\n    options.before_action :check\n  end",
    [EVERY, "", ""],
  ],
  [
    "with_options in with_options",
    "with_options only: :a do\n    with_options if: :x? do\n      before_action :check, unless: :y?\n    end\n  end",
    ["x", "", ""],
  ],
  [
    "with_options around a class method",
    "def self.guard(**options) = before_action(:check, **options)\n  with_options only: :a do\n    guard if: :x?\n  end",
    ["x xy", "", ""],
  ],
  [
    "http_basic_authenticate_with",
    'http_basic_authenticate_with name: "n", password: "p", if: :x?, only: :a',
    ["x xy", "", ""],
  ],
  [
    "a list of actions that is partly read",
    "before_action :check, only: [:a, Settings.map(&:to_sym)].flatten",
    [EVERY, EVERY, EVERY],
  ],
];

/** Rails never runs this one, and suss leaves the test on it. */
const SYMBOLS: Case = [
  "the action's name in a list of symbols",
  "SYMBOLS = %i[a b]\n  before_action :check, if: -> { SYMBOLS.include?(action_name) }",
  onEach(""),
];

/** Rails runs it for the requests listed. suss doesn't follow a local of a class body. */
const LOCAL: Case = [
  "a lambda in a local",
  "when_x = -> { x? }\n  before_action :check, if: when_x",
  onEach("x xy"),
];

const CASES = [...COMPARED, SYMBOLS, LOCAL];
const ACTIONS = ["a", "b", "c"] as const;
const REQUESTS = EVERY.split(" ");

function project(): Record<string, string> {
  const sources = { ...SHARED };
  const routes: string[] = [];
  CASES.forEach(([, body, , parent = "ApplicationController"], index) => {
    sources[`app/controllers/case${index}_controller.rb`] =
      `class Case${index}Controller < ${parent}\n  ${body}\nend\n`;
    for (const action of ACTIONS) {
      routes.push(
        `  get "/case${index}/${action}", to: "case${index}#${action}"`,
      );
    }
  });
  sources["config/routes.rb"] =
    `Rails.application.routes.draw do\n${routes.join("\n")}\nend\n`;
  return sources;
}

/** Whether a test on `x?` and `y?` is true for a request. The check on a password never passes. */
function isTrueFor(request: string, predicate: Predicate): boolean {
  if (predicate.type === "negation") {
    return !isTrueFor(request, predicate.operand);
  }
  if (predicate.type === "compound") {
    const each = predicate.operands.map((one) => isTrueFor(request, one));
    return predicate.op === "and"
      ? each.every((one) => one)
      : each.some((one) => one);
  }
  const text = formatConditions([predicate]);
  if (text === "http_basic_authenticate_with") {
    return false;
  }
  const asked = /^(!?)(x|y)\?$/.exec(text);
  if (asked === null) {
    throw new Error(`the test ${text} isn't about the request`);
  }
  return request.includes(asked[2] ?? "") === (asked[1] === "");
}

function isRefusal({ output }: Transition): boolean {
  return (
    output.type === "response" &&
    output.statusCode?.type === "literal" &&
    [401, 403].includes(Number(output.statusCode.value))
  );
}

describe("filters that Rails runs for some requests", () => {
  let summaries: BehavioralSummary[] = [];

  beforeAll(async () => {
    summaries = await extractRailsProject(project());
  });

  function routeOf(name: string, action: string): BehavioralSummary {
    const path = `/case${CASES.findIndex((one) => one[0] === name)}/${action}`;
    const route = summaries.find((summary) => {
      const semantics = summary.identity.boundaryBinding?.semantics;
      return semantics?.name === "rest" && semantics.path === path;
    });
    if (route === undefined) {
      throw new Error(`no summary for ${path}`);
    }
    return route;
  }

  for (const [name, , stopped] of COMPARED) {
    it(`reads ${name}`, () => {
      const read = ACTIONS.map((action) => {
        const refusals = routeOf(name, action).transitions.filter(isRefusal);
        return REQUESTS.filter((request) =>
          refusals.some(({ conditions }) =>
            conditions.every((one) => isTrueFor(request, one)),
          ),
        ).join(" ");
      });
      expect(read).toEqual(stopped);
    });
  }

  it("puts the filter's conditions in front of its own, at high confidence", () => {
    const route = routeOf("a filter that has a test of its own", "a");
    const [refusal] = route.transitions.filter(isRefusal);
    expect(formatConditions(refusal?.conditions ?? [])).toBe("x? && y?");
    expect(refusal?.confidence).toBeUndefined();
    expect(readWrapperMetadata(route)?.applied).toMatchObject([
      {
        name: "check_y",
        conditions: [{ type: "opaque", sourceText: "x?" }],
      },
    ]);
  });

  it("leaves a string compared with symbols as a condition, since Ruby never takes them for equal", () => {
    const [refusal] = routeOf(SYMBOLS[0], "a").transitions.filter(isRefusal);
    expect(formatConditions(refusal?.conditions ?? [])).toBe(
      'action_name === "a" || action_name === "b"',
    );
  });

  it("gives a filter a low confidence when its condition is a value suss doesn't follow", () => {
    const route = routeOf(LOCAL[0], "a");
    const [refusal] = route.transitions.filter(isRefusal);
    expect(refusal?.conditions).toEqual([]);
    expect(refusal?.confidence?.level).toBe("low");
    expect(refusal?.confidence?.reason).toMatch(
      /^suss couldn't read `if: when_x` at .*case\d+_controller\.rb:3, so this filter may not run$/,
    );
  });

  it("gives an action that may not be in the list a low confidence", () => {
    const [listed, other] = ["a", "b"].map(
      (action) =>
        readWrapperMetadata(
          routeOf("a list of actions that is partly read", action),
        )?.applied?.[0],
    );
    expect(listed?.mayNotRun).toBeUndefined();
    expect(other?.mayNotRun).toBe(
      "which actions this filter covers wasn't read",
    );
  });
});
