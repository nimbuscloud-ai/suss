// Reads the filters of an `OrdersController` that one source string
// defines, with the filter values the Rails pack supplies.

import { formatConditions } from "@suss/behavioral-ir";
import { Database } from "@suss/datalog";

import { ancestryOf, extendedModules } from "../ancestry.js";
import { createConstantFileCache } from "../constantPath.js";
import {
  collectFileConstants,
  emitConstantBindings,
} from "../facts/constants.js";
import { emitValueFacts } from "../facts/values.js";
import { filterCoversAction, runningFor } from "../filterCoverage.js";
import { controllerFilterChain, filterOf } from "../filters.js";
import { bodyBlocksIn } from "../pack.js";
import { parseRuby } from "../parser.js";
import { bindRequestAccessors } from "../provenance.js";
import { walkDefinitions } from "../scope.js";
import { bindEvaluator, methodDefinitionsIn } from "../values/evaluator.js";
import {
  BEFORE_ACTION,
  controllerActionsPattern,
} from "./railsControllerPattern.js";

import type { AncestorLookup, Ancestry, ReachedBody } from "../ancestry.js";
import type { ClassMethodReading } from "../classMethods.js";
import type { FilterLink } from "../filters.js";
import type { RbNode } from "../parser.js";

const FILE = "/app/controllers/orders.rb";
const CONTROLLER = "OrdersController";

const PATTERN = controllerActionsPattern({
  filters: [BEFORE_ACTION],
  ownActionName: {
    method: "action_name",
    entry: { of: "params", key: "action" },
  },
});

/** The ancestry of `OrdersController`, with what reading its class methods needs. */
export async function controllerIn(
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
        { name: "with_options", passesItsOptions: true },
      ],
    },
  ]);
  const facts = new Database();
  emitValueFacts(facts, FILE, root, bodyBlocks);
  emitConstantBindings(facts, [collectFileConstants(FILE, root)]);
  bindEvaluator(facts, {
    files: [{ file: FILE, root }],
    definitions: new Map(methodDefinitionsIn(FILE, root)),
  });
  bindRequestAccessors(facts, ["params", "request"]);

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

async function filtersIn(source: string): Promise<FilterLink[]> {
  const { ancestry, read } = await controllerIn(source);
  return controllerFilterChain(PATTERN, ancestry, read);
}

const ACTIONS = ["a", "b", "c"];

/**
 * Every filter as its name and the actions it covers of `a`, `b` and
 * `c`, with a `?` on the ones it may not run for and the conditions in
 * brackets.
 */
export async function chainIn(source: string): Promise<string[]> {
  return (await filtersIn(source)).map((link) => {
    const filter = filterOf(link);
    const covered = ACTIONS.filter((action) =>
      filterCoversAction(filter, action),
    ).map((action) => {
      const { mayNotRun, conditions } = runningFor(filter, action);
      const doubt = mayNotRun === undefined ? "" : "?";
      const tested =
        conditions === undefined ? "" : `[${formatConditions(conditions)}]`;
      return `${action}${doubt}${tested}`;
    });
    return [filter.methodName, ...covered].join(" ");
  });
}

/** Why each filter may not run for the action, for the ones that may not. */
export async function reasonsIn(
  source: string,
  action: string,
): Promise<string[]> {
  return (await filtersIn(source)).flatMap(
    (link) => runningFor(filterOf(link), action).mayNotRun ?? [],
  );
}
