import { describe, expect, it } from "vitest";

import { parseGo } from "../parser.js";
import { jumpTargetOf, ownNodesOfType } from "./syntax.js";

import type { GoNode } from "../parser.js";

/** The range clause of the loop a jump leaves, or null when it leaves nothing. */
function leftLoop(jump: GoNode | undefined): string | null | undefined {
  if (jump === undefined) {
    return undefined;
  }
  const target = jumpTargetOf(jump);
  return target === null
    ? null
    : (target.namedChildren.find((child) => child.type === "range_clause")
        ?.text ?? target.type);
}

describe("the nodes of a function's own body", () => {
  it("leaves what is written in a function literal to the literal, also in one after another and one in another", async () => {
    const tree = await parseGo(`package p

func f() {
	one()
	go func() {
		two()
		func() { three() }()
		four()
	}()
	five(func() { six() }, seven())
	eight()
}
`);
    const [f] = tree.rootNode.descendantsOfType("function_declaration");
    const [outer] = tree.rootNode.descendantsOfType("func_literal");
    const calls = (root: GoNode | undefined) =>
      root === undefined
        ? []
        : ownNodesOfType(root, new Set(["call_expression"])).map(
            (call) => /^\w+/.exec(call.text)?.[0],
          );

    expect(calls(f)).toEqual(["one", "func", "five", "seven", "eight"]);
    expect(calls(outer)).toEqual(["two", "func", "four"]);
    expect(ownNodesOfType(f as GoNode, new Set(["func_literal"])).length).toBe(
      2,
    );
  });
});

describe("the statement a jump leaves", () => {
  it("is the innermost loop for a continue in a switch, and the loop its label is written on", async () => {
    const tree = await parseGo(`package p

func f(rows [][]int) {
outer:
	for _, row := range rows {
		for _, v := range row {
			switch v {
			case 0:
				continue
			case 1:
				continue outer
			}
		}
	}
}
`);
    const [plain, labeled] =
      tree.rootNode.descendantsOfType("continue_statement");

    expect(leftLoop(plain)).toBe("_, v := range row");
    expect(leftLoop(labeled)).toBe("_, row := range rows");
  });

  it("is nothing for a break with no loop or switch around it in its function, which Go does not compile", async () => {
    const tree = await parseGo(`package p

func f(rows []int) {
outer:
	for range rows {
		go func() {
			break
		}()
		go func() {
			break outer
		}()
	}
}
`);
    const [plain, labeled] = tree.rootNode.descendantsOfType("break_statement");

    expect(leftLoop(plain)).toBeNull();
    expect(leftLoop(labeled)).toBeNull();
  });
});
