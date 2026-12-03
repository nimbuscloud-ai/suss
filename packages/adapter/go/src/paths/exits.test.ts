import { afterEach, describe, expect, it } from "vitest";

import { goFixture } from "../__fixtures__/goProject.js";
import { nodeKey, valueKeyOf } from "../facts/names.js";
import { bodyReadingIn, goBodyPaths } from "./bodyPaths.js";
import { endingCallKind, goExitsOf } from "./exits.js";

import type { GoFixture } from "../__fixtures__/goProject.js";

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

const COMPARISONS = new Set(["==", "!=", "<", "<=", ">", ">="]);

/**
 * States a `comparesWith` row for each comparison in a file, and a
 * `placeholderValue` row for each `nil` compared, the rows the expression
 * facts state, so these tests do not wait on them.
 */
function stateComparisons(at: GoFixture, file: string): void {
  const path = at.path(file);
  const root = at.read.files.find((one) => one.path === path)?.root;
  const names = at.names(file);
  for (const comparison of root?.descendantsOfType("binary_expression") ?? []) {
    const operator = comparison.childForFieldName("operator")?.text;
    const left = comparison.childForFieldName("left");
    const right = comparison.childForFieldName("right");
    if (left === null || right === null) {
      continue;
    }

    if (operator === undefined || !COMPARISONS.has(operator)) {
      continue;
    }
    at.db.add("comparesWith", [
      nodeKey(path, comparison),
      valueKeyOf(names, left),
      operator,
      valueKeyOf(names, right),
    ]);
    for (const nil of [left, right].filter((side) => side.type === "nil")) {
      at.db.add("placeholderValue", [nodeKey(path, nil)]);
    }
  }
}

/** Each exit of the function, as its statement and the outcome of each path to it. */
function outcomesOf(
  at: GoFixture,
  file: string,
  declaration: string,
): string[] {
  const fn = at.node(file, declaration, "function_declaration");
  const reading = bodyReadingIn(at, at.path(file));
  if (reading === null) {
    throw new Error(`${file} was not read`);
  }
  return goBodyPaths(fn, reading).exits.map(
    ({ exit, paths }) =>
      `${exit.statement.text}: ${paths.map((path) => path.outcome).join(" ")}`,
  );
}

describe("the exits of a function", () => {
  it("are its returns, a panic, the standard library's log.Fatal calls and os.Exit", async () => {
    const at = await project({
      "internal/log/log.go": `package log

func Fatal(v ...any) {}
`,
      "app/main.go": `package app

import (
	stdlog "log"
	"os"

	"example.com/app/internal/log"
)

func Main(bad, worse, worst bool) int {
	if bad {
		log.Fatal("the project's own")
	}
	if worse {
		stdlog.Fatalf("the standard one %d", 1)
	}
	if worst {
		panic("no")
	}
	if !bad {
		stdlog.Panicln("logged, then a panic")
	}
	run(func() {
		os.Exit(9)
	})
	os.Exit(3)
	return 0
}
`,
    });
    const fn = at.node("app/main.go", "func Main", "function_declaration");
    const exits = goExitsOf(fn, at.names("app/main.go")).map(
      (exit) => `${exit.kind} ${exit.statement.text} ${exit.code?.text ?? ""}`,
    );

    expect(exits).toEqual([
      'fatal stdlog.Fatalf("the standard one %d", 1) ',
      'panic panic("no") ',
      'panic stdlog.Panicln("logged, then a panic") ',
      "processExit os.Exit(3) 3",
      "return return 0 ",
    ]);
  });

  it("leaves out a call to a panic the function declares itself", async () => {
    const at = await project({
      "app/app.go": `package app

func Shadow() {
	panic := func(string) {}
	panic("not the built-in")
}
`,
    });
    const fn = at.node("app/app.go", "func Shadow", "function_declaration");

    expect(goExitsOf(fn, at.names("app/app.go"))).toEqual([]);
  });

  it("leaves out the calls that return, and an os.Exit deferred until the function returns", async () => {
    const at = await project({
      "app/app.go": `package app

import (
	"fmt"
	"os"
)

type logger struct{}

func (logger) Fatal(v ...any) {}

type server struct{ log logger }

func (s *server) Stop(ch chan int) int {
	defer os.Exit(1)
	<-ch
	fmt.Println("stopped")
	s.log.Fatal("the server's own")
	return 0
}
`,
    });
    const fn = at.node(
      "app/app.go",
      "func (s *server) Stop",
      "method_declaration",
    );
    const names = at.names("app/app.go");
    const deferred = at.node("app/app.go", "defer os.Exit", "defer_statement");

    expect(
      goExitsOf(fn, names).map((exit) => `${exit.kind} ${exit.statement.text}`),
    ).toEqual(["return return 0"]);
    expect(endingCallKind(deferred, names)).toBeNull();
  });

  it("ends the path at log.Fatal, so the statements after it are not reached", async () => {
    const at = await project({
      "app/app.go": `package app

import "log"

func Start(port int) error {
	if port == 0 {
		log.Fatal("no port")
	}
	return nil
}
`,
    });
    const fn = at.node("app/app.go", "func Start", "function_declaration");
    const reading = bodyReadingIn(at, at.path("app/app.go"));
    const paths = reading === null ? null : goBodyPaths(fn, reading);

    expect(
      paths?.exits.map(({ exit, paths: each }) => [
        exit.kind,
        each.map((path) =>
          path.conditions
            .map(
              (one) =>
                `${one.polarity === "negative" ? "not " : ""}${one.sourceText}`,
            )
            .join(", "),
        ),
      ]),
    ).toEqual([
      ["fatal", ["port == 0"]],
      ["return", ["not port == 0"]],
    ]);
  });
});

describe("whether a return fails", () => {
  it("fails on a new error, and on an error a != nil test held for", async () => {
    const at = await project({
      "app/config.go": `package app

import (
	"errors"
	"fmt"
)

type Config struct{ Port int }

func read(path string) (*Config, error) { return nil, nil }

func Load(path string) (*Config, error) {
	if path == "" {
		return nil, errors.New("no path")
	}
	cfg, err := read(path)
	if err != nil {
		return nil, err
	}
	if cfg.Port == 0 {
		return nil, fmt.Errorf("no port in %s", path)
	}
	return cfg, nil
}
`,
    });
    stateComparisons(at, "app/config.go");

    expect(outcomesOf(at, "app/config.go", "func Load")).toEqual([
      'return nil, errors.New("no path"): fails',
      "return nil, err: fails",
      'return nil, fmt.Errorf("no port in %s", path): fails',
      "return cfg, nil: succeeds",
    ]);
  });

  it("fails past an == nil test that did not hold, and succeeds after a != nil test that did not", async () => {
    const at = await project({
      "app/users.go": `package app

type User struct{}

func lookup(id int) (*User, error) { return nil, nil }

func Find(id int) (*User, error) {
	u, err := lookup(id)
	if err == nil {
		return u, nil
	}
	return nil, err
}

func Named(id int) (u *User, err error) {
	u, err = lookup(id)
	if err != nil {
		return
	}
	return
}
`,
    });
    stateComparisons(at, "app/users.go");

    expect(outcomesOf(at, "app/users.go", "func Find")).toEqual([
      "return u, nil: succeeds",
      "return nil, err: fails",
    ]);
    expect(outcomesOf(at, "app/users.go", "func Named")).toEqual([
      "return: fails",
      "return: succeeds",
    ]);
  });

  it("reads the error a shadowing declaration gives, not the one it hides", async () => {
    const at = await project({
      "app/app.go": `package app

func first() error  { return nil }
func second() error { return nil }

func Shadowed() error {
	err := first()
	if err != nil {
		if err := second(); err == nil {
			return err
		}
		return err
	}
	return nil
}
`,
    });
    stateComparisons(at, "app/app.go");

    expect(outcomesOf(at, "app/app.go", "func Shadowed")).toEqual([
      "return err: succeeds",
      "return err: fails",
      "return nil: succeeds",
    ]);
  });

  it("cannot settle an error assigned again after the test that would settle it", async () => {
    const at = await project({
      "app/app.go": `package app

func lookup(id int) (int, error) { return 0, nil }
func retry(id int) (int, error)  { return 0, nil }

func Reread(id int) (n int, err error) {
	if n, err = lookup(id); err == nil {
		return
	}
	n, err = retry(id)
	return
}

func Redeclared(id int) (int, error) {
	n, err := lookup(id)
	if err != nil {
		return 0, err
	}
	m, err := retry(n)
	return m, err
}
`,
    });
    stateComparisons(at, "app/app.go");

    expect(outcomesOf(at, "app/app.go", "func Reread")).toEqual([
      "return: succeeds",
      "return: unsettled",
    ]);
    expect(outcomesOf(at, "app/app.go", "func Redeclared")).toEqual([
      "return 0, err: fails",
      "return m, err: unsettled",
    ]);
  });

  it("cannot settle an error passed on from a call, or one no test reached", async () => {
    const at = await project({
      "internal/errors/errors.go": `package errors

func New(text string) error { return nil }
`,
      "app/app.go": `package app

import "example.com/app/internal/errors"

func lookup(id int) (int, error) { return 0, nil }

func Pass(id int) (int, error) {
	return lookup(id)
}

func Unchecked(id int) (int, error) {
	n, err := lookup(id)
	return n, err
}

func Own() error {
	return errors.New("the project's own")
}

func wrap(err error) error { return err }

func Wrapped(id int) error {
	_, err := lookup(id)
	return wrap(err)
}

type store struct{ err error }

func Field(s *store) error {
	return s.err
}

func Count() int {
	return 1
}
`,
    });
    stateComparisons(at, "app/app.go");

    expect(outcomesOf(at, "app/app.go", "func Pass")).toEqual([
      "return lookup(id): unsettled",
    ]);
    expect(outcomesOf(at, "app/app.go", "func Wrapped")).toEqual([
      "return wrap(err): unsettled",
    ]);
    expect(outcomesOf(at, "app/app.go", "func Field")).toEqual([
      "return s.err: unsettled",
    ]);
    expect(outcomesOf(at, "app/app.go", "func Unchecked")).toEqual([
      "return n, err: unsettled",
    ]);
    expect(outcomesOf(at, "app/app.go", "func Own")).toEqual([
      'return errors.New("the project\'s own"): unsettled',
    ]);
    expect(outcomesOf(at, "app/app.go", "func Count")).toEqual([
      "return 1: succeeds",
    ]);
  });

  it("reads each side of an && that held and of an || that did not, through a !", async () => {
    const at = await project({
      "app/app.go": `package app

func load() error { return nil }

func Both(retry bool) error {
	err := load()
	if err != nil && !retry {
		return err
	}
	if !(err == nil) {
		return err
	}
	return nil
}

func Either(retry bool) error {
	err := load()
	if err != nil || retry {
		return err
	}
	return err
}
`,
    });
    stateComparisons(at, "app/app.go");

    expect(outcomesOf(at, "app/app.go", "func Both")).toEqual([
      "return err: fails",
      "return err: fails",
      "return nil: succeeds",
    ]);
    // An || that held may have held on its other side, so it says nothing about err.
    expect(outcomesOf(at, "app/app.go", "func Either")).toEqual([
      "return err: unsettled",
      "return err: succeeds",
    ]);
  });

  it("reads a test written with nil first, and passes over a comparison that is not with nil", async () => {
    const at = await project({
      "app/app.go": `package app

func check(n int) error { return nil }

var errBusy error

func Limit(n int) error {
	err := check(n)
	if err == errBusy {
		return err
	}
	if nil != err {
		return err
	}
	if n > 10 {
		return err
	}
	return nil
}
`,
    });
    stateComparisons(at, "app/app.go");

    expect(outcomesOf(at, "app/app.go", "func Limit")).toEqual([
      "return err: unsettled",
      "return err: fails",
      "return err: succeeds",
      "return nil: succeeds",
    ]);
  });

  it("succeeds on every return of a function whose last result is not an error", async () => {
    const at = await project({
      "app/app.go": `package app

func Pair(ok bool) (error, int) {
	if !ok {
		return nil, 1
	}
	return nil, 0
}
`,
    });
    stateComparisons(at, "app/app.go");

    expect(outcomesOf(at, "app/app.go", "func Pair")).toEqual([
      "return nil, 1: succeeds",
      "return nil, 0: succeeds",
    ]);
  });

  it("cannot settle a tested error without the run's facts", async () => {
    const at = await project({
      "app/app.go": `package app

func load() error { return nil }

func Load() error {
	err := load()
	if err != nil {
		return err
	}
	return nil
}
`,
    });
    const fn = at.node("app/app.go", "func Load", "function_declaration");
    const paths = goBodyPaths(fn, { names: at.names("app/app.go") });

    expect(
      paths.exits.map(
        ({ exit, paths: each }) =>
          `${exit.statement.text}: ${each.map((path) => path.outcome).join(" ")}`,
      ),
    ).toEqual(["return err: unsettled", "return nil: succeeds"]);
  });
});
