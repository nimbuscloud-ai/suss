/**
 * Filters that a class method declares or removes, as the
 * `allow_unauthenticated_access` of Rails' generated login does. Each
 * case is one controller with the actions `a`, `b` and `c`. The filters
 * expected on them are the ones Rails 8.1.3.1 runs for the same source.
 * A `?` marks a filter the route says may not run, where the source
 * doesn't settle it.
 */

import { beforeAll, describe, expect, it } from "vitest";

import { formatConditions, readWrapperMetadata } from "@suss/behavioral-ir";

import { extractRailsProject } from "./__fixtures__/railsProject.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const SHARED: Record<string, string> = {
  "app/controllers/application_controller.rb": `
class ApplicationController < ActionController::Base
  class Denied < StandardError; end

  before_action :login

  def a = head(:ok)
  def b = head(:ok)
  def c = head(:ok)

  def self.public_actions(*names)
    skip_before_action :login, only: names
  end

  class << self
    def open_everything
      skip_before_action :login
    end
  end

  def self.allow_unless(except: nil)
    skip_before_action :login, except: except
  end

  def self.allow_if_given(only: nil)
    if only
      skip_before_action :login, only: only
    end
  end

  def self.allow_unless_empty(only: nil)
    return unless only
    skip_before_action :login, only: only
  end

  def self.change(kind, *names)
    send(:"#{kind}_before_action", :login, only: names)
  end

  def self.change_any(call, *names)
    send(call, :login, only: names)
  end

  def self.setting(name, value)
    send("#{name}=", value)
  end

  def self.allow_with(options = {})
    skip_before_action :login, **options
  end

  def self.guard_only(*names)
    open_everything
    before_action :member, only: names
  end

  def self.guard_with_block(*names, role:)
    open_everything
    before_action(only: names) { head :forbidden unless role?(role) }
  end

  def self.gone_when(error)
    rescue_from error, with: :gone
  end

  private

  def login
    head :unauthorized unless session[:user]
  end

  def member
    head :forbidden unless session[:member]
  end

  def gone = head(:gone)
end
`,
  "app/controllers/concerns/guards.rb": `
module Guards
  extend ActiveSupport::Concern

  class_methods do
    def allow(**options) = skip_before_action(:login, **options)

    def allow_forwarded(...)
      skip_before_action(:login, ...)
    end

    def allow_through(**)
      allow(**)
    end
  end
end
`,
  "app/controllers/concerns/plain_guards.rb": `
module PlainGuards
  def self.included(base)
    base.extend(ClassMethods)
  end

  module ClassMethods
    def allow_plain(*names)
      skip_before_action :login, only: names
    end
  end
end
`,
  "app/controllers/concerns/extended_guards.rb": `
module ExtendedGuards
  def allow_extended(options)
    skip_before_action :login, options
  end
end
`,
};

/** A controller's class body, and the filters on its actions `a`, `b` and `c`. */
type Case = readonly [name: string, body: string, filters: readonly string[]];

const CLASS_METHODS: readonly Case[] = [
  ["no options", "include Guards\n  allow", ["", "", ""]],
  [
    "only: through **options",
    "include Guards\n  allow only: %i[a b]",
    ["", "", "login"],
  ],
  [
    "except: through **options",
    "include Guards\n  allow except: :a",
    ["login", "", ""],
  ],
  [
    "if: through **options",
    "include Guards\n  allow if: :preview?",
    ["login if !(preview?)", "login if !(preview?)", "login if !(preview?)"],
  ],
  [
    "self. in front",
    "include Guards\n  self.allow only: :a",
    ["", "login", "login"],
  ],
  [
    "arguments forwarded with ...",
    "include Guards\n  allow_forwarded only: :b",
    ["login", "", "login"],
  ],
  [
    "one class method through another",
    "include Guards\n  allow_through only: :c",
    ["login", "login", ""],
  ],
  [
    "a ClassMethods module",
    "include PlainGuards\n  allow_plain :b",
    ["login", "", "login"],
  ],
  [
    "a module the class extends, with a hash at the end",
    "extend ExtendedGuards\n  allow_extended only: :a",
    ["", "login", "login"],
  ],
  ["a parent's def self.", "public_actions :a, :c", ["", "login", ""]],
  ["a parent's class << self", "open_everything", ["", "", ""]],
  ["except: left nil", "allow_unless", ["", "", ""]],
  ["except: given", "allow_unless except: [:b]", ["", "login", ""]],
  [
    "a condition on what was given",
    "allow_if_given only: :a",
    ["", "login", "login"],
  ],
  [
    "a condition on what was left out",
    "allow_if_given",
    ["login", "login", "login"],
  ],
  [
    "an early return that isn't taken",
    "allow_unless_empty only: :a",
    ["", "login", "login"],
  ],
  [
    "an early return that is taken",
    "allow_unless_empty",
    ["login", "login", "login"],
  ],
  ["an options hash", "allow_with only: :a", ["", "login", "login"]],
  ["a call through send", "change :skip, :a", ["", "login", "login"]],
  [
    "a send that sets something else",
    "setting :logger, nil",
    ["login", "login", "login"],
  ],
  [
    "super with other arguments",
    "def self.public_actions(*names)\n    super(:c, *names)\n  end\n  public_actions :a",
    ["", "login", ""],
  ],
  [
    "super on its own",
    "def self.public_actions(*names)\n    super\n  end\n  public_actions :a",
    ["", "login", "login"],
  ],
  ["a before_action", "guard_only :c", ["", "", "member"]],
  [
    "a before_action with a block",
    "guard_with_block :a, role: :admin",
    ["guard_with_block.before_action#0", "", ""],
  ],
  [
    "a rescue_from",
    "open_everything\n  gone_when Denied",
    ["gone", "gone", "gone"],
  ],
];

const WRITTEN_IN_THE_CLASS: readonly Case[] = [
  [
    "a skip with except:",
    "skip_before_action :login, except: :a",
    ["login", "", ""],
  ],
  [
    "a skip with only: and except:",
    "skip_before_action :login, only: :a, except: %i[a b]",
    ["", "login", ""],
  ],
  [
    "a skip with if:",
    "skip_before_action :login, if: :preview?",
    ["login if !(preview?)", "login if !(preview?)", "login if !(preview?)"],
  ],
  [
    "a skip with only: and unless:",
    "skip_before_action :login, only: :a, unless: :preview?",
    ["", "login if preview?", "login if preview?"],
  ],
  [
    "a skip with only: nil",
    "skip_before_action :login, only: nil",
    ["", "", ""],
  ],
  [
    "a skip with an empty only:",
    "skip_before_action :login, only: []",
    ["login", "login", "login"],
  ],
  [
    "a skip of a list of methods",
    "NAMES = %i[login].freeze\n  skip_before_action(*NAMES, only: :a)",
    ["", "login", "login"],
  ],
  [
    "a method and a block",
    "skip_before_action :login\n  before_action(:member, only: :a) { head :gone if closed? }",
    ["member before_action#0", "", ""],
  ],
];

const IN_DOUBT: readonly Case[] = [
  [
    "a skip under a condition",
    'skip_before_action :login if ENV["OPEN"]',
    ["login?", "login?", "login?"],
  ],
  [
    "a skip of one action under a condition",
    'skip_before_action :login, only: :a if ENV["OPEN"]',
    ["login?", "login", "login"],
  ],
  [
    "a class method called under a condition",
    'public_actions :a if ENV["OPEN"]',
    ["login?", "login", "login"],
  ],
  [
    "options that aren't read",
    "include Guards\n  allow(**Settings.open)",
    ["login?", "login?", "login?"],
  ],
  [
    "a list of actions that isn't read",
    "public_actions(*Settings.open)",
    ["login?", "login?", "login?"],
  ],
  [
    "a method name that isn't read",
    "skip_before_action Settings.filter, only: :b",
    ["login", "login?", "login"],
  ],
  [
    "a call that isn't read",
    "change_any Settings.call, :a",
    ["login?", "login?", "login?"],
  ],
  [
    "a before_action under a condition",
    'open_everything\n  before_action :member, only: :a if ENV["CLOSED"]',
    ["member?", "", ""],
  ],
  [
    "a before_action whose actions aren't read",
    "open_everything\n  before_action :member, only: Settings.closed, except: :c",
    ["member?", "member?", ""],
  ],
];

const CASES = [...CLASS_METHODS, ...WRITTEN_IN_THE_CLASS, ...IN_DOUBT];

/** The controller a case is read as, by its place in the list. */
function controllerOf(one: Case): string {
  return `Case${CASES.indexOf(one)}Controller`;
}

const ACTIONS = ["a", "b", "c"] as const;

function project(): Record<string, string> {
  const sources = { ...SHARED };
  const routes: string[] = [];
  CASES.forEach((one, index) => {
    sources[`app/controllers/case${index}_controller.rb`] =
      `class ${controllerOf(one)} < ApplicationController\n  ${one[1]}\nend\n`;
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

describe("the filters a class method changes", () => {
  let summaries: BehavioralSummary[] = [];

  beforeAll(async () => {
    summaries = await extractRailsProject(project());
  });

  /** The route summary for one action of a case. */
  function routeOf(one: Case, action: string): BehavioralSummary | undefined {
    const path = `/case${CASES.indexOf(one)}/${action}`;
    return summaries.find((summary) => {
      const semantics = summary.identity.boundaryBinding?.semantics;
      return semantics?.name === "rest" && semantics.path === path;
    });
  }

  function filtersOn(one: Case): string[] {
    return ACTIONS.map((action) => {
      const route = routeOf(one, action);
      expect(route, `${one[0]} ${action}`).toBeDefined();
      const applied =
        route === undefined ? [] : (readWrapperMetadata(route)?.applied ?? []);
      return applied
        .map(({ name, mayNotRun, conditions = [] }) => {
          const doubt = mayNotRun === undefined ? "" : "?";
          const tested =
            conditions.length === 0
              ? ""
              : ` if ${formatConditions(conditions)}`;
          return `${name}${doubt}${tested}`;
        })
        .join(" ");
    });
  }

  for (const one of CLASS_METHODS) {
    it(`follows ${one[0]}`, () => {
      expect(filtersOn(one)).toEqual(one[2]);
    });
  }

  for (const one of WRITTEN_IN_THE_CLASS) {
    it(`reads ${one[0]}`, () => {
      expect(filtersOn(one)).toEqual(one[2]);
    });
  }

  for (const one of IN_DOUBT) {
    it(`puts a filter in doubt for ${one[0]}`, () => {
      expect(filtersOn(one)).toEqual(one[2]);
    });
  }

  it("gives the outcomes of a filter in doubt a low confidence, with the reason", () => {
    const [conditional] = IN_DOUBT;
    const route = conditional && routeOf(conditional, "a");
    const denied = route?.transitions.find(
      (transition) =>
        transition.output.type === "response" &&
        transition.output.statusCode?.type === "literal" &&
        transition.output.statusCode.value === 401,
    );
    expect(denied?.confidence).toMatchObject({
      level: "low",
      reason:
        'a `skip_before_action` written under `if ENV["OPEN"]` may take this filter off',
    });
  });
});
