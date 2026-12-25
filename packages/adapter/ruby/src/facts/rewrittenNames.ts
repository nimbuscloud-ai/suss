/**
 * What a local written more than once has at each place that reads it.
 *
 * A method has locals of its own, so each one is walked by itself, with
 * the blocks and the arrow lambdas in it, which share its locals. A file's
 * own statements are walked the same way. A read the walk doesn't get to,
 * such as one after a `return`, isn't known here. The caller gives it the
 * key of the whole name, which has every value the name may take.
 */

import { EnclosingNodes } from "@suss/extractor";
import {
  statementsOf as flowStatements,
  type Language,
  type NamePoints,
  NameValues,
  type NameWrite,
  partsThatSay,
  pointsOf,
} from "@suss/resolution";

import {
  BLOCK_TYPES,
  children,
  enclosingDefinition,
  field,
  LAMBDA_TYPE,
  METHOD_TYPES,
  NodeMap,
  OWN_BODY_TYPES,
  statementsOf,
} from "../ast.js";
import { collectWrites, contains, ownerOfName } from "./locals.js";
import {
  flowOf,
  type NamePlace,
  nameOfLambda,
  parametersGiven,
  WORDS_THAT_LEAVE,
} from "./nameFlow.js";

import type { Database } from "@suss/datalog";
import type { RbNode, RbTree } from "../parser.js";
import type { LocalWrite, NameWrites } from "./locals.js";

/** The locals of one method or file that have a different value in different places. */
export interface RewrittenNames {
  /** By the key every mention of the name shares. */
  readonly names: ReadonlyMap<string, NameWrites>;
  /** The text of each of them, to rule another identifier out early. */
  readonly texts: ReadonlySet<string>;
  readonly points: NamePoints;
  /** The key of the name behind each read, by the read's key. */
  readonly nameOfRead: ReadonlyMap<string, string>;
}

/** How the caller keys what is in a file. */
export interface KeysOfFile {
  readonly path: string;
  readonly keyOfNode: (node: RbNode) => string;
  readonly keyOfName: (group: NameWrites) => string;
}

/**
 * One variable of a name's group. The facts give two blocks that both
 * write `row_id` one name between them, and in Ruby each has its own.
 */
interface Variable {
  readonly id: string;
  /** The block or lambda that starts a new one each time it runs, or null for the scope itself. */
  readonly home: RbNode | null;
  /** Where the source first writes it. Before that Ruby takes the name for a call. */
  readonly from: number;
}

interface Group extends NameWrites {
  readonly key: string;
  readonly variables: readonly Variable[];
}

const bodiesAround = new EnclosingNodes<RbNode>(OWN_BODY_TYPES);

/** The start of `<<~SQL`, whose text the tree has somewhere else. */
const HEREDOC_START = "<<";

/**
 * The method a name in `enclosing` is walked with, or null for the file.
 * An arrow lambda is walked with the scope whose locals it shares, and one
 * in the body of a class, as `scope :open, -> { ... }` has, by itself.
 */
export function walkedScopeOf(enclosing: RbNode | null): RbNode | null {
  let scope = enclosing;
  while (scope?.type === LAMBDA_TYPE) {
    const around = bodiesAround.of(scope);
    if (
      around !== null &&
      around.type !== LAMBDA_TYPE &&
      !METHOD_TYPES.has(around.type)
    ) {
      return scope;
    }
    scope = around;
  }
  return scope;
}

/** Walks a scope with locals it writes more than once, or gives null for a scope without any. */
export function rewrittenNamesIn(
  scope: RbNode | null,
  tree: RbTree,
  file: KeysOfFile,
): RewrittenNames | null {
  const { groups, functionNames } = writesWalkedWith(scope, tree, file);
  if (groups.size === 0) {
    return null;
  }
  const texts = new Set([...groups.values()].map((group) => group.name));
  const nameOfRead = new Map<string, string>();
  const homes = new Map(
    [...groups.values()].flatMap(({ variables }) =>
      variables.map(({ id, home }) => [id, home] as const),
    ),
  );
  const keyOf = (place: NamePlace): string => keyOfPlace(place, file);
  const language: Language<NamePlace> = {
    flowOf: (place) => flowOf(place as RbNode),
    childrenOf: (place) => children(place as RbNode),
    nameAt: (place, use) => {
      const { node, text } = nameIn(place);
      if (!texts.has(text)) {
        return null;
      }
      const owner = ownerOfName(node, text, enclosingDefinition(node));
      const group = groups.get(groupId(owner, text));
      const variable = group === undefined ? null : variableAt(group, node);
      if (group !== undefined && variable !== null && use === "read") {
        nameOfRead.set(keyOf(place), group.key);
      }
      return variable?.id ?? null;
    },
    keyOf,
    startsNew: (name, inside) => {
      const home = homes.get(name) ?? null;
      return home !== null && contains(inside as RbNode, home);
    },
    functionNamed: (place) => {
      const { text } = nameIn(place);
      return functionNames.has(text) ? text : null;
    },
    matters: partsThatMatter(scope ?? tree.rootNode, [
      ...texts,
      ...functionNames,
    ]),
  };
  const statements = flowStatements(
    scope === null
      ? [tree.rootNode]
      : [...parametersGiven(scope), statementsOf(scope)],
    language,
  );
  const start = scope === null ? file.path : file.keyOfNode(scope);
  return {
    names: new Map([...groups.values()].map((group) => [group.key, group])),
    texts,
    points: pointsOf(statements, `${start}:join`),
    nameOfRead,
  };
}

/** Whether a node of a scope mentions one of the names, or a path can leave there. */
function partsThatMatter(
  scope: RbNode,
  names: readonly string[],
): (place: NamePlace) => boolean {
  const saysOne = partsThatSay(
    [...names, ...WORDS_THAT_LEAVE, HEREDOC_START],
    scope.text,
    scope.startIndex,
  );
  // A heredoc's text can come after the end of the method that starts it.
  return (place) => {
    const { startIndex, endIndex } = nameIn(place).node;
    return endIndex > scope.endIndex || saysOne(startIndex, endIndex);
  };
}

/** How the caller keys and describes what a write gives. */
export interface ValuesOfFile extends KeysOfFile {
  readonly keyOfValue: (value: RbNode) => string;
  /** The value is null for a write that doesn't say what the name gets. */
  readonly describe: (
    write: LocalWrite,
  ) => Pick<NameWrite, "value" | "placeholder" | "construction">;
}

/** States what each read of the names has, under the read's own key. */
export function stateRewrittenReads(
  db: Database,
  { names, points, nameOfRead }: RewrittenNames,
  file: ValuesOfFile,
): void {
  const given = new Map<string, { write: LocalWrite; key: string }>();
  for (const [key, { writes }] of names) {
    for (const write of writes) {
      given.set(keyOfPlace(placeOf(write), file), { write, key });
    }
  }
  const values = new NameValues(points, {
    describe: (point) => {
      const write = given.get(point)?.write;
      if (write === undefined) {
        return { isStated: false, placeholder: false, construction: null };
      }
      const { value, placeholder, construction } = file.describe(write);
      // An entry of `*args` is an argument, and the source writes no expression for it either.
      const isArgument = write.value === null && value !== null;
      return {
        isStated: write.fromParameter || value !== null,
        placeholder,
        construction,
        isPassed: write.fromParameter || isArgument,
      };
    },
    // What a parameter gets is on the name's own key, where the callers and the loops state it.
    valueOf: (point) => {
      const { write, key } = given.get(point) ?? { write: null, key: point };
      if (write === null || write.fromParameter) {
        return key;
      }
      return write.value === null
        ? (file.describe(write).value ?? key)
        : file.keyOfValue(write.value);
    },
  });
  for (const read of points.reads.keys()) {
    values.stateRead(db, read, read);
    db.add("readsName", [read, nameOfRead.get(read) as string]);
  }
}

/** Whether the first thing a name has is what a caller or a loop gives it. */
export function startsAsParameter({ writes }: NameWrites): boolean {
  return writes.some((write) => write.fromParameter);
}

function nameIn(place: NamePlace): { node: RbNode; text: string } {
  return "groupName" in place
    ? { node: place.match, text: place.groupName }
    : { node: place, text: place.text };
}

function placeOf({ target, name }: LocalWrite): NamePlace {
  return target.type === "binary" ? { groupName: name, match: target } : target;
}

/** Two groups of one regular expression are written at the same node, so their key has the name too. */
function keyOfPlace(place: NamePlace, { keyOfNode }: KeysOfFile): string {
  return "groupName" in place
    ? `${keyOfNode(place.match)}#${place.groupName}`
    : keyOfNode(place);
}

const groupId = (owner: RbNode | null, name: string): string =>
  `${owner?.id ?? ""} ${name}`;

/** The names a scope and the lambdas walked with it write more than once, and the names of the lambdas it assigns. */
function writesWalkedWith(
  scope: RbNode | null,
  tree: RbTree,
  file: KeysOfFile,
): { groups: Map<string, Group>; functionNames: ReadonlySet<string> } {
  const groups = new Map<string, Group>();
  const functionNames = new Set<string>();
  for (const definition of [scope, ...lambdasWalkedWith(scope, tree)]) {
    const body = definition === null ? tree.rootNode : statementsOf(definition);
    for (const group of body === null ? [] : collectWrites(definition, body)) {
      if (group.writes.length > 1 && !isConstant(group)) {
        const key = file.keyOfName(group);
        groups.set(groupId(group.owner, group.name), {
          ...group,
          key,
          variables: variablesOf(group, key),
        });
      }
      if (group.writes.some(({ value }) => value !== null && isLambda(value))) {
        functionNames.add(group.name);
      }
    }
  }
  return { groups, functionNames };
}

const lambdasByTree = new WeakMap<RbTree, NodeMap<RbNode[]>>();

/** The arrow lambdas in a scope that share its locals. */
function lambdasWalkedWith(scope: RbNode | null, tree: RbTree): RbNode[] {
  let byScope = lambdasByTree.get(tree);
  if (byScope === undefined) {
    byScope = new NodeMap();
    // Few files write an arrow, and finding that out from the text is quicker than looking at every node.
    const lambdas = tree.source.includes("->")
      ? tree.rootNode.descendantsOfType(LAMBDA_TYPE)
      : [];
    for (const lambda of lambdas) {
      const around = walkedScopeOf(lambda) ?? tree.rootNode;
      if (around !== lambda) {
        byScope.set(around, [...(byScope.get(around) ?? []), lambda]);
      }
    }
    lambdasByTree.set(tree, byScope);
  }
  return byScope.get(scope ?? tree.rootNode) ?? [];
}

const isConstant = ({ writes }: NameWrites): boolean =>
  writes.some((write) => write.target.type === "constant");

/** Whether a value is an arrow lambda, or a `lambda { }` or `proc { }`, in a statement that gives it its name. */
function isLambda(value: RbNode): boolean {
  const body = value.type === LAMBDA_TYPE ? value : field(value, "block");
  return body !== null && nameOfLambda(body) !== null;
}

/** A name's variables, in the order the source starts them. */
function variablesOf(group: NameWrites, key: string): Variable[] {
  const variables: Variable[] = [];
  for (const write of group.writes) {
    if (variableIn(variables, write.target) === null) {
      variables.push({
        id: `${key} ${variables.length}`,
        home: homeOf(write, group.owner),
        from: write.target.startIndex,
      });
    }
  }
  return variables;
}

const variableAt = ({ variables }: Group, node: RbNode): Variable | null =>
  variableIn(variables, node);

/**
 * The variable a name is at a node. One starts only where none before it
 * is seen, so the last to start before the node is the one candidate.
 */
function variableIn(
  variables: readonly Variable[],
  node: RbNode,
): Variable | null {
  let last = variables.length - 1;
  while (last >= 0 && (variables[last] as Variable).from > node.startIndex) {
    last--;
  }
  const found = variables[last] ?? null;
  return found === null || found.home === null || contains(found.home, node)
    ? found
    : null;
}

/** The body a variable first written here ends with. */
function homeOf(write: LocalWrite, owner: RbNode | null): RbNode | null {
  if (owner !== null && BLOCK_TYPES.has(owner.type)) {
    return owner;
  }
  if (write.fromParameter) {
    return owner?.type === LAMBDA_TYPE ? owner : null;
  }
  const around = blocksAround.of(write.target);
  return around !== null && BLOCK_TYPES.has(around.type) ? around : null;
}

const blocksAround = new EnclosingNodes<RbNode>(
  new Set([...OWN_BODY_TYPES, ...BLOCK_TYPES]),
);
