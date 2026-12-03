import { describe, expect, it } from "vitest";

import { enumerateStructuredPaths, IdSet } from "@suss/extractor";

import { parseGo } from "../parser.js";
import { lowerGoBody, pathKeyOf } from "./lowering.js";

import type { ConditionInfo } from "@suss/extractor";
import type { GoNode } from "../parser.js";

interface Lowered {
  readonly fn: GoNode;
  /** The node of `type` whose text starts with `text`. */
  at(text: string, type?: string): GoNode;
  /** Each path to the node, one string per path. */
  pathsTo(node: GoNode): string[];
  fallthrough(): string[];
  unplaced(): string[];
}

const render = (path: readonly ConditionInfo<GoNode>[]): string =>
  path
    .map((one) =>
      one.polarity === "positive" ? one.sourceText : `not ${one.sourceText}`,
    )
    .join(", ");

const STATEMENT_TYPES = [
  "return_statement",
  "expression_statement",
  "short_var_declaration",
  "inc_statement",
];

/** Lowers the first function in `source`, with every return and every statement of `terminals`' types as a terminal. */
async function lower(
  source: string,
  ends: readonly string[] = [],
): Promise<Lowered> {
  const tree = await parseGo(`package p\n\n${source}`);
  const fn = tree.rootNode.namedChildren.find(
    (child) => child.type === "function_declaration",
  );
  if (fn === undefined) {
    throw new Error("no function");
  }
  const find = (text: string, type?: string): GoNode => {
    const found = fn
      .descendantsOfType(type === undefined ? STATEMENT_TYPES : [type])
      .find((node) => node.text.startsWith(text));
    if (found === undefined) {
      throw new Error(`no ${type ?? "statement"} ${text}`);
    }
    return found;
  };
  const terminals = fn.descendantsOfType(STATEMENT_TYPES);
  const lowered = lowerGoBody(fn, {
    terminals,
    endsByCall: new IdSet(ends.map((text) => find(text))),
  });
  const result = enumerateStructuredPaths({
    statements: lowered.statements,
    terminalsByStmt: lowered.terminalsByStmt,
  });
  return {
    fn,
    at: find,
    pathsTo: (node) => (result.byTerminal.get(node) ?? []).map(render),
    fallthrough: () => result.fallthrough.map(render),
    unplaced: () => lowered.unplacedBreaks.map((node) => node.text),
  };
}

describe("an if", () => {
  it("runs its initializer before the test, on every path through it", async () => {
    const at = await lower(`func f() int {
	if err := load(); err != nil {
		return 1
	}
	return 2
}`);

    expect(at.pathsTo(at.at("err := load()"))).toEqual([""]);
    expect(at.pathsTo(at.at("return 1"))).toEqual(["err != nil"]);
    expect(at.pathsTo(at.at("return 2"))).toEqual(["not err != nil"]);
  });

  it("nests an else if in the else arm, with its own initializer run only there", async () => {
    const at = await lower(`func f() int {
	if a {
		return 1
	} else if v, ok := m[k]; ok {
		return 2
	} else {
		return 3
	}
}`);

    expect(at.pathsTo(at.at("v, ok := m[k]"))).toEqual(["not a"]);
    expect(at.pathsTo(at.at("return 1"))).toEqual(["a"]);
    expect(at.pathsTo(at.at("return 2"))).toEqual(["not a, ok"]);
    expect(at.pathsTo(at.at("return 3"))).toEqual(["not a, not ok"]);
  });
});

describe("a switch with a tag", () => {
  it("tests the default last wherever it is written, and runs the next body after a fallthrough without its test", async () => {
    const at = await lower(`func f(x int) int {
	switch x {
	default:
		return 0
	case 1, 2:
		log()
		fallthrough
	case 3:
		return 3
	}
}`);

    expect(at.pathsTo(at.at("return 3"))).toEqual([
      "x == 1 || x == 2",
      "x == 3",
    ]);
    expect(at.pathsTo(at.at("return 0"))).toEqual([
      "not x == 1 || x == 2, not x == 3",
    ]);
    expect(at.fallthrough()).toEqual([]);
  });

  it("runs its initializer before the cases", async () => {
    const at = await lower(`func f() int {
	switch v := read(); v {
	case 1:
		return 1
	}
	return 2
}`);

    expect(at.pathsTo(at.at("v := read()"))).toEqual([""]);
    expect(at.pathsTo(at.at("return 1"))).toEqual(["v == 1"]);
  });

  it("lowers a fallthrough in the last case, which Go does not compile, as an empty case", async () => {
    const switchWith = (last: string): Promise<Lowered> =>
      lower(`func f(n int) int {
	switch n {
	case 1:
		return 1
	case 2:${last}
	}
	return 2
}`);
    const fallingOut = await switchWith("\n\t\tfallthrough");
    const empty = await switchWith("");

    expect(fallingOut.pathsTo(fallingOut.at("return 2"))).toEqual([
      "not n == 1",
    ]);
    expect(empty.pathsTo(empty.at("return 2"))).toEqual(["not n == 1"]);
  });
});

describe("a type switch with a fallthrough, which Go does not compile", () => {
  it("leaves the case the fallthrough ends without running the next one", async () => {
    const at = await lower(`func f(v any) int {
	switch v.(type) {
	case int:
		fallthrough
	case string:
		return 1
	}
	return 2
}`);

    expect(at.pathsTo(at.at("return 1"))).toEqual(["v is string"]);
    expect(at.pathsTo(at.at("return 2"))).toEqual([
      "v is int",
      "not v is int, not v is string",
    ]);
  });
});

describe("a switch with no tag", () => {
  it("reads as an else-if chain over its cases", async () => {
    const at = await lower(`func f(a, b, c bool) int {
	switch {
	case a:
		return 1
	case b, c:
		return 2
	}
	return 3
}`);

    expect(at.pathsTo(at.at("return 1"))).toEqual(["a"]);
    expect(at.pathsTo(at.at("return 2"))).toEqual(["not a, b || c"]);
    expect(at.pathsTo(at.at("return 3"))).toEqual(["not a, not b || c"]);
  });

  it("runs the default in the last else arm, and runs past a switch with no cases", async () => {
    const at = await lower(`func f(a bool) int {
	switch {
	}
	switch {
	default:
		return 2
	case a:
		return 1
	}
}`);

    expect(at.pathsTo(at.at("return 1"))).toEqual(["a"]);
    expect(at.pathsTo(at.at("return 2"))).toEqual(["not a"]);
    expect(at.fallthrough()).toEqual([]);
  });

  it("tests each case's own expression, and a case of several tests as the clause", async () => {
    const tree = await parseGo(`package p

func f(a, b, c bool) int {
	switch {
	case a:
		return 1
	case b, c:
		return 2
	}
	return 3
}
`);
    const fn = tree.rootNode.namedChildren.find(
      (child) => child.type === "function_declaration",
    ) as GoNode;
    const [chain] = lowerGoBody(fn).statements;
    expect(chain?.kind).toBe("if");
    if (chain?.kind !== "if") {
      return;
    }
    expect(chain.condition.expression?.type).toBe("identifier");
    const [second] = chain.elseBody ?? [];
    expect(second?.kind === "if" && second.condition.expression?.type).toBe(
      "expression_case",
    );
  });
});

describe("a break in a switch", () => {
  it("ends the switch and not the loop around it, from the end of a case or from an if in it", async () => {
    const at = await lower(`func f(xs []int, skip bool) int {
	for _, x := range xs {
		switch x {
		case 1:
			if skip {
				break
			}
			return 1
		case 2:
			break
		}
		use(x)
	}
	return 0
}`);

    expect(at.pathsTo(at.at("return 1"))).toEqual([
      "some iteration of: _, x := range xs, x == 1, not skip",
    ]);
    // The second case and no case at all both go on, so the engine folds them into one path.
    expect(at.pathsTo(at.at("use(x)"))).toEqual([
      "some iteration of: _, x := range xs, x == 1, skip",
      "some iteration of: _, x := range xs, not x == 1",
    ]);
    expect(at.unplaced()).toEqual([]);
  });

  it("skips the rest of the case from an if nested in another", async () => {
    const at = await lower(`func f(code int) int {
	switch code {
	case 4:
		if refresh != nil {
			if err = refresh(); err == nil {
				break
			}
		}
		return 1
	}
	return 2
}`);

    expect(at.pathsTo(at.at("return 1"))).toEqual([
      "code == 4, refresh != nil, not err == nil",
      "code == 4, not refresh != nil",
    ]);
    expect(at.pathsTo(at.at("return 2"))).toContain(
      "code == 4, refresh != nil, err == nil",
    );
  });

  it("leaves the loop when it is labeled with the loop's label", async () => {
    const at = await lower(`func f(xs []int) int {
outer:
	for _, x := range xs {
		switch x {
		case 1:
			break outer
		}
		use(x)
	}
	return 0
}`);

    expect(at.pathsTo(at.at("use(x)"))).toEqual([
      "some iteration of: _, x := range xs, not x == 1",
    ]);
    expect(at.pathsTo(at.at("return 0"))).toEqual([""]);
    expect(at.unplaced()).toEqual([]);
  });

  it("goes on with the next pass of the loop it labels from a continue", async () => {
    const at = await lower(`func f(rows [][]int) int {
outer:
	for _, row := range rows {
		for _, x := range row {
			if x == 0 {
				continue outer
			}
			use(x)
		}
	}
	return 0
}`);

    expect(at.pathsTo(at.at("use(x)"))).toEqual([
      "some iteration of: _, row := range rows, some iteration of: _, x := range row, not x == 0",
    ]);
    expect(at.pathsTo(at.at("return 0"))).toEqual([""]);
  });

  it("is listed as unplaced when it ends a switch from inside a loop in the case", async () => {
    const at = await lower(`func f(xs []int, y int) int {
sw:
	switch y {
	case 1:
		for _, x := range xs {
			break sw
		}
		return 1
	}
	return 0
}`);

    expect(at.unplaced()).toEqual(["break sw"]);
  });
});

describe("a type switch", () => {
  it("tests that the value is each case's type", async () => {
    const at = await lower(`func f(err error) int {
	switch e := err.(type) {
	case *NotFound:
		return 404
	case *Conflict, *Gone:
		return 409
	case nil:
		return 200
	}
	return 500
}`);

    expect(at.pathsTo(at.at("return 404"))).toEqual(["err is *NotFound"]);
    expect(at.pathsTo(at.at("return 409"))).toEqual([
      "err is *Conflict || err is *Gone",
    ]);
    expect(at.pathsTo(at.at("return 200"))).toEqual(["err is nil"]);
    expect(at.pathsTo(at.at("return 500"))).toEqual([
      "not err is *NotFound, not err is *Conflict || err is *Gone, not err is nil",
    ]);
  });

  it("runs the default when no case's type matches", async () => {
    const at = await lower(`func f(v any) int {
	switch v.(type) {
	default:
		return 0
	case int:
		return 1
	}
}`);

    expect(at.pathsTo(at.at("return 1"))).toEqual(["v is int"]);
    expect(at.pathsTo(at.at("return 0"))).toEqual(["not v is int"]);
    expect(at.fallthrough()).toEqual([]);
  });
});

describe("a select", () => {
  it("runs one of its cases when it has no default, so no path goes past it untouched", async () => {
    const at = await lower(`func f(ctx Context, ch chan int) int {
	select {
	case <-ctx.Done():
		return 0
	case v := <-ch:
		return v
	}
}`);

    expect(at.pathsTo(at.at("return 0"))).toEqual(["<-ctx.Done()"]);
    expect(at.pathsTo(at.at("return v"))).toEqual(["not <-ctx.Done()"]);
    expect(at.fallthrough()).toEqual([]);
  });

  it("goes past when the default runs", async () => {
    const at = await lower(`func f(ch chan int) int {
	select {
	default:
	case v := <-ch:
		return v
	}
	return -1
}`);

    expect(at.pathsTo(at.at("return v"))).toEqual(["v := <-ch"]);
    expect(at.pathsTo(at.at("return -1"))).toEqual(["not v := <-ch"]);
  });

  it("stops every path at a select with no cases, which blocks forever", async () => {
    const at = await lower(`func f(ch chan int) int {
	if ch == nil {
		select {}
	}
	return 1
}`);

    expect(at.pathsTo(at.at("return 1"))).toEqual(["not ch == nil"]);
    expect(at.fallthrough()).toEqual([]);
  });
});

describe("a block", () => {
  it("runs in line when it is labeled or empty, and a label at the end of the body lowers to nothing", async () => {
    const at = await lower(`func f(ok bool) {
	if !ok {
		goto done
	}
ready:
	{
		prepare()
	}
	if again() {
		goto ready
	}
	{
	}
done:
}`);

    expect(at.pathsTo(at.at("prepare()"))).toEqual(["not !ok"]);
    expect(at.fallthrough()).toEqual(["not !ok, not again()"]);
  });

  it("gets a path of its own when it lowers to nothing and the caller asks for one", async () => {
    const tree = await parseGo(`package p

func f(ok bool) {
	if ok {
		{
		}
	}
}
`);
    const [fn] = tree.rootNode.descendantsOfType("function_declaration");
    const empty = fn
      ?.descendantsOfType("block")
      .find((block) => block.namedChildren.length === 0);
    if (fn === undefined || empty === undefined) {
      throw new Error("no empty block");
    }
    const lowered = lowerGoBody(fn, { terminals: [empty] });
    const result = enumerateStructuredPaths({
      statements: lowered.statements,
      terminalsByStmt: lowered.terminalsByStmt,
    });

    expect((result.byTerminal.get(empty) ?? []).map(render)).toEqual(["ok"]);
  });
});

describe("a for loop", () => {
  it("lowers each form to a loop, with a clause's initializer run once before it", async () => {
    const at = await lower(`func f(n int, m map[int]int) int {
	for i := 0; i < n; i++ {
		if i == 3 {
			return i
		}
	}
	for n > 0 {
		n--
	}
	for k := range m {
		use(k)
	}
	return 0
}`);

    expect(at.pathsTo(at.at("i := 0"))).toEqual([""]);
    expect(at.pathsTo(at.at("return i"))).toEqual([
      "some iteration of: i := 0; i < n; i++, i == 3",
    ]);
    expect(at.pathsTo(at.at("use(k)"))).toEqual([
      "not loop exited via return: i := 0; i < n; i++, some iteration of: k := range m",
    ]);
  });

  it("never finishes without a condition, unless a break leaves it", async () => {
    const forever = await lower(`func f() int {
	for {
		if done() {
			return 1
		}
	}
}`);
    expect(forever.pathsTo(forever.at("return 1"))).toEqual([
      "some iteration of: for, done()",
    ]);
    expect(forever.fallthrough()).toEqual([]);

    const broken = await lower(`func f() int {
	for {
		if done() {
			break
		}
	}
	return 2
}`);
    expect(broken.pathsTo(broken.at("return 2"))).toEqual([""]);
  });
});

describe("the exits", () => {
  it("reads a statement the caller says ends by a call as a throw", async () => {
    const at = await lower(
      `func f(ok bool) int {
	if !ok {
		panic("no")
	}
	return 1
}`,
      ['panic("no")'],
    );

    expect(at.pathsTo(at.at('panic("no")'))).toEqual(["!ok"]);
    expect(at.pathsTo(at.at("return 1"))).toEqual(["not !ok"]);
  });

  it("leaves a function literal's returns to the literal", async () => {
    const at = await lower(`func f() int {
	run(func() int {
		return 1
	})
	return 2
}`);

    expect(at.pathsTo(at.at("return 1"))).toEqual([]);
    expect(at.pathsTo(at.at("return 2"))).toEqual([""]);
  });
});

describe("the node a path is keyed on", () => {
  it("is the header a node is written in, or else its statement", async () => {
    const tree = await parseGo(`package p

func f() {
	if v := one(); two(v) {
		three()
	}
	switch four() {
	case five():
	}
	for i := six(); seven(i); i++ {
	}
	go func() {
		eight()
	}()
}
`);
    const calls = new Map(
      tree.rootNode
        .descendantsOfType("call_expression")
        .map((call) => [call.childForFieldName("function")?.text, call]),
    );
    const keyOf = (name: string): string | undefined => {
      const call = calls.get(name);
      return call === undefined ? undefined : pathKeyOf(call)?.text;
    };

    expect(keyOf("one")).toBe("v := one()");
    expect(keyOf("two")).toBe("two(v)");
    expect(keyOf("three")).toBe("three()");
    expect(keyOf("four")).toBe("four()");
    expect(keyOf("five")).toBe("five()");
    expect(keyOf("six")).toBe("i := six()");
    expect(keyOf("seven")).toBe("i := six(); seven(i); i++");
    // A call in a function literal is keyed on the literal's own statement.
    expect(keyOf("eight")).toBe("eight()");
  });

  it("is null for a node outside every statement, such as a parameter or the package clause", async () => {
    const tree = await parseGo(`package p

func f(n int) {
	use(n)
}
`);
    const keyOf = (type: string): string | null | undefined => {
      const [node] = tree.rootNode.descendantsOfType(type);
      return node === undefined ? undefined : (pathKeyOf(node)?.text ?? null);
    };

    expect(keyOf("parameter_declaration")).toBeNull();
    expect(keyOf("package_clause")).toBeNull();
  });

  it("is the statement a comment in a header is written in", async () => {
    const tree = await parseGo(`package p

func f(ok bool) {
	if ok /* checked */ {
	}
}
`);
    const [comment] = tree.rootNode.descendantsOfType("comment");

    expect(comment === undefined ? undefined : pathKeyOf(comment)?.text).toBe(
      "if ok /* checked */ {\n\t}",
    );
  });
});
