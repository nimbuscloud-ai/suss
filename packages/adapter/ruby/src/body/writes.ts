/** Ruby's assignments, and what defines a method or a class. */

import { added, at, isTrue, not, readOf, written } from "@suss/resolution/body";

import { field } from "../ast.js";
import { methodDefined } from "./calls.js";
import {
  callFunction,
  classValue,
  functionValue,
  methodOfSelf,
} from "./functions.js";
import { type Making, partsOf } from "./making.js";
import { listOf } from "./records.js";
import { assign, targetOf, unknown } from "./targets.js";
import { isSafe } from "./tests.js";
import { literal } from "./texts.js";

import type { Expression, Target } from "@suss/resolution/body";
import type { RbNode } from "../parser.js";
import type { GivesValue } from "./making.js";

/** `total = 3`. Its value is what the right side gave, whatever the target did with it. */
export const assignment: GivesValue = (node, to, making) => {
  const [left, right] = [field(node, "left"), field(node, "right")];
  if (left === null || right === null) {
    return;
  }
  mayWrite(left, making, () => {
    const value =
      right.type === "splat_argument"
        ? listOf(right, [right], making)
        : making.expression(right);
    if (to === "nowhere") {
      assign(left, value, written(node), making);
      return;
    }
    const read = making.readable(value);
    assign(left, read(), written(node), making);
    making.deliver(read(), to, node);
  });
};

/** `user&.name = find(id)` runs nothing when `user` is `nil`. */
function mayWrite(target: RbNode, making: Making, write: () => void): void {
  if (!isSafe(target)) {
    write();
    return;
  }
  making.push({
    kind: "unknown",
    ...written(target),
    steps: making.steps(write),
  });
}

/** The operators that write only when the value so far says so. */
const WRITES_WHEN: Readonly<Record<string, boolean>> = {
  "||=": false,
  "&&=": true,
};

/**
 * `total += 1` and `@user ||= find_user`. The object and the key run once,
 * and so does the read of the place, also when somebody uses the value.
 */
export const operatorAssignment: GivesValue = (node, to, making) => {
  const [left, right] = [field(node, "left"), field(node, "right")];
  if (left === null || right === null) {
    return;
  }
  const operator = field(node, "operator")?.text ?? "";
  const writesWhen = WRITES_WHEN[operator];
  mayWrite(left, making, () => {
    const place = readAndWrite(left, making);
    const result = to === "nowhere" ? null : making.temporary();
    const write = (value: Expression): void => {
      if (result !== null) {
        making.writeAdded(result, value);
      }
      making.push({
        kind: "write",
        ...written(node),
        to: place.write(),
        value: result === null ? value : readOf(result, value),
        changesValue: false,
      });
    };

    if (writesWhen === undefined) {
      const operands = making.eachInOrder([
        place.read,
        () => making.expression(right),
      ]);
      write({
        kind: "operator",
        ...at(node),
        operator: operator.replace(/=$/, ""),
        operands,
      });
    } else {
      const before = place.read();
      if (result !== null) {
        making.writeAdded(result, before);
      }
      const so = isTrue(
        at(left),
        result === null ? before : readOf(result, before),
      );
      making.push({
        kind: "if",
        ...added(node),
        test: writesWhen ? so : not(at(left), so),
        steps: making.steps(() => write(making.expression(right))),
        otherwise: [],
      });
    }

    if (result !== null) {
      making.deliver(readOf(result, at(node)), to, node);
    }
  });
};

interface ReadAndWrite {
  readonly write: () => Target;
  readonly read: () => Expression;
}

function readAndWrite(target: RbNode, making: Making): ReadAndWrite {
  const place = targetOf(target, making);
  if (target.type === "call" && place.kind === "member") {
    const object = making.readable(place.object);
    const again = () => ({ ...place, object: object() });
    // `user.total += 1` calls `total` and then `total=`.
    return { write: again, read: () => callFunction(target, again(), []) };
  }
  if (place.kind === "element") {
    const object = making.readable(place.object);
    const index = making.readable(place.index);
    const again = () => ({ ...place, object: object(), index: index() });
    return { write: again, read: again };
  }
  return {
    write: () => targetOf(target, making),
    read: () => making.expression(target),
  };
}

// ---------------------------------------------------------------------------
// Methods and classes
// ---------------------------------------------------------------------------

/** `def total` gives the symbol `:total`, as `private def total` uses. */
export const method: GivesValue = (node, to, making) => {
  const name = field(node, "name");
  if (name === null) {
    return;
  }
  const object = field(node, "object");
  const variable = methodDefined(name.text, making);
  const value = functionValue(node, making);
  if (object !== null) {
    making.push({
      kind: "write",
      ...written(node),
      to: {
        kind: "member",
        ...at(name),
        object: making.withoutSteps(object),
        name: name.text,
      },
      value,
      changesValue: false,
    });
  } else if (variable !== null) {
    making.push({
      kind: "write",
      ...written(node),
      to: { kind: "read", ...at(name), variable },
      value,
      changesValue: false,
    });
  }
  making.deliver(literal(node, "symbol", name.text), to, node);
};

/** `class Order` always writes `Order`, whether it was there or not. */
export const classOrModule: GivesValue = (node, to, making) => {
  const name = field(node, "name");
  const value = classValue(node, making);
  if (name === null) {
    making.push({ kind: "run", ...written(node), value });
  } else {
    making.push({
      kind: "write",
      ...written(node),
      to: targetOf(name, making),
      value,
      changesValue: false,
    });
  }
  if (to !== "nowhere") {
    making.deliver(unknown(node), to, node);
  }
};

/** `alias total sum` gives `total` the method that `sum` is now. */
export const alias: GivesValue = (node, _to, making) => {
  const [name, other] = [field(node, "name"), field(node, "alias")];
  if (name === null || other === null) {
    return;
  }
  const isGlobal = name.type === "global_variable";
  const variable = methodDefined(name.text, making);
  const before = methodDefined(other.text, making);
  if (!isGlobal && variable === null) {
    return;
  }
  making.push({
    kind: "write",
    ...written(node),
    to:
      variable === null
        ? targetOf(name, making)
        : { kind: "read", ...at(name), variable },
    value: valueOfAlias(other, before, making),
    changesValue: false,
  });
};

function valueOfAlias(
  other: RbNode,
  before: ReturnType<typeof methodDefined>,
  making: Making,
): Expression {
  if (other.type === "global_variable") {
    return making.expression(other);
  }
  return before === null
    ? methodOfSelf(other, other.text, making)
    : { kind: "read", ...at(other), variable: before };
}

/** `undef total` */
export const undefine: GivesValue = (node, _to, making) => {
  for (const name of partsOf(node)) {
    const variable = methodDefined(name.text, making);
    if (variable !== null) {
      making.push({
        kind: "unset",
        ...written(node),
        what: { kind: "read", ...at(name), variable },
      });
    }
  }
};
