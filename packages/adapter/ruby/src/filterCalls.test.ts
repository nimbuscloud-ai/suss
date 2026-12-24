/**
 * The filter calls a class body makes, itself or through class methods.
 * Each case lists them as written, with the class method they're in and
 * `maybe` or `never` for one that may not or doesn't run. `unfollowed`
 * marks a call that may be to one of them.
 */

import { describe, expect, it } from "vitest";

import {
  chainIn,
  controllerIn,
  reasonsIn,
} from "./__fixtures__/filterChain.js";
import { filterCallsOf } from "./filterCalls.js";

const NAMES = new Set(["before_action", "skip_before_action"]);

/** One line for each call, in the order Ruby makes them. */
async function callsIn(source: string): Promise<string[]> {
  const { ancestry, read } = await controllerIn(source);
  return filterCallsOf(ancestry, NAMES, read).map((step) => {
    if ("unfollowed" in step) {
      return `unfollowed ${step.unfollowed.text}`;
    }
    const within = step.within === null ? "" : ` in ${step.within}`;
    const runs = step.runs === "always" ? "" : ` ${step.runs}`;
    return `${step.call.text}${within}${runs}`;
  });
}

const CASES: ReadonlyArray<
  readonly [name: string, source: string, calls: readonly string[]]
> = [
  [
    "a class method of the parent, where the class calls it",
    `
class ApplicationController
  before_action :login
  def self.open = skip_before_action(:login)
end
class OrdersController < ApplicationController
  open
  before_action :load
end
`,
    [
      "before_action :login",
      "skip_before_action(:login) in open",
      "before_action :load",
    ],
  ],
  [
    "the class method nearest to the class, and what its super runs",
    `
class ApplicationController
  def self.guard = before_action(:member)
end
class OrdersController < ApplicationController
  def self.guard
    super()
    before_action :owner
  end
  guard
end
`,
    ["before_action(:member) in guard", "before_action :owner in guard"],
  ],
  [
    "what a super without arguments passes on",
    `
class ApplicationController
  def self.guard(on)
    before_action :member if on
    before_action :guest unless on
  end
end
class OrdersController < ApplicationController
  def self.guard(on)
    super
  end
  guard true
end
`,
    ["before_action :member in guard", "before_action :guest in guard never"],
  ],
  [
    "a concern that calls a method the class defines",
    `
module Guards
  included do
    guard
  end
end
class ApplicationController
  def self.guard = before_action(:member)
end
class OrdersController < ApplicationController
  include Guards
end
`,
    ["before_action(:member) in guard"],
  ],
  [
    "a concern's class methods and its ClassMethods module",
    `
module Guards
  def self.stays_here = before_action(:nobody)

  class_methods do
    def guard = before_action(:member)
  end

  module Other
    def elsewhere = before_action(:nobody)
  end

  module ClassMethods
    def open = skip_before_action(:member)
  end
end
class OrdersController < ApplicationController
  include Guards
  guard
  open
  stays_here
  elsewhere
end
`,
    ["before_action(:member) in guard", "skip_before_action(:member) in open"],
  ],
  [
    "a module the class extends, or a concern extends it with",
    `
module Guards
  def guard = before_action(:member)
end
module Opens
  def open = skip_before_action(:member)
end
module Both
  extend Guards
  included do
    extend Opens
  end
end
class OrdersController < ApplicationController
  include Both
  guard
  open
end
`,
    ["skip_before_action(:member) in open"],
  ],
  [
    "a method that calls itself",
    `
class OrdersController < ApplicationController
  def self.guard(depth)
    before_action :member
    guard(depth - 1)
  end
  guard 2
end
`,
    ["before_action :member in guard", "unfollowed guard(depth - 1)"],
  ],
  [
    "a send whose method isn't known",
    `
class OrdersController < ApplicationController
  send(*Settings.call)
  send(Settings.call, :login)
  send
  send(:helper, :login)
end
`,
    [
      "unfollowed send(*Settings.call)",
      "unfollowed send(Settings.call, :login)",
    ],
  ],
  [
    "conditions on what the call passes",
    `
class OrdersController < ApplicationController
  def self.guard(name, strict: false)
    if strict
      before_action :owner
    else
      before_action :member
    end
    return if name == :open
    before_action name
    before_action :late if Settings.late
    return
    before_action :unreachable
  end
  guard :load
end
`,
    [
      "before_action :owner in guard never",
      "before_action :member in guard",
      "before_action name in guard",
      "before_action :late in guard maybe",
      "before_action :unreachable in guard never",
    ],
  ],
  [
    "calls under a condition, a rescue or a loop",
    `
class OrdersController < ApplicationController
  before_action :a if Settings.on
  begin
    before_action :b
  rescue StandardError
    before_action :c
  end
  def self.guard = before_action(:d)
  guard unless Settings.on
end
`,
    [
      "before_action :a maybe",
      "before_action :b",
      "before_action :c maybe",
      "before_action(:d) in guard maybe",
    ],
  ],
  [
    "nothing in a method that isn't called or has another receiver",
    `
class OrdersController < ApplicationController
  def self.guard = before_action(:member)
  def self.nothing
  end
  def self.reads(guard) = guard
  Other.guard
  nothing
  reads 1
end
`,
    [],
  ],
  [
    "nothing in a method a loop defines",
    `
class OrdersController < ApplicationController
  %i[latest top].each do |filter|
    define_method("category_#{filter}") { public_send(filter) }
    before_action filter
  end
end
`,
    ["before_action filter"],
  ],
];

describe("the filter calls a controller's class bodies make", () => {
  for (const [name, source, calls] of CASES) {
    it(`lists ${name}`, async () => {
      expect(await callsIn(source)).toEqual(calls);
    });
  }
});

const CHAINS: ReadonlyArray<
  readonly [name: string, body: string, chain: readonly string[]]
> = [
  [
    "a skip of some actions",
    "skip_before_action :login, only: :a",
    ["login b c"],
  ],
  [
    "a skip of all but one",
    "skip_before_action :login, except: :a",
    ["login a"],
  ],
  [
    "a second skip",
    "skip_before_action :login, except: %i[a b]\n  skip_before_action :login, except: %i[b c]",
    ["login b"],
  ],
  [
    "a skip whose actions aren't read",
    "skip_before_action :login, only: Settings.open",
    ["login a? b? c?"],
  ],
  [
    "a skip whose list is partly read",
    "skip_before_action :login, only: [:a, *Settings.open]",
    ["login b? c?"],
  ],
  [
    "a skip of all but a list that is partly read",
    "skip_before_action :login, except: [:a, *Settings.open]",
    ["login a b? c?"],
  ],
  [
    "a filter whose list is partly read, and flattened",
    "before_action :load, only: [:a, Settings.map { it }].flatten.uniq",
    ["login a b c", "load a b? c?"],
  ],
  [
    "a filter whose list is added to itself",
    "PAGES = PAGES + [:a]\n  before_action :load, only: PAGES",
    ["login a b c", "load a b? c?"],
  ],
  [
    "a filter with two lists that contain each other",
    "PAGES = MORE | [:a]\n  MORE = [*PAGES, :b]\n  before_action :load, only: PAGES",
    ["login a b c", "load a b c?"],
  ],
  [
    "a filter of all but two lists, one of them unread",
    "OPEN = %i[a]\n  before_action :load, except: OPEN + Settings.open",
    ["login a b c", "load b? c?"],
  ],
  [
    "a filter with a list in each keyword, one of them unread",
    "before_action :load, only: %i[a b], except: Settings.open",
    ["login a b c", "load a? b?"],
  ],
  [
    "a skip whose options aren't read",
    "skip_before_action :login, Settings.open",
    ["login a? b? c?"],
  ],
  [
    "a skip that may not run",
    "skip_before_action :login, except: :a if Settings.open",
    ["login a b? c?"],
  ],
  [
    "a skip that may not run and tests each request",
    "skip_before_action :login, if: :open? if Settings.open",
    ["login a? b? c?"],
  ],
  [
    "a skip of a name that isn't read",
    "skip_before_action(*Settings.names, only: :a)",
    ["login a? b c"],
  ],
  [
    "a call that isn't followed",
    "send(Settings.call, :login)\n  before_action :load",
    ["login a? b? c?", "load a b c"],
  ],
  [
    "a filter that may be declared",
    "before_action :load, only: :a if Settings.on",
    ["login a b c", "load a?"],
  ],
  [
    "a filter declared again under a condition",
    "before_action :login, only: :a if Settings.on",
    ["login a b c", "login a?"],
  ],
  [
    "a filter whose name isn't read",
    "before_action Settings.filter, except: :a",
    ["login a b c", "Settings.filter b c"],
  ],
  [
    "a list of filters that isn't read",
    "before_action :load, *Settings.filters",
    ["login a b c", "load a b c", "*Settings.filters a b c"],
  ],
  [
    "a block passed on, and empty ones left out",
    "before_action(&check)\n  before_action {}\n  before_action -> {}",
    ["login a b c", "&check a b c"],
  ],
  [
    "a class method that hands on all it's given",
    "def self.guard(...) = before_action(...)\n  guard :load, only: :a",
    ["login a b c", "load a"],
  ],
  [
    "a class method that hands on an unnamed list and unnamed options",
    "def self.guard(*, **) = before_action(*, **)\n  guard :load, except: :a",
    ["login a b c", "load b c"],
  ],
  [
    "a list inside a list, flattened",
    "before_action :load, only: [:a, %i[b]].flatten",
    ["login a b c", "load a b"],
  ],
  [
    "options of its own that aren't read, under with_options",
    "with_options only: :a do\n    before_action :load, **Settings.more\n  end",
    ["login a b c", "load a? b? c?"],
  ],
  [
    "a filter declared with send",
    "send(:before_action, :load, only: :a)",
    ["login a b c", "load a"],
  ],
  [
    "a class method whose argument turns off what it calls",
    "def self.open = skip_before_action(:login)\n  def self.guard(on)\n    open if on\n  end\n  guard false",
    ["login a b c"],
  ],
  [
    "a class method that calls super where no parent has one",
    "def self.guard\n    super\n    before_action :load\n  end\n  guard",
    ["login a b c", "load a b c"],
  ],
  [
    "a block in a class method, under one label",
    "def self.guard(only) = before_action(only: only) { head :gone }\n  guard :a\n  guard :b",
    ["login a b c", "guard.before_action#0 a", "guard.before_action#0 b"],
  ],
];

describe("the filters left once the class body has run", () => {
  for (const [name, body, chain] of CHAINS) {
    it(`reads ${name}`, async () => {
      const source = `
class ApplicationController < ActionController::Base
  before_action :login
end
class OrdersController < ApplicationController
  ${body}
end
`;
      expect(await chainIn(source)).toEqual(chain);
    });
  }
});

const REASONS: ReadonlyArray<
  readonly [name: string, body: string, reason: string]
> = [
  [
    "the condition a filter is declared under",
    "unless Rails.application.config.consider_all_requests_local\n    before_action :load\n  end",
    "this filter is declared under `unless Rails.application.config.consider_all_requests_local`",
  ],
  [
    "a condition on several lines, on one",
    "if Settings.on &&\n      Settings.strict\n    before_action :load\n  end",
    "this filter is declared under `if Settings.on && Settings.strict`",
  ],
  [
    "the other arm of a condition",
    "if Settings.on\n    before_action :other\n  else\n    before_action :load\n  end",
    "this filter is declared under `unless Settings.on`",
  ],
  [
    "one case of several",
    'case Settings.mode\n  when "strict"\n    before_action :load\n  end',
    'this filter is declared under `when "strict"`',
  ],
  [
    "a return that may come first",
    "def self.guard\n    return if Settings.off\n    before_action :load\n  end\n  guard",
    "this filter is declared after a `return` under `if Settings.off`",
  ],
  [
    "the condition a skip is written under",
    "skip_before_action :login if Settings.open",
    "a `skip_before_action` written under `if Settings.open` may take this filter off",
  ],
  [
    "the condition a skip runs under",
    "skip_before_action :login, if: Settings.open",
    "suss couldn't read `if: Settings.open` at /app/controllers/orders.rb:6, so a `skip_before_action` may take this filter off",
  ],
  [
    "the condition a filter runs under",
    "before_action :load, unless: Settings.open",
    "suss couldn't read `unless: Settings.open` at /app/controllers/orders.rb:6, so this filter may not run",
  ],
];

describe("why a filter may not run", () => {
  for (const [name, body, reason] of REASONS) {
    it(`quotes ${name}`, async () => {
      const source = `
class ApplicationController < ActionController::Base
  before_action :login
end
class OrdersController < ApplicationController
  ${body}
end
`;
      expect(await reasonsIn(source, "a")).toContain(reason);
    });
  }
});
