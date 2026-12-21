import { beforeAll, describe, expect, it } from "vitest";

import { parseRustSync, preloadRustGrammar } from "../parser.js";
import { argumentKinds, armsOf } from "./rules.js";

beforeAll(async () => {
  await preloadRustGrammar();
});

function kinds(definition: string, count: number) {
  const [macro] = parseRustSync(definition).rootNode.namedChildren;
  return macro === undefined ? [] : argumentKinds(armsOf(macro), count);
}

describe("argumentKinds", () => {
  it("reads an argument every arm takes as a pattern, a type or a path, and any other as a value", () => {
    const rules = `macro_rules! expect_reply {
      ($value:expr, $want:pat, $also:pat_param, $kind:ty, $at:path, $name:ident, $any:tt) => {};
    }`;
    expect(kinds(rules, 7)).toEqual([
      "value",
      "pattern",
      "pattern",
      "type",
      "type",
      "value",
      "value",
    ]);
  });

  it("counts only the arms that take as many arguments as the call writes", () => {
    const rules = `macro_rules! expect_reply {
      ($value:expr) => {};
      ($value:expr, $want:pat) => {};
      ($value:ty, $want:expr, $more:expr) => {};
    }`;
    expect(kinds(rules, 2)).toEqual(["value", "pattern"]);
    expect(kinds(rules, 4)).toEqual(["value", "value", "value", "value"]);
  });

  it("reads an argument as a value where arms disagree, from a repetition on, or with tokens beside the binding", () => {
    const rules = `macro_rules! expect_reply {
      ($value:expr, $want:pat) => {};
      ($value:expr, $want:expr) => {};
      ($kind:ty, $($rest:tt)*) => {};
      (@inner $kind:ty) => {};
    }`;
    expect(kinds(rules, 2)).toEqual(["value", "value"]);
    expect(kinds(rules, 1)).toEqual(["value"]);
  });
});
