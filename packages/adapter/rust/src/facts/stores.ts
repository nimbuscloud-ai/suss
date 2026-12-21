/**
 * Writes to a field or an entry rather than to a name: `job.retries = 3`
 * and `slots[at] = handler`.
 *
 * A field written through a local that a `let` in the same function
 * declares settles the way the local's own writes do, once the file is
 * walked, and is a store through that local. A method writing through
 * `self` stores on its receiver. Any other field write, through a
 * parameter, a captured local or a chain of fields, is unplaced, so a
 * question about where a value goes still finds it.
 */

import {
  NAMED_STORE_NAME,
  RECEIVER_STORE_NAME,
  UNPLACED_STORE_NAME,
  valueLeftByWrites,
  writesRunInOrder,
} from "@suss/resolution";

import { identifierName } from "../modules.js";
import { nodeKey, outerOf, valueKeyOf } from "./keys.js";
import { constructionText, localNamed, NAME_READS } from "./names.js";
import { enclosingFunction, valuesIn } from "./values.js";

import type { Database } from "@suss/datalog";
import type { NameReads, NameWrite } from "@suss/resolution";
import type { RustNode } from "../parser.js";
import type { RustFactContext } from "./names.js";

/** A field read written the same way twice is the same field, as a name is the same name. */
const FIELD_READS: NameReads<RustNode> = {
  ...NAME_READS,
  nameTypes: new Set(["field_expression"]),
};

/** A value written on the right of an assignment, and its key. */
interface Written {
  readonly key: string;
  readonly node: RustNode;
}

interface FieldWrite {
  readonly value: Written;
  readonly at: RustNode;
  readonly direct: boolean;
}

/** The writes a function makes to one field through one local. */
interface FieldGroup {
  readonly owner: string;
  readonly field: string;
  readonly spelling: string;
  readonly list: RustNode;
  readonly writes: FieldWrite[];
}

function describe(write: FieldWrite): NameWrite {
  return {
    value: write.value.key,
    placeholder: write.value.node.text === "None",
    construction: constructionText(write.value.node),
    narrowsName: false,
  };
}

/** Every field one file writes through a local, kept until the file is walked. */
export class FieldWrites {
  private readonly groups = new Map<string, FieldGroup>();

  add(group: Omit<FieldGroup, "writes">, write: FieldWrite): void {
    const key = `${group.owner} ${group.field}`;
    const known = this.groups.get(key) ?? { ...group, writes: [] };
    known.writes.push(write);
    this.groups.set(key, known);
  }

  /**
   * What each field ends up with. It is a store through the local only
   * when the writes settle the way a local's do, and every write left
   * over is unplaced.
   */
  emit(db: Database): void {
    for (const group of this.groups.values()) {
      const settled = valueLeftByWrites(
        group.writes.map(describe),
        writesRunInOrder(group.list, group.spelling, group.writes, FIELD_READS),
      );
      if (settled !== null) {
        db.add("storesProperty", [
          group.owner,
          group.field,
          settled,
          NAMED_STORE_NAME,
        ]);
      }

      for (const write of group.writes) {
        if (write.value.key !== settled) {
          db.add("storesProperty", [
            group.owner,
            group.field,
            write.value.key,
            UNPLACED_STORE_NAME,
          ]);
        }
      }
    }
  }
}

/** Where a climb from a binding stops looking for its `let`: the binding belongs to a parameter, an arm, a loop or a condition. */
const BINDING_SCOPES: ReadonlySet<string> = new Set([
  "parameter",
  "closure_parameters",
  "match_arm",
  "for_expression",
  "let_condition",
  "block",
]);

/** The `let` that declares a binding, or null for a parameter or a binding a `match`, a loop or an `if let` makes. */
function letOf(binding: RustNode): RustNode | null {
  const at = outerOf(binding);
  if (at === null || BINDING_SCOPES.has(at.type)) {
    return null;
  }
  return at.type === "let_declaration" ? at : letOf(at);
}

function sameNode(
  ctx: RustFactContext,
  a: RustNode | null,
  b: RustNode | null,
): boolean {
  return (
    a !== null &&
    b !== null &&
    nodeKey(ctx.file.path, a) === nodeKey(ctx.file.path, b)
  );
}

/** The local a read refers to when a `let` in `fn` itself declares it, with the block the `let` is in. */
function letLocalOf(
  ctx: RustFactContext,
  read: RustNode,
  fn: RustNode | null,
): { key: string; list: RustNode } | null {
  const [local, ...others] = localNamed(ctx, read, read.text) ?? [];
  if (
    local?.kind !== "local" ||
    local.node === undefined ||
    others.length > 0
  ) {
    return null;
  }
  const statement = letOf(local.node);
  const list = statement?.parent ?? null;
  return statement !== null &&
    list !== null &&
    sameNode(ctx, enclosingFunction(statement), fn)
    ? { key: local.key, list }
    : null;
}

/** The method a write through `self` is in, when the function around it takes `self`. */
function receiverMethodOf(fn: RustNode | null): RustNode | null {
  const takesSelf =
    fn?.type === "function_item" &&
    (fn
      .childForFieldName("parameters")
      ?.namedChildren.some(
        (parameter) => parameter.type === "self_parameter",
      ) ??
      false);
  return takesSelf ? fn : null;
}

/** A field written: what it is read off, its name, and the whole `job.retries` as written. */
interface FieldTarget {
  readonly operand: RustNode;
  readonly name: string;
  readonly spelling: string;
}

/** `job.retries = v`, through `self`, through a local the function declares, or through anything else. */
function storeField(
  ctx: RustFactContext,
  assignment: RustNode,
  { operand, name, spelling }: FieldTarget,
  value: Written,
): void {
  const fn = enclosingFunction(assignment);
  const method = operand.type === "self" ? receiverMethodOf(fn) : null;
  if (method !== null) {
    ctx.db.add("storesProperty", [
      nodeKey(ctx.file.path, method),
      name,
      value.key,
      RECEIVER_STORE_NAME,
    ]);
    return;
  }

  const local =
    operand.type === "identifier" ? letLocalOf(ctx, operand, fn) : null;
  if (local === null) {
    ctx.db.add("storesProperty", [
      valueKeyOf(ctx.file.path, operand),
      name,
      value.key,
      UNPLACED_STORE_NAME,
    ]);
    return;
  }
  const at =
    assignment.parent?.type === "expression_statement"
      ? assignment.parent
      : assignment;
  ctx.stores.add(
    { owner: local.key, field: name, spelling, list: local.list },
    { value, at, direct: sameNode(ctx, at.parent, local.list) },
  );
}

/** Where an assignment puts its value when the target is a field or an entry rather than a name. */
const STORE_TARGETS: Readonly<
  Record<
    string,
    (
      ctx: RustFactContext,
      assignment: RustNode,
      target: RustNode,
      value: Written,
    ) => void
  >
> = {
  field_expression: (ctx, assignment, target, value) => {
    const operand = target.childForFieldName("value");
    const field = target.childForFieldName("field");
    if (operand !== null && field !== null) {
      const name = identifierName(field.text);
      storeField(
        ctx,
        assignment,
        { operand, name, spelling: target.text },
        value,
      );
    }
  },
  index_expression: (ctx, _assignment, target, value) => {
    const [container] = valuesIn(target);
    if (container !== undefined) {
      ctx.db.add("holdsUnderKey", [
        valueKeyOf(ctx.file.path, container),
        value.key,
      ]);
    }
  },
};

/**
 * What an assignment writes to a field or an entry. `x.f += 1` still
 * assigns the field, so a read chain counts it as a write, but it states
 * no value the field ends up with.
 */
export function emitStore(ctx: RustFactContext, assignment: RustNode): void {
  const target = assignment.childForFieldName("left");
  const right = assignment.childForFieldName("right");
  const store =
    target === null || !Object.hasOwn(STORE_TARGETS, target.type)
      ? undefined
      : STORE_TARGETS[target.type];
  if (target === null || right === null || store === undefined) {
    return;
  }
  const value = { key: valueKeyOf(ctx.file.path, right), node: right };
  ctx.db.add("assigns", [nodeKey(ctx.file.path, target), value.key]);
  if (assignment.type === "assignment_expression") {
    store(ctx, assignment, target, value);
  }
}
