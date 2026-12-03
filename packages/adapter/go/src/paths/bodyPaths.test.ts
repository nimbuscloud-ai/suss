import { afterEach, describe, expect, it } from "vitest";

import { goFixture } from "../__fixtures__/goProject.js";
import { bodyReadingIn, goBodyPaths } from "./bodyPaths.js";
import { deferredCallAt, inRunOrder } from "./deferred.js";
import { spawnedCallAt } from "./spawned.js";

import type { ConditionInfo } from "@suss/extractor";
import type { GoFixture } from "../__fixtures__/goProject.js";
import type { GoNode } from "../parser.js";
import type { GoBodyPaths } from "./bodyPaths.js";

const GO_MOD = "module example.com/app\n\ngo 1.22\n";

let fixture: GoFixture | null = null;

afterEach(() => {
  fixture?.remove();
  fixture = null;
});

async function project(files: Record<string, string>): Promise<GoFixture> {
  fixture = await goFixture({ "go.mod": GO_MOD, ...files });
  return fixture;
}

function pathsOf(
  at: GoFixture,
  file: string,
  declaration: string,
): GoBodyPaths {
  const fn = at.node(file, declaration, "function_declaration");
  const reading = bodyReadingIn(at, at.path(file));
  if (reading === null) {
    throw new Error(`${file} was not read`);
  }
  return goBodyPaths(fn, reading);
}

const render = (path: readonly ConditionInfo<GoNode>[]): string =>
  path
    .map((one) =>
      one.polarity === "positive" ? one.sourceText : `not ${one.sourceText}`,
    )
    .join(", ");

function exitPaths(paths: GoBodyPaths): string[][] {
  return paths.exits.map(({ exit, paths: each }) => [
    exit.statement.text,
    ...each.map((path) => render(path.conditions)),
  ]);
}

describe("a goto", () => {
  it("adds an opaque path to each exit past the label it jumps back to", async () => {
    const at = await project({
      "app/app.go": `package app

import "errors"

func try() error { return nil }

func Retry(bad bool) error {
	if bad {
		return errors.New("bad")
	}
	n := 0
again:
	err := try()
	if err != nil {
		if n < 3 {
			n++
			goto again
		}
		return err
	}
	return nil
}
`,
    });

    expect(exitPaths(pathsOf(at, "app/app.go", "func Retry"))).toEqual([
      ['return errors.New("bad")', "bad"],
      [
        "return err",
        "not bad, err != nil, not n < 3",
        "reached past label again, which a goto jumps to",
      ],
      [
        "return nil",
        "not bad, not err != nil",
        "reached past label again, which a goto jumps to",
      ],
    ]);
  });

  it("reaches an exit past a label it jumps forward to that nothing else reaches", async () => {
    const at = await project({
      "app/app.go": `package app

func Forward(a bool) int {
	if a {
		goto done
	}
	return 1
done:
	return 2
}
`,
    });
    const paths = pathsOf(at, "app/app.go", "func Forward");

    expect(exitPaths(paths)).toEqual([
      ["return 1", "not a"],
      ["return 2", "reached past label done, which a goto jumps to"],
    ]);
    expect(paths.gotoLabels.map((label) => label.text)).toEqual([
      "done:\n\treturn 2",
    ]);
  });

  it("reaches every exit in a loop around the label, since the loop runs its body again", async () => {
    const at = await project({
      "app/app.go": `package app

func Scan(xs []int) int {
	for _, x := range xs {
		if x < 0 {
			return -1
		}
	again:
		if x == 0 {
			x++
			goto again
		}
	}
	return 0
}
`,
    });

    expect(exitPaths(pathsOf(at, "app/app.go", "func Scan"))).toEqual([
      [
        "return -1",
        "some iteration of: _, x := range xs, x < 0",
        "reached past label again, which a goto jumps to",
      ],
      [
        "return 0",
        "not loop exited via return: _, x := range xs",
        "reached past label again, which a goto jumps to",
      ],
    ]);
  });
});

describe("a body the lowering cannot follow", () => {
  it("gives each exit one opaque path when a break ends a switch from a loop in its case", async () => {
    const at = await project({
      "app/app.go": `package app

func Leave(xs []int, y int) int {
sw:
	switch y {
	case 1:
		for range xs {
			break sw
		}
		return 1
	}
	return 0
}
`,
    });
    const paths = pathsOf(at, "app/app.go", "func Leave");
    const marker =
      "unmodeled control flow (a break that ends a switch from where its case cannot be followed)";

    expect(paths.degraded).not.toBeNull();
    expect(exitPaths(paths)).toEqual([
      ["return 1", marker],
      ["return 0", marker],
    ]);
  });
});

describe("the end of a body", () => {
  it("is reached by the paths that run off it, which return in a function with no results", async () => {
    const at = await project({
      "app/app.go": `package app

func work() {}

func Run(skip bool) {
	if skip {
		return
	}
	work()
}
`,
    });
    const paths = pathsOf(at, "app/app.go", "func Run");

    expect(paths.fallthrough.map(render)).toEqual(["not skip"]);
  });
});

describe("a function whose body is not read", () => {
  it("has no exits, deferred calls or goroutines when it is declared without a body", async () => {
    const at = await project({
      "app/app.go": `package app

func now() int64
`,
    });
    const paths = pathsOf(at, "app/app.go", "func now");

    expect(paths.exits).toEqual([]);
    expect(paths.deferred).toEqual([]);
    expect(paths.spawned).toEqual([]);
  });

  it("gets no reading in a file the run did not read", async () => {
    const at = await project({
      "app/app.go": "package app\n",
    });

    expect(bodyReadingIn(at, at.path("app/other.go"))).toBeNull();
  });
});

describe("a deferred call", () => {
  it("is listed in order, and runs after the path's own calls, last deferred first", async () => {
    const at = await project({
      "app/app.go": `package app

func open() {}
func close(name string) {}
func flush() {}
func audit() {}

func Work(name string) {
	open()
	defer close(name)
	defer func() {
		flush()
	}()
	audit()
}
`,
    });
    const paths = pathsOf(at, "app/app.go", "func Work");
    const calls = ["open", "close", "flush", "audit"].map((name) =>
      at.node("app/app.go", `${name}(`, "call_expression", 1),
    );
    const name = at.node("app/app.go", "name)", "identifier");
    const deferredOf = (call: GoNode) => deferredCallAt(call, paths.deferred);

    expect(paths.deferred.map((one) => [one.order, one.call.text])).toEqual([
      [0, "close(name)"],
      [1, "func() {\n\t\tflush()\n\t}()"],
    ]);
    expect(deferredOf(name)).toBeNull();
    expect(
      inRunOrder(calls, deferredOf, false).map(
        (call) => call.childForFieldName("function")?.text,
      ),
    ).toEqual(["open", "audit", "flush", "close"]);
    expect(
      inRunOrder(calls, deferredOf, true).map(
        (call) => call.childForFieldName("function")?.text,
      ),
    ).toEqual(["open", "audit"]);
    expect(paths.recovers).toBeNull();
  });

  it("records the function as recovering when the deferred function calls recover, written in place or declared elsewhere", async () => {
    const at = await project({
      "app/recover.go": `package app

func handlePanic() {
	if r := recover(); r != nil {
		report(r)
	}
}

func report(r any) {}
`,
      "app/app.go": `package app

func InPlace() {
	defer func() {
		recover()
	}()
	panic("no")
}

func Elsewhere() {
	defer handlePanic()
	panic("no")
}

func Shadowed() {
	defer func() {
		recover := func() any { return nil }
		recover()
	}()
}

func Plain() {
	defer report(nil)
}

func Closing(ch chan int, cleanup func()) {
	defer close(ch)
	defer cleanup()
}
`,
    });

    expect(
      pathsOf(at, "app/app.go", "func InPlace").recovers?.statement.type,
    ).toBe("defer_statement");
    expect(
      pathsOf(at, "app/app.go", "func Elsewhere").recovers?.call.text,
    ).toBe("handlePanic()");
    expect(pathsOf(at, "app/app.go", "func Shadowed").recovers).toBeNull();
    expect(pathsOf(at, "app/app.go", "func Plain").recovers).toBeNull();
    expect(pathsOf(at, "app/app.go", "func Closing").recovers).toBeNull();
  });

  it("reads only a function literal for recover() when the reading cannot follow a call", async () => {
    const at = await project({
      "app/app.go": `package app

func handlePanic() {
	recover()
}

func Elsewhere() {
	defer handlePanic()
	panic("no")
}
`,
    });
    const fn = at.node("app/app.go", "func Elsewhere", "function_declaration");

    expect(
      goBodyPaths(fn, { names: at.names("app/app.go") }).recovers,
    ).toBeNull();
  });
});

describe("a go statement", () => {
  it("is listed, and the calls it runs are off the path while its arguments are on it", async () => {
    const at = await project({
      "app/app.go": `package app

func notify(id int) {}
func next() int { return 0 }
func store() {}

func Serve() {
	go notify(next())
	go func() {
		store()
	}()
}
`,
    });
    const paths = pathsOf(at, "app/app.go", "func Serve");
    const spawnedOf = (text: string) =>
      spawnedCallAt(
        at.node("app/app.go", text, "call_expression", 1),
        paths.spawned,
      )?.statement.text;

    expect(
      paths.spawned.map((one) => [one.call.text, one.literal !== null]),
    ).toEqual([
      ["notify(next())", false],
      ["func() {\n\t\tstore()\n\t}()", true],
    ]);
    expect(spawnedOf("notify(")).toBe("go notify(next())");
    expect(spawnedOf("store(")).toBe("go func() {\n\t\tstore()\n\t}()");
    expect(spawnedOf("next(")).toBeUndefined();
  });
});
