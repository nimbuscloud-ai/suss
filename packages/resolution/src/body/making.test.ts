import { describe, expect, it } from "vitest";

import { listingOf } from "./listingOf.js";
import { MadeBody } from "./madeBody.js";
import { added, at, BodyMaking, Exit, isTrue, written } from "./making.js";

import type { Expression, Place } from "./body.js";

const HERE = { startIndex: 0, endIndex: 0 };

/** A language where a word reads a variable, `name()` is a call, and `name?` needs a branch before it. */
class Words extends BodyMaking<string> {
  constructor(protected readonly body: MadeBody) {
    super();
  }

  protected placeOf(): Place {
    return at(HERE);
  }

  expression(word: string): Expression {
    if (word.endsWith("()")) {
      return {
        kind: "call",
        ...at(HERE),
        callee: this.expression(word.slice(0, -2)),
        args: [],
        constructs: false,
        runs: "now",
        writtenAs: "call",
      };
    }
    if (word.endsWith("?")) {
      const read = this.readable(this.expression(word.slice(0, -1)));
      this.push({
        kind: "if",
        ...added(HERE),
        test: isTrue(at(HERE), read()),
        steps: [],
        otherwise: [],
      });
      return read();
    }
    return {
      kind: "read",
      ...at(HERE),
      variable: { name: word, declaredBy: this.body, nth: 0, isMember: false },
    };
  }

  run(value: Expression): void {
    this.push({ kind: "run", ...written(HERE), value });
  }
}

function made(work: (making: Words) => void): string[] {
  const body = new MadeBody({
    kind: "file",
    startsAt: 0,
    around: "words",
    takesListApart: false,
    starts: "atTheCall",
    isAsync: false,
    contents: (self) => {
      const making = new Words(self);
      return {
        receiver: null,
        parameters: [],
        returnType: null,
        steps: making.steps(() => work(making)),
      };
    },
  });
  return listingOf(body).split("\n");
}

describe("several expressions in order", () => {
  it("leaves them alone when none needs a step", () => {
    expect(
      made((making) => {
        making.inOrder(["a", "b()"]).forEach((one) => making.run(one));
      }),
    ).toEqual(["  run a", "  run b()"]);
  });

  it("keeps what runs before a step in a variable", () => {
    expect(
      made((making) => {
        making.inOrder(["a()", "b?", "c()"]).forEach((one) => making.run(one));
      }),
    ).toEqual([
      "~ write t2 = a()",
      "~ write t1 = b",
      "~ if t1 is true",
      "  run t2",
      "  run t1",
      "  run c()",
    ]);
  });

  it("keeps a value once, and a text not at all", () => {
    expect(
      made((making) => {
        const once = making.kept(making.expression("a()"));
        making.run(making.kept(once));
        making.run(making.readable(once)());
        making.run(
          making.kept({ kind: "literal", ...at(HERE), is: "text", text: "b" }),
        );
      }),
    ).toEqual(["~ write t1 = a()", "  run t1", "  run t1", '  run "b"']);
  });

  it("gives an unknown where there's no place for a step", () => {
    expect(
      made((making) => {
        making.run(making.withoutSteps("a?"));
      }),
    ).toEqual(["  run unknown(a, t1, t1)"]);
  });
});

describe("a test with two parts", () => {
  const both =
    (second: string) =>
    (making: Words): void => {
      const test = (word: string) => isTrue(at(HERE), making.expression(word));
      const whole = making.bothTests("every", at(HERE), test("a"), () =>
        test(second),
      );
      making.push({
        kind: "if",
        ...written(HERE),
        test: whole,
        steps: [],
        otherwise: [],
      });
    };

  it("stays one test when the second part only reads", () => {
    expect(made(both("b"))).toEqual(["  if (a is true and b is true)"]);
  });

  it("is a branch when the second part calls something", () => {
    expect(made(both("b()"))).toEqual([
      "~ write t1 = a",
      "~ if t1 is true",
      "  ~ write t1 = b()",
      "  if t1 is true",
    ]);
  });
});

describe("an exit", () => {
  it("makes a block once something leaves it", () => {
    expect(
      made((making) => {
        const used = new Exit(at(HERE));
        const unused = new Exit(at(HERE));
        const steps = making.steps(() => {
          making.run(making.expression("a()"));
          making.push(used.leave(written(HERE)));
        });
        expect([used.isUsed, unused.isUsed]).toEqual([true, false]);
        making.push(...unused.around(used.around(steps)));
      }),
    ).toEqual(["~ block A", "    run a()", "    leave A"]);
  });

  it("is where the steps so far have ended", () => {
    made((making) => {
      expect(making.hasLeft).toBe(false);
      making.push(new Exit(at(HERE)).leave(written(HERE)));
      expect(making.hasLeft).toBe(true);
    });
  });
});
