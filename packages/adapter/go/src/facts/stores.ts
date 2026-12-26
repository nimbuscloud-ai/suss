/**
 * Writes to a field or an entry rather than to a name: `job.Retries = 3`
 * and `registry[name] = h`.
 *
 * A field written through a name the function declares is settled the
 * way a name's own writes are, once the whole function is read, and
 * stated as a store through that name, or as the method's when it is the
 * method's pointer receiver. Any other field write, through a parameter
 * or a chain of fields, is stated as unplaced, so a question about where
 * a value goes still finds it. An entry written under a key the program
 * works out is an entry the container is given under some key.
 */

import {
  NAMED_STORE_NAME,
  RECEIVER_STORE_NAME,
  UNPLACED_STORE_NAME,
  valueLeftByWrites,
  writesRunInOrder,
} from "@suss/resolution";

import {
  constructionText,
  enclosingFunction,
  FUNCTION_TYPES,
  localDeclarationOf,
  NAME_READS,
  nodeKey,
  readName,
  statementListOf,
  valueKeyOf,
} from "./names.js";

import type { Database } from "@suss/datalog";
import type { NameReads, NameWrite } from "@suss/resolution";
import type { GoNode } from "../parser.js";
import type { GoFactContext, GoFileNames, WrittenValue } from "./names.js";

/** A field read written the same way twice is the same field, as a name is the same name. */
const SELECTOR_READS: NameReads<GoNode> = {
  ...NAME_READS,
  nameTypes: new Set(["selector_expression"]),
};

interface FieldWrite {
  readonly value: WrittenValue;
  readonly at: GoNode;
  readonly direct: boolean;
}

/** `job.Retries` written to, with its two parts. */
interface FieldTarget {
  readonly selector: GoNode;
  readonly operand: GoNode;
  readonly field: GoNode;
}

/** The writes one function makes to one field through one name. */
interface FieldWrites {
  /** The key of the name. */
  readonly owner: string;
  /** The method whose receiver the name is, by its key, or null for a variable. */
  readonly method: string | null;
  readonly field: string;
  readonly spelling: string;
  readonly list: GoNode | null;
  readonly writes: FieldWrite[];
}

/** Whether `operand` is a name declared in `fn` itself, rather than a parameter or a name from outside it. */
function declaredIn(file: GoFileNames, operand: GoNode, fn: GoNode): boolean {
  if (operand.type !== "identifier") {
    return false;
  }
  const read = readName(file, operand);
  if (read.kind !== "local" || read.declaration.kind !== "variable") {
    return false;
  }
  const declaring = FUNCTION_TYPES.has(read.scope.type)
    ? read.scope
    : enclosingFunction(read.scope);
  return declaring?.id === fn.id;
}

/** The method whose pointer receiver `operand` is, in its body or a closure there. No caller sees a write to any other receiver, which is a copy. */
function methodReceivedBy(operand: GoNode): GoNode | null {
  const read =
    operand.type === "identifier" ? localDeclarationOf(operand) : null;
  if (read?.declaration.kind !== "receiver") {
    return null;
  }
  const receiver = read.scope.childForFieldName("receiver")?.namedChildren[0];
  const type = receiver?.childForFieldName("type")?.type;
  return type === "pointer_type" ? read.scope : null;
}

function describe(write: FieldWrite): NameWrite {
  return {
    value: write.value.key,
    placeholder: write.value.node.type === "nil",
    construction: constructionText(write.value.node),
    narrowsName: false,
  };
}

/** Every field write of one package, kept until each function is read whole. */
export class PropertyWrites {
  private readonly groups = new Map<string, FieldWrites>();

  /**
   * What an assignment writes to fields and entries. `x.f += 1` still
   * assigns the field, so a read chain counts it as a write, but it
   * states no value the field ends up with.
   */
  collect(ctx: GoFactContext, statement: GoNode): void {
    const targets = statement.childForFieldName("left")?.namedChildren ?? [];
    const values = statement.childForFieldName("right")?.namedChildren ?? [];
    const plain = statement.childForFieldName("operator")?.text === "=";
    targets.forEach((target, index) => {
      const store = STORE_TARGETS[target.type];
      const written = values.length === targets.length ? values[index] : null;
      if (store === undefined || written === null || written === undefined) {
        return;
      }
      const value = {
        key: valueKeyOf(ctx.file, written),
        node: written,
        part: null,
      };
      ctx.db.add("assigns", [nodeKey(ctx.file.path, target), value.key]);
      if (plain) {
        store(this, ctx, statement, target, value);
      }
    });
  }

  /** `job.Retries = v`, through a name `fn` declares or receives, kept to settle with the function's other writes to it. */
  addNamed(
    ctx: GoFactContext,
    fn: GoNode,
    statement: GoNode,
    { selector, operand, field }: FieldTarget,
    value: WrittenValue,
  ): void {
    const owner = valueKeyOf(ctx.file, operand);
    const fnKey = nodeKey(ctx.file.path, fn);
    const key = `${fnKey} ${owner} ${field.text}`;
    const list = statementListOf(fn);
    const isReceiver = methodReceivedBy(operand) !== null;
    const group = this.groups.get(key) ?? {
      owner,
      method: isReceiver ? fnKey : null,
      field: field.text,
      spelling: selector.text,
      list,
      writes: [],
    };
    group.writes.push({
      value,
      at: statement,
      direct: list !== null && statement.parent === list,
    });
    this.groups.set(key, group);
  }

  /**
   * What each field a function writes through a name ends up with. It is
   * a store through the name only when the writes settle the way a
   * name's do, and every write left over is unplaced. Every write through
   * a receiver is a store when they don't settle, so a reader finds several.
   */
  emit(db: Database): void {
    for (const group of this.groups.values()) {
      const described = group.writes.map(describe);
      const settled = valueLeftByWrites(
        described,
        writesRunInOrder(
          group.list,
          group.spelling,
          group.writes,
          SELECTOR_READS,
        ),
      );
      const { method } = group;
      const everyValue = group.writes.map((write) => write.value.key);
      const unsettled = method === null ? [] : everyValue;
      const stored = settled === null ? unsettled : [settled];
      for (const value of stored) {
        db.add("storesProperty", [
          method ?? group.owner,
          group.field,
          value,
          method === null ? NAMED_STORE_NAME : RECEIVER_STORE_NAME,
        ]);
      }

      for (const write of group.writes) {
        if (!stored.includes(write.value.key)) {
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

/** Where an assignment puts its value when the target is a field or an entry rather than a name. */
const STORE_TARGETS: Partial<
  Record<
    string,
    (
      stores: PropertyWrites,
      ctx: GoFactContext,
      statement: GoNode,
      target: GoNode,
      value: WrittenValue,
    ) => void
  >
> = {
  selector_expression: (stores, ctx, statement, target, value) => {
    const operand = target.childForFieldName("operand");
    const field = target.childForFieldName("field");
    const fn = enclosingFunction(statement);
    if (operand === null || field === null) {
      return;
    }

    const isOwn = fn !== null && declaredIn(ctx.file, operand, fn);
    const settledIn = isOwn ? fn : methodReceivedBy(operand);
    if (settledIn !== null) {
      stores.addNamed(
        ctx,
        settledIn,
        statement,
        { selector: target, operand, field },
        value,
      );
      return;
    }
    ctx.db.add("storesProperty", [
      valueKeyOf(ctx.file, operand),
      field.text,
      value.key,
      UNPLACED_STORE_NAME,
    ]);
  },
  index_expression: (_stores, ctx, _statement, target, value) => {
    const container = target.childForFieldName("operand");
    if (container !== null) {
      ctx.db.add("holdsUnderKey", [valueKeyOf(ctx.file, container), value.key]);
    }
  },
};
