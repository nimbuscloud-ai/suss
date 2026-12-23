/**
 * The filter calls a class body makes, itself or through class methods.
 * Each case lists them as written, with the class method they're in and
 * `maybe` or `never` for one that may not or doesn't run. `unfollowed`
 * marks a call that may be to one of them.
 */

import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import { controllerActionsPattern } from "./__fixtures__/railsControllerPattern.js";
import { ancestryOf, extendedModules } from "./ancestry.js";
import { createConstantFileCache } from "./constantPath.js";
import { emitValueFacts } from "./facts/values.js";
import { filterCallsOf } from "./filterCalls.js";
import { doubtAbout } from "./filterCoverage.js";
import {
  controllerFilterChain,
  filterCoversAction,
  filterOf,
} from "./filters.js";
import { bodyBlocksIn } from "./pack.js";
import { parseRuby } from "./parser.js";
import { walkDefinitions } from "./scope.js";
import { bindEvaluator, methodDefinitionsIn } from "./values/evaluator.js";

import type { AncestorLookup, Ancestry, ReachedBody } from "./ancestry.js";
import type { ClassMethodReading } from "./classMethods.js";
import type { ControllerActions } from "./pack.js";
import type { RbNode } from "./parser.js";

const FILE = "/app/controllers/orders.rb";
const CONTROLLER = "OrdersController";
const NAMES = new Set(["before_action", "skip_before_action"]);

const FILTERS: ControllerActions["filters"] = [
  {
    name: "before_action",
    methodFrom: "argument",
    skippedBy: "skip_before_action",
    actionKeywords: { include: "only", exclude: "except" },
    conditionKeywords: ["if", "unless"],
  },
];

/** The ancestry of `OrdersController`, with what reading its class methods needs. */
async function controllerIn(
  source: string,
): Promise<{ ancestry: Ancestry; read: ClassMethodReading }> {
  const root = (await parseRuby(source)).rootNode as unknown as RbNode;
  const bodyBlocks = bodyBlocksIn([
    {
      name: "test",
      protocol: "http",
      discovery: [],
      bodyBlocks: [
        { name: "included", moduleOnly: true },
        { name: "class_methods", moduleOnly: true, definesClassMethods: true },
      ],
    },
  ]);
  const facts = new Database();
  emitValueFacts(facts, FILE, root, bodyBlocks);
  bindEvaluator(facts, {
    files: [{ file: FILE, root }],
    definitions: new Map(methodDefinitionsIn(FILE, root)),
  });

  const blocks: ReachedBody[] = [];
  const knownClasses = new Set<string>();
  walkDefinitions(root, (info) => {
    knownClasses.add(info.qualifiedName);
    blocks.push({ info, knownClasses, file: FILE });
  });
  const named = (name: string): ReachedBody[] =>
    blocks.filter((block) => block.info.qualifiedName === name);
  const lookup: AncestorLookup = {
    root: "/app/controllers",
    pathConvention: "railsUnderscore",
    ancestryRootClassNames: ["ActionController::Base"],
    constantFiles: createConstantFileCache(),
    parsedFile: async () => null,
    localDefinition: (name) => (named(name).length === 0 ? null : named(name)),
  };
  const ancestry = await ancestryOf(CONTROLLER, named(CONTROLLER), lookup);
  return {
    ancestry,
    read: {
      facts,
      bodyBlocks,
      extended: await extendedModules(ancestry, lookup),
      nestedModule: "ClassMethods",
    },
  };
}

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

/** Every filter as its name, the actions it covers of `a`, `b` and `c`, and a `?` on the ones it may not run for. */
async function chainIn(source: string): Promise<string[]> {
  const { ancestry, read } = await controllerIn(source);
  const pattern = controllerActionsPattern({ filters: FILTERS ?? [] });
  return controllerFilterChain(pattern, ancestry, read).map((link) => {
    const filter = filterOf(link);
    const covered = ["a", "b", "c"]
      .filter((action) => filterCoversAction(filter, action))
      .map((action) =>
        doubtAbout(filter, action) === undefined ? action : `${action}?`,
      );
    return [filter.methodName, ...covered].join(" ");
  });
}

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
    "a skip that tests each request",
    "skip_before_action :login, if: :open?",
    ["login a b c"],
  ],
  [
    "a skip whose actions aren't read",
    "skip_before_action :login, only: Settings.open",
    ["login a? b? c?"],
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
    ["login a b c"],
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
