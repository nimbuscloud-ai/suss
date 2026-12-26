import { afterEach, describe, expect, it } from "vitest";

import { goFixture } from "../__fixtures__/goProject.js";
import { parseGo } from "../parser.js";
import {
  isExported,
  isNameRead,
  localNameKey,
  nameKey,
  nodeKey,
  readName,
} from "./names.js";

import type { GoFixture } from "../__fixtures__/goProject.js";
import type { GoNode } from "../parser.js";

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

/** The leaf where `text` starts. */
function firstNodeOf(root: GoNode, text: string): GoNode {
  const offset = root.text.indexOf(text);
  return root.descendantForIndex(offset, offset + 1);
}

/** The key a read of the identifier at the `nth` `text` in a file has. */
function keyOfRead(at: GoFixture, file: string, text: string, nth = 0): string {
  const read = readName(at.names(file), at.node(file, text, "identifier", nth));
  return "key" in read ? read.key : read.kind;
}

const ROUTES = `package api

type Group struct{}

func (g *Group) Group(path string) *Group { return g }

func (g *Group) GET(path string) {}

func Routes(base *Group) {
	repo := base.Group("/repos")
	{
		repo := repo.Group("")
		repo.GET("/inner")
	}
	repo.GET("/outer")
}
`;

describe("a name a block declares again", () => {
  it("is the inner name inside the block and the outer one after it", async () => {
    const at = await project({ "api/router.go": ROUTES });
    const routes = at.key(
      "api/router.go",
      "func Routes",
      "function_declaration",
    );
    const block = at.key("api/router.go", "{\n\t\trepo := repo", "block");

    expect(keyOfRead(at, "api/router.go", 'repo.GET("/inner")')).toBe(
      nameKey(block, "repo"),
    );
    expect(keyOfRead(at, "api/router.go", 'repo.GET("/outer")')).toBe(
      nameKey(routes, "repo"),
    );
  });

  it("reads the outer name on the right of the statement that declares the inner one", async () => {
    const at = await project({ "api/router.go": ROUTES });
    const routes = at.key(
      "api/router.go",
      "func Routes",
      "function_declaration",
    );

    expect(keyOfRead(at, "api/router.go", 'repo.Group("")')).toBe(
      nameKey(routes, "repo"),
    );
  });

  it("gives each name the value written for it", async () => {
    const at = await project({ "api/router.go": ROUTES });
    const block = at.key("api/router.go", "{\n\t\trepo := repo", "block");
    const routes = at.key(
      "api/router.go",
      "func Routes",
      "function_declaration",
    );
    const inner = at.key("api/router.go", 'repo.Group("")', "call_expression");
    const outer = at.key(
      "api/router.go",
      'base.Group("/repos")',
      "call_expression",
    );

    expect(at.rows("binds", nameKey(block, "repo"))).toEqual([inner]);
    expect(at.rows("binds", nameKey(routes, "repo"))).toEqual([outer]);
  });

  it("follows a name to the parameter it was given, and the parameter to its type", async () => {
    const at = await project({
      "api/router.go": `package api

type Group struct{}

func (g *Group) GET(path string) {}

func Routes(base *Group) {
	repo := base
	repo.GET("/a")
}
`,
    });
    const get = at.key(
      "api/router.go",
      "func (g *Group) GET",
      "method_declaration",
    );

    expect(
      at.resolvesTo(at.key("api/router.go", "repo.GET", "selector_expression")),
    ).toEqual([get]);
  });
});

describe("the scope a statement opens", () => {
  it("keeps an if statement's initializer inside the if", async () => {
    const at = await project({
      "app/load.go": `package app

func load() error { return nil }

func run() error {
	if err := load(); err != nil {
		return err
	}
	return err
}
`,
    });
    const ifKey = at.key("app/load.go", "if err", "if_statement");

    expect(keyOfRead(at, "app/load.go", "err != nil")).toBe(
      nameKey(ifKey, "err"),
    );
    expect(
      readName(
        at.names("app/load.go"),
        at.node("app/load.go", "err\n}", "identifier"),
      ).kind,
    ).toBe("undeclared");
  });

  it("gives the key of a name a statement declares, the key a read of it finds", async () => {
    const at = await project({
      "app/load.go": `package app

var fallback error

func load() error { return nil }

func run() error {
	if err := load(); err != nil {
		return err
	}
	return fallback
}
`,
    });
    const file = at.path("app/load.go");
    const declared = at.node(
      "app/load.go",
      "err := load()",
      "short_var_declaration",
    );
    const packageVar = at.node(
      "app/load.go",
      "var fallback",
      "var_declaration",
    );

    expect(localNameKey(file, declared, "err")).toBe(
      keyOfRead(at, "app/load.go", "err != nil"),
    );
    expect(localNameKey(file, packageVar, "fallback")).toBeNull();
  });

  it("declares a range clause's names in the loop", async () => {
    const at = await project({
      "app/rows.go": `package app

func sum(rows []int) int {
	total := 0
	for _, row := range rows {
		total += row
	}
	return total
}
`,
    });
    const loop = at.key("app/rows.go", "for _, row", "for_statement");
    const sum = at.key("app/rows.go", "func sum", "function_declaration");

    expect(keyOfRead(at, "app/rows.go", "row\n")).toBe(nameKey(loop, "row"));
    expect(keyOfRead(at, "app/rows.go", "total\n}")).toBe(
      nameKey(sum, "total"),
    );
  });

  it("declares a type switch's alias again in each clause, as one of that clause's type", async () => {
    const at = await project({
      "app/errors.go": `package app

type NotFound struct{}

func (n *NotFound) Status() int { return 404 }

func (n *NotFound) Error() string { return "not found" }

func status(err error) int {
	switch v := err.(type) {
	case *NotFound:
		return v.Status()
	default:
		return 0
	}
}
`,
    });
    const clause = at.key("app/errors.go", "case *NotFound", "type_case");
    const method = at.key(
      "app/errors.go",
      "func (n *NotFound) Status",
      "method_declaration",
    );

    expect(keyOfRead(at, "app/errors.go", "v.Status")).toBe(
      nameKey(clause, "v"),
    );
    expect(
      at.resolvesTo(at.key("app/errors.go", "v.Status", "selector_expression")),
    ).toEqual([method]);
  });

  it("reads a variable `x := x + 1` declares again from the outer scope", async () => {
    const at = await project({
      "app/count.go": `package app

func count() int {
	x := 1
	{
		x := x + 1
		return x
	}
}
`,
    });
    const count = at.key("app/count.go", "func count", "function_declaration");
    const block = at.key("app/count.go", "{\n\t\tx := x", "block");

    expect(keyOfRead(at, "app/count.go", "x + 1")).toBe(nameKey(count, "x"));
    expect(keyOfRead(at, "app/count.go", "x\n\t}")).toBe(nameKey(block, "x"));
  });

  it("lets a function literal read the names of the function around it", async () => {
    const at = await project({
      "app/closure.go": `package app

func outer() func() int {
	n := 2
	return func() int { return n }
}
`,
    });
    const outer = at.key(
      "app/closure.go",
      "func outer",
      "function_declaration",
    );

    expect(keyOfRead(at, "app/closure.go", "n }")).toBe(nameKey(outer, "n"));
  });
});

const STATEMENTS = {
  "model/row.go":
    "package model\n\ntype Row struct{}\n\nfunc (r *Row) Save() {}\n",
  "app/statements.go": `package app

import "example.com/app/model"

type List[T any] struct{ items []T }

func (l *List[T]) First() T {
	var zero T
	if len(l.items) == 0 {
		return zero
	}
	return l.items[0]
}

func useList(l *List[int]) int { return l.First() }

type Pair[K comparable, V any] struct {
	Key K
	Val V
}

func loop(n int, m map[string]int, ch chan int) (total int, err error) {
	for i := 0; i < n; i++ {
		total += i
	}
	var k string
	for k = range m {
		total++
	}
outer:
	for {
		select {
		case msg := <-ch:
			total = msg
			break outer
		case v, ok := <-ch:
			_ = ok
			total = v
		case total = <-ch:
		}
	}
	_ = k
	return
}

func locals() {
	type row struct{ id int }
	var (
		// the rows read so far
		count int
	)
	const limit = 3
	var a, b = 1, 2
	var r *model.Row
	x := row{id: a}
	count = b
	r.Save()
	var _ = a
	var cfg struct{ Port int }
	_, _, _ = x, count+limit, cfg.Port
}

var mode = "a"

func setMode() { mode = "b" }

func reset(l *List[int]) { l.items = nil }

type Query struct{}

func (q *Query) Filter() *Query { return q }

func narrowed(base *Query) *Query {
	q := base
	q = (q).Filter()
	return q
}

func kinds(e error) {
	switch v := e.(type) {
	case *Query, *List[int]:
		_ = v
	}
}

func ordered(flag bool) int {
	v := 1
	v = 2
	w := 1
	if flag {
		w = 2
	}
	return v + w
}
`,
};

describe("the statements that write a name", () => {
  const file = "app/statements.go";
  const fn = (at: GoFixture, name: string) =>
    at.key(file, `func ${name}`, "function_declaration");

  it("declares a for clause's variable in the loop, and `i++` writes it", async () => {
    const at = await project(STATEMENTS);
    const loop = at.key(file, "for i := 0", "for_statement");

    expect(keyOfRead(at, file, "i < n")).toBe(nameKey(loop, "i"));
    expect(at.rows("writesUnstated", nameKey(loop, "i"))).toEqual([""]);
  });

  it("writes a name a range clause or a receive assigns with `=`", async () => {
    const at = await project(STATEMENTS);
    const loop = fn(at, "loop");

    expect(at.rows("writesUnstated", nameKey(loop, "k"))).toEqual([""]);
    expect(at.rows("writesUnstated", nameKey(loop, "total"))).toEqual([""]);
  });

  it("gives a receive clause's first name the value received, and ok no value", async () => {
    const at = await project(STATEMENTS);
    const clause = at.key(file, "case msg", "communication_case");
    const withOk = at.key(file, "case v, ok", "communication_case");

    expect(keyOfRead(at, file, "msg\n")).toBe(nameKey(clause, "msg"));
    expect(at.rows("binds", nameKey(clause, "msg"))).toEqual([
      at.key(file, "<-ch", "unary_expression"),
    ]);
    expect(at.rows("binds", nameKey(withOk, "v"))).toEqual([
      at.key(file, "<-ch", "unary_expression", 1),
    ]);
    expect(at.rows("writesUnstated", nameKey(withOk, "ok"))).toEqual([""]);
  });

  it("states a local var and const with their values, and a local type", async () => {
    const at = await project(STATEMENTS);
    const locals = fn(at, "locals");

    expect(at.rows("binds", nameKey(locals, "limit"))).toEqual([
      at.key(file, "3", "int_literal"),
    ]);
    expect(at.rows("binds", nameKey(locals, "b"))).toEqual([
      at.key(file, "2\n\tvar r", "int_literal"),
    ]);
    expect(at.rows("binds", nameKey(locals, "row"))).toEqual([
      at.key(file, "row struct", "type_spec"),
    ]);
    expect(keyOfRead(at, file, "count+limit")).toBe(nameKey(locals, "count"));
  });

  it("finds a method through a local whose type another package declares", async () => {
    const at = await project(STATEMENTS);
    const save = at.key(
      "model/row.go",
      "func (r *Row) Save",
      "method_declaration",
    );

    expect(
      at.resolvesTo(at.key(file, "r.Save", "selector_expression")),
    ).toEqual([save]);
  });

  it("states no type for a name whose type is a type parameter", async () => {
    const at = await project(STATEMENTS);
    const first = at.key(file, "func (l *List[T]) First", "method_declaration");
    const key = at.key(file, "Key K", "field_identifier");

    expect(keyOfRead(at, file, "zero\n")).toBe(nameKey(first, "zero"));
    expect(at.rows("instanceOf", nameKey(first, "zero"))).toEqual([]);
    expect(at.rows("instanceOf", key)).toEqual([]);
  });

  it("finds a method of a generic type through its instantiation", async () => {
    const at = await project(STATEMENTS);
    const first = at.key(file, "func (l *List[T]) First", "method_declaration");

    expect(
      at.resolvesTo(at.key(file, "l.First", "selector_expression")),
    ).toEqual([first]);
  });

  it("settles writes that run in order, and keeps each value of a write in a branch", async () => {
    const at = await project(STATEMENTS);
    const ordered = fn(at, "ordered");

    expect(at.rows("endsHolding", nameKey(ordered, "v"))).toEqual([
      at.key(file, "2\n\tw := 1", "int_literal"),
    ]);
    expect(at.rows("mayHold", nameKey(ordered, "w"))).toEqual(
      [
        at.key(file, "1\n\tif flag", "int_literal"),
        at.key(file, "2\n\t}\n\treturn v", "int_literal"),
      ].sort(),
    );
    expect(at.rows("writesAllStated", nameKey(ordered, "w"))).toEqual([""]);
  });

  it("keeps a function's write to a package variable as one more value", async () => {
    const at = await project(STATEMENTS);
    const mode = nameKey(at.path("app"), "mode");

    expect(at.rows("mayHold", mode)).toEqual(
      [
        at.key(file, '"a"', "interpreted_string_literal"),
        at.key(file, '"b"', "interpreted_string_literal"),
      ].sort(),
    );
    expect(at.rows("writesAllStated", mode)).toEqual([""]);
  });

  it("counts the nil a function variable starts as beside each function a branch sets it to", async () => {
    const at = await project({
      "step.go": `package app

func trace() {}

func run(verbose bool) {
	var step func()
	if verbose {
		step = trace
	}
	step()
}
`,
    });
    const step = nameKey(
      at.key("step.go", "func run", "function_declaration"),
      "step",
    );
    const startsAs = at.key("step.go", "func()\n", "function_type");

    expect(at.rows("placeholderValue", startsAs)).toEqual([""]);
    expect(at.rows("mayHold", step)).toContain(startsAs);
    expect(at.resolvesTo(step)).toEqual([
      at.key("step.go", "func trace", "function_declaration"),
    ]);
  });

  it("does not take a write to a field for a write to the name it is read off", async () => {
    const at = await project(STATEMENTS);
    const reset = fn(at, "reset");

    expect(at.rows("writesUnstated", nameKey(reset, "l"))).toEqual([]);
    expect(at.rows("mayHold", nameKey(reset, "l"))).toEqual([]);
  });

  it("keeps the value a name started with when a call on it narrows it", async () => {
    const at = await project(STATEMENTS);
    const narrowed = fn(at, "narrowed");

    expect(at.rows("endsHolding", nameKey(narrowed, "q"))).toEqual([
      nameKey(narrowed, "base"),
    ]);
  });

  it("states no type for a type switch alias in a clause that lists two types", async () => {
    const at = await project(STATEMENTS);
    const clause = at.key(file, "case *Query, *List", "type_case");

    expect(at.rows("instanceOf", nameKey(clause, "v"))).toEqual([]);
  });

  it("makes an anonymous struct type the type of a name declared with it", async () => {
    const at = await project(STATEMENTS);
    const locals = fn(at, "locals");
    const struct = at.key(file, "struct{ Port int }", "struct_type");

    expect(at.rows("instanceOf", nameKey(locals, "cfg"))).toEqual([struct]);
    expect(at.rows("holdsProperty", struct)).toEqual([
      `Port ${at.key(file, "Port int", "field_identifier")}`,
    ]);
  });
});

describe("what a read refers to", () => {
  it("finds a package-level name another file of the package declares", async () => {
    const at = await project({
      "app/a.go": "package app\n\nvar limit = 10\n",
      "app/b.go": "package app\n\nfunc max() int { return limit }\n",
    });

    expect(keyOfRead(at, "app/b.go", "limit")).toBe(
      nameKey(at.path("app"), "limit"),
    );
    expect(at.rows("binds", nameKey(at.path("app"), "limit"))).toEqual([
      at.key("app/a.go", "10", "int_literal"),
    ]);
  });

  it("looks a universe name up last", async () => {
    const at = await project({
      "app/len.go":
        "package app\n\nfunc size(s string) int { return len(s) }\n",
    });

    expect(
      readName(
        at.names("app/len.go"),
        at.node("app/len.go", "len(s)", "identifier"),
      ).kind,
    ).toBe("universe");
  });

  it("takes a parameter's declared type for a method read off it", async () => {
    const at = await project({
      "app/store.go": `package app

type Store struct{}

func (s *Store) Get() int { return 1 }

func handle(store *Store) int { return store.Get() }
`,
    });
    const get = at.key(
      "app/store.go",
      "func (s *Store) Get",
      "method_declaration",
    );

    expect(
      at.resolvesTo(at.key("app/store.go", "store.Get", "selector_expression")),
    ).toEqual([get]);
  });
});

describe("a name a function declares that is also its package's", () => {
  const USER = `package user

type User struct{}

func (u *User) Save(n int) {}

func New(n int) *User { return &User{} }

func Save(n int) {}
`;

  /** What a call in a file importing `user` runs, by the text of the call: the User method, the package's function, or neither. */
  async function runs(source: string): Promise<(call: string) => string[]> {
    const at = await project({
      "user/user.go": USER,
      "app/app.go": `package app

import "example.com/app/user"

type Account struct{}

${source}`,
    });
    const known = new Map([
      [
        at.key("user/user.go", "func (u *User) Save", "method_declaration"),
        "method",
      ],
      [
        at.key("user/user.go", "func Save", "function_declaration"),
        "package function",
      ],
      [at.key("user/user.go", "func New", "function_declaration"), "New"],
    ]);
    return (call) =>
      at
        .resolvesTo(at.key("app/app.go", call, "selector_expression"))
        .map((key) => known.get(key) ?? key);
  }

  it("is the package in a signature and the parameter or result in the body", async () => {
    const run = await runs(`
func parameter(user *user.User) { user.Save(1) }

func several(id int, user, other *user.User, last user.User) (err error) {
	user.Save(2)
	other.Save(3)
	last.Save(4)
	return nil
}

func result(id int) (user *user.User) {
	user.Save(5)
	return
}

func unnamed(id int) *user.User { return user.New(6) }
`);

    for (const call of [
      "user.Save(1)",
      "user.Save(2)",
      "other.Save(3)",
      "last.Save(4)",
      "user.Save(5)",
    ]) {
      expect(run(call)).toEqual(["method"]);
    }
    expect(run("user.New(6)")).toEqual(["New"]);
  });

  it("is the package in the signature of a method whose receiver has the name", async () => {
    const run = await runs(`
func (user *Account) Save(n int) {}

func (user *Account) Copy(from *user.User) (to *user.User) {
	user.Save(1)
	from.Save(2)
	to.Save(3)
	return
}
`);

    expect(run("from.Save(2)")).toEqual(["method"]);
    expect(run("to.Save(3)")).toEqual(["method"]);
    const [own, ...rest] = run("user.Save(1)");
    expect(own).toContain("app/app.go");
    expect(rest).toEqual([]);
  });

  it("is the package again where a closure's parameter is out of scope", async () => {
    const run = await runs(`
func closures() {
	each := func(user *user.User) (err error) {
		user.Save(1)
		return nil
	}
	each(nil)
	user.Save(2)
	func(id int) (user *user.User) {
		user.Save(3)
		return
	}(1)
}
`);

    expect(run("user.Save(1)")).toEqual(["method"]);
    expect(run("user.Save(2)")).toEqual(["package function"]);
    expect(run("user.Save(3)")).toEqual(["method"]);
  });

  it("is the package up to the end of the statement that declares a variable of the name", async () => {
    const run = await runs(`
func declared() {
	user.Save(1)
	var user *user.User
	user.Save(2)
}

func short() {
	user := user.New(3)
	user.Save(4)
}

func inHeader() {
	if user := user.New(5); user != nil {
		user.Save(6)
	}
	user.Save(7)
}
`);

    expect(run("user.Save(1)")).toEqual(["package function"]);
    expect(run("user.Save(2)")).toEqual(["method"]);
    expect(run("user.New(3)")).toEqual(["New"]);
    expect(run("user.Save(4)")).toEqual(["method"]);
    expect(run("user.New(5)")).toEqual(["New"]);
    expect(run("user.Save(6)")).toEqual(["method"]);
    expect(run("user.Save(7)")).toEqual(["package function"]);
  });

  it("is the package in the types a type switch's case lists, and the value in the case's body", async () => {
    const run = await runs(`
func inCase(value any) {
	switch user := value.(type) {
	case *user.User:
		user.Save(1)
	}
}
`);

    expect(run("user.Save(1)")).toEqual(["method"]);
  });

  it("is the type in a receiver that has the name of its own type", async () => {
    const run = await runs(`
type ledger struct{}

func (ledger *ledger) Post(n int) {}

func (ledger *ledger) Close() { ledger.Post(1) }
`);

    expect(run("ledger.Post(1)")).toHaveLength(1);
  });
});

describe("whether an identifier is a read", () => {
  it("does not read a struct literal's keys, and reads a map literal's", async () => {
    const tree = await parseGo(`package app

type Server struct{ repo int }

func build(r int, k string) {
	_ = Server{repo: r}
	_ = map[string]int{k: r}
}
`);

    expect(isNameRead(firstNodeOf(tree.rootNode, "repo: r"))).toBe(false);
    expect(isNameRead(firstNodeOf(tree.rootNode, "r}"))).toBe(true);
    expect(isNameRead(firstNodeOf(tree.rootNode, "k: r"))).toBe(true);
  });

  it("does not read the left of a plain assignment, and reads it in `x += 1`", async () => {
    const tree = await parseGo(
      "package app\n\nfunc f() {\n\tx := 0\n\tx = 1\n\tx += 2\n}\n",
    );

    expect(isNameRead(firstNodeOf(tree.rootNode, "x := 0"))).toBe(false);
    expect(isNameRead(firstNodeOf(tree.rootNode, "x = 1"))).toBe(false);
    expect(isNameRead(firstNodeOf(tree.rootNode, "x += 2"))).toBe(true);
  });

  it("does not read a key of a struct literal nested in a slice or a map literal", async () => {
    const tree = await parseGo(`package app

type Server struct{ repo int }

func build(r int) {
	_ = []Server{{repo: r}}
	_ = map[string]Server{"a": {repo: r}}
	_ = map[Server]int{{repo: r}: 1}
	_ = [][]int{{r}}
}
`);
    const root = tree.rootNode;
    const nth = (text: string, index: number) => {
      let at = -1;
      for (let seen = 0; seen <= index; seen += 1) {
        at = root.text.indexOf(text, at + 1);
      }
      return root.descendantForIndex(at, at + 1);
    };

    expect(isNameRead(nth("repo: r", 0))).toBe(false);
    expect(isNameRead(nth("repo: r", 1))).toBe(false);
    expect(isNameRead(nth("repo: r", 2))).toBe(false);
    expect(isNameRead(firstNodeOf(root, "r}}\n}"))).toBe(true);
  });

  it("does not read the blank name, a range clause's left, or a type switch's alias", async () => {
    const tree = await parseGo(`package app

func f(m map[string]int, e any) {
	var k string
	for k = range m {
	}
	switch v := e.(type) {
	default:
		_ = v
	}
}
`);
    const root = tree.rootNode;

    expect(isNameRead(firstNodeOf(root, "k = range"))).toBe(false);
    expect(isNameRead(firstNodeOf(root, "v := e"))).toBe(false);
    expect(isNameRead(firstNodeOf(root, "_ = v"))).toBe(false);
  });
});

describe("which names another package can read", () => {
  it("takes a name starting with a capital letter", () => {
    expect(isExported("Open")).toBe(true);
    expect(isExported("Éclair")).toBe(true);
    expect(isExported("open")).toBe(false);
    expect(isExported("_Open")).toBe(false);
    expect(isExported("")).toBe(false);
  });
});

describe("a node's key", () => {
  it("is its file and its span", async () => {
    const tree = await parseGo("package app\n");
    expect(nodeKey("/a.go", tree.rootNode)).toBe(
      `/a.go:0-${tree.rootNode.endIndex}`,
    );
  });
});
