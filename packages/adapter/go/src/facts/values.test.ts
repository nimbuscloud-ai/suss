import { afterEach, describe, expect, it } from "vitest";

import { goFixture } from "../__fixtures__/goProject.js";
import { nameKey } from "./names.js";
import { formatPieces } from "./values.js";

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

const MODELS = `package shop

type Parcel struct {
	Weight int
}

func (p *Parcel) Ship() error { return nil }

type Ledger struct{}

func (l *Ledger) Record(p *Parcel) {}

type Missing struct{}

func (m *Missing) Error() string { return "missing" }
`;

const file = "shop/flow.go";

/** The functions a read of `text`, a selector, resolves to. */
function selectorResolves(at: GoFixture, text: string, nth = 0): string[] {
  return at.resolvesTo(at.key(file, text, "selector_expression", nth));
}

function method(at: GoFixture, text: string): string {
  return at.key("shop/models.go", text, "method_declaration");
}

describe("what a call gives back", () => {
  const FLOW = `package shop

func NewLedger() *Ledger { return &Ledger{} }

func FindParcel(id int) (*Parcel, error) { return nil, nil }

func Flow(id int) {
	ledger := NewLedger()
	ledger.Record(nil)
	parcel, err := FindParcel(id)
	if err != nil {
		return
	}
	parcel.Ship()
}
`;

  it("types a call's value by the function's one declared result", async () => {
    const at = await project({ "shop/models.go": MODELS, [file]: FLOW });

    expect(selectorResolves(at, "ledger.Record")).toEqual([
      method(at, "func (l *Ledger) Record"),
    ]);
  });

  it("types each name taken from several results by that result's position", async () => {
    const at = await project({ "shop/models.go": MODELS, [file]: FLOW });

    expect(selectorResolves(at, "parcel.Ship")).toEqual([
      method(at, "func (p *Parcel) Ship"),
    ]);
  });

  it("states what each return gives back, several values as one sequence", async () => {
    const at = await project({ "shop/models.go": MODELS, [file]: FLOW });
    const find = at.key(file, "func FindParcel", "function_declaration");
    const returned = at.key(file, "nil, nil", "expression_list");

    expect(at.rows("returnsValue", find)).toEqual([returned]);
    expect(at.rows("holdsProperty", returned)).toEqual([
      `0 ${at.key(file, "nil, nil", "nil")}`,
      `1 ${at.key(file, "nil }", "nil")}`,
    ]);
  });
});

describe("the values an expression is written as", () => {
  const VALUES = `package shop

func Values(raw any, byID map[int]*Parcel, list []*Parcel, ch chan *Parcel) {
	built := &Parcel{Weight: 2}
	built.Ship()
	made := new(Parcel)
	made.Ship()
	missing := raw.(*Missing)
	missing.Error()
	byID[7].Ship()
	list[0].Ship()
	for _, each := range list {
		each.Ship()
	}
	received := <-ch
	received.Ship()
	nested := []*Parcel{{Weight: 1}}
	_ = nested
}
`;

  it("reads a struct literal as a construction of its type", async () => {
    const at = await project({ "shop/models.go": MODELS, [file]: VALUES });
    const literal = at.key(file, "&Parcel{", "unary_expression");
    const composite = at.key(file, "Parcel{Weight: 2}", "composite_literal");

    expect(selectorResolves(at, "built.Ship")).toEqual([
      method(at, "func (p *Parcel) Ship"),
    ]);
    expect(at.rows("callArgCount", composite)).toEqual(["1"]);
    expect(at.rows("holdsProperty", composite)).toEqual([
      `Weight ${at.key(file, "2}", "int_literal")}`,
    ]);
    expect(at.rows("call", literal)).toEqual([]);
  });

  it("reads new(T), a type assertion, an index and a receive as one of their type", async () => {
    const at = await project({ "shop/models.go": MODELS, [file]: VALUES });
    const ship = method(at, "func (p *Parcel) Ship");

    expect(selectorResolves(at, "made.Ship")).toEqual([ship]);
    expect(selectorResolves(at, "missing.Error")).toEqual([
      method(at, "func (m *Missing) Error"),
    ]);
    expect(selectorResolves(at, "byID[7].Ship")).toEqual([ship]);
    expect(selectorResolves(at, "list[0].Ship")).toEqual([ship]);
    expect(selectorResolves(at, "each.Ship")).toEqual([ship]);
    expect(selectorResolves(at, "received.Ship")).toEqual([ship]);
  });

  it("gives the first name of a comma-ok receive or index the value, and ok none", async () => {
    const at = await project({
      "shop/models.go": MODELS,
      [file]: `package shop

func Take(ch chan *Parcel, byID map[int]*Parcel) {
	got, ok := <-ch
	got.Ship()
	found, present := byID[1]
	found.Ship()
	_, _ = ok, present
}
`,
    });
    const fn = at.key(file, "func Take", "function_declaration");
    const ship = method(at, "func (p *Parcel) Ship");

    expect(selectorResolves(at, "got.Ship")).toEqual([ship]);
    expect(selectorResolves(at, "found.Ship")).toEqual([ship]);
    expect(at.rows("binds", nameKey(fn, "ok"))).toEqual([]);
    expect(at.rows("binds", nameKey(fn, "present"))).toEqual([]);
  });

  it("reads new of a predeclared, written, imported or unknown type as a construction", async () => {
    const at = await project({
      "model/model.go": "package model\n\ntype Order struct{}\n",
      [file]: `package shop

import "example.com/app/model"

func Make() {
	_ = new(int)
	_ = new([]string)
	_ = new(model.Order)
	_ = new(Unknown)
}
`,
      "shop/dot.go": `package shop

import . "example.com/app/model"

func MakeDot() {
	_ = new(Order)
}
`,
    });
    const calls = (relative: string, text: string) =>
      at.rows("call", at.key(relative, text, "call_expression")).length;

    expect(calls(file, "new(int)")).toBe(1);
    expect(calls(file, "new([]string)")).toBe(1);
    expect(calls(file, "new(model.Order)")).toBe(1);
    expect(calls(file, "new(Unknown)")).toBe(1);
    expect(calls("shop/dot.go", "new(Order)")).toBe(1);
  });

  it("constructs an element literal whose type the outer literal gives", async () => {
    const at = await project({ "shop/models.go": MODELS, [file]: VALUES });
    const parcel = nameKey(at.path("shop"), "Parcel");

    expect(
      at.rows("call", at.key(file, "{Weight: 1}", "literal_value")),
    ).toEqual([parcel]);
  });
});

describe("a value whose declaration decides what it is", () => {
  it("reads new(x) of a value as that value", async () => {
    const at = await project({
      "shop/models.go": MODELS,
      [file]: `package shop

func Copy(parcel *Parcel) {
	copied := new(parcel)
	copied.Ship()
}
`,
    });

    expect(
      at.rows("call", at.key(file, "new(parcel)", "call_expression")),
    ).toEqual([]);
    expect(selectorResolves(at, "copied.Ship")).toEqual([
      method(at, "func (p *Parcel) Ship"),
    ]);
  });

  it("reads table[kind](x) as a call of the table's entry, and Pair[int](x) as a conversion", async () => {
    const at = await project({
      [file]: `package shop

type Pair[T any] struct{ Left T }

var handlers = map[string]func(int){"created": onCreated}

func onCreated(id int) {}

func Dispatch(kind string, id int) {
	handlers[kind](id)
	_ = Pair[int](id)
}
`,
    });
    const indexed = at.key(file, "handlers[kind]", "generic_type");

    expect(at.rows("choosesWrittenEntry", indexed)).toEqual([
      nameKey(at.path("shop"), "handlers"),
    ]);
    expect(
      at.rows(
        "call",
        at.key(file, "handlers[kind](id)", "type_conversion_expression"),
      ),
    ).toEqual([indexed]);
    expect(
      at.rows(
        "call",
        at.key(file, "Pair[int](id)", "type_conversion_expression"),
      ),
    ).toEqual([nameKey(at.path("shop"), "Pair")]);
  });

  it("reads table[kind](x) through a local table, and []byte(s) as a conversion", async () => {
    const at = await project({
      [file]: `package shop

func Run(kind string, id int, s string) {
	table := map[string]func(int){}
	table[kind](id)
	_ = []byte(s)
}
`,
    });
    const fn = at.key(file, "func Run", "function_declaration");

    expect(
      at.rows(
        "choosesWrittenEntry",
        at.key(file, "table[kind]", "generic_type"),
      ),
    ).toEqual([nameKey(fn, "table")]);
    expect(
      at.rows("call", at.key(file, "[]byte(s)", "type_conversion_expression")),
    ).toHaveLength(1);
  });

  it("reads Pair[Kind](x) as a conversion when Pair comes from a dot import, or from nowhere the run read", async () => {
    const at = await project({
      "types/types.go": "package types\n\ntype Pair[T any] struct{ Left T }\n",
      [file]: `package shop

import . "example.com/app/types"

type Kind string

func Run(x int) {
	_ = Pair[Kind](x)
	_ = Missing[Kind](x)
}
`,
    });

    expect(at.db.facts("choosesWrittenEntry")).toEqual([]);
  });

  it("gives a list what is appended to it, and any entry of a list that is spread there", async () => {
    const at = await project({
      [file]: `package shop

type Queue struct{ jobs []func() }

func Fill(q *Queue, more []func(), job func()) {
	list := []func(){}
	list = append(list, job, more...)
	q.jobs = append(q.jobs, job)
	copied := append(list, job)
	list = append(more, job)
	_ = copied
}
`,
    });
    const fn = at.key(file, "func Fill", "function_declaration");
    const [list, job] = [nameKey(fn, "list"), nameKey(fn, "job")];
    const jobs = at.key(file, "q.jobs", "selector_expression", 1);
    const spread = at.key(file, "more...", "variadic_argument");

    const added = at.db.facts("holdsUnderKey");
    expect(added).toHaveLength(3);
    expect(added).toEqual(
      expect.arrayContaining([
        [list, job],
        [list, spread],
        [jobs, job],
      ]),
    );
    expect(at.rows("choosesWrittenEntry", spread)).toEqual([
      nameKey(fn, "more"),
    ]);
  });

  it("calls a generic function with its type written out, whatever the call passes", async () => {
    const at = await project({
      "conv/conv.go": `package conv

func Each[T any](xs []T, fn func(T)) {}
`,
      [file]: `package shop

import "example.com/app/conv"

type Order struct{}

func Pick[T any](a, b T) T { return a }

func Run[U any](a, b U, orders []Order, show func(Order)) {
	Pick[int](1, 2)
	Pick[U](a, b)
	Pick[*Order](nil, nil)
	Pick[[]byte](nil, nil)
	conv.Each[Order](orders, show)
	chosen := Pick[int]
	chosen(1, 2)
}
`,
    });
    const pick = at.key(file, "func Pick", "function_declaration");
    const calls = [
      "Pick[int](1, 2)",
      "Pick[U](a, b)",
      "Pick[*Order](nil, nil)",
      "Pick[[]byte](nil, nil)",
      "chosen(1, 2)",
    ];

    for (const call of calls) {
      const [callee] = at.rows("call", at.key(file, call, "call_expression"));
      expect(at.resolvesTo(callee ?? ""), call).toEqual([pick]);
    }
    const [each] = at.rows(
      "call",
      at.key(file, "conv.Each[Order](orders, show)", "call_expression"),
    );
    expect(at.resolvesTo(each ?? "")).toEqual([
      at.key("conv/conv.go", "func Each", "function_declaration"),
    ]);
    expect(at.db.facts("choosesWrittenEntry")).toEqual([]);
  });

  it("reads an entry when the index is a value, even one that shares a type's name", async () => {
    const at = await project({
      [file]: `package shop

type Kind string

func Run(steps map[string]func(int, int), kind string, at *string, Kind string) {
	steps[kind](1, 2)
	steps[*at](1, 2)
	steps[Kind](1, 2)
	steps[unknown](1, 2)
}
`,
    });
    const steps = nameKey(
      at.key(file, "func Run", "function_declaration"),
      "steps",
    );

    for (const read of [
      "steps[kind]",
      "steps[*at]",
      "steps[Kind]",
      "steps[unknown]",
    ]) {
      const key = at.key(file, read, "index_expression");
      expect(at.rows("choosesWrittenEntry", key), read).toEqual([steps]);
    }
  });

  it("calls a function that shadows a builtin as itself", async () => {
    const at = await project({
      [file]: `package shop

func make(n int) []int { return nil }

func Build() {
	_ = make(3)
}
`,
    });

    expect(at.rows("call", at.key(file, "make(3)", "call_expression"))).toEqual(
      [nameKey(at.path("shop"), "make")],
    );
  });
});

describe("slices and keys a literal works out", () => {
  it("states a slice of a value as a written value, and a computed key by the expression that computes it", async () => {
    const at = await project({
      [file]: `package shop

type Kind string

const Low Kind = "low"

func Weights(s string) {
	_ = s[1:3]
	_ = map[Kind]int{Low: 1, "high": 2}
}
`,
    });
    const literal = at.key(
      file,
      'map[Kind]int{Low: 1, "high": 2}',
      "composite_literal",
    );

    expect(
      at.rows("writtenValue", at.key(file, "s[1:3]", "slice_expression")),
    ).toEqual([""]);
    expect(at.rows("holdsUnderKey", literal)).toEqual([
      at.key(file, "1", "int_literal", 1),
    ]);
    expect(at.rows("computedKeyAt", literal)).toEqual([
      `0 ${nameKey(at.path("shop"), "Low")}`,
    ]);
  });

  it("numbers the elements of a struct or a named type, each under its field, its key or its position", async () => {
    const at = await project({
      [file]: `package shop

type Pair struct{ A, B int }

type Sizes map[string]int

func Make() {
	_ = Pair{B: 2, A: 1}
	_ = Pair{3, 4}
	_ = Sizes{"small": 5}
}
`,
    });
    const rowsOf = (text: string) => {
      const literal = at.key(file, text, "composite_literal");
      return [
        at.rows("holdsProperty", literal),
        at.rows("writtenEntryAt", literal),
      ];
    };
    const int = (text: string) => at.key(file, text, "int_literal");

    expect(rowsOf("Pair{B")).toEqual([
      [`A ${int("1")}`, `B ${int("2")}`],
      [`0 ${int("2")} value`, `1 ${int("1")} value`],
    ]);
    expect(rowsOf("Pair{3")).toEqual([
      [`0 ${int("3")}`, `1 ${int("4")}`],
      [`0 ${int("3")} value`, `1 ${int("4")} value`],
    ]);
    expect(rowsOf("Sizes{")).toEqual([
      [`small ${int("5")}`],
      [`0 ${int("5")} value`],
    ]);
  });
});

describe("a value that goes through a channel", () => {
  it("is under a key of the channel, and a receive reads one of them", async () => {
    const at = await project({
      [file]: `package shop

func Pass(ch chan int) {
	ch <- 7
	got := <-ch
	_ = got
}
`,
    });
    const channel = nameKey(
      at.key(file, "func Pass", "function_declaration"),
      "ch",
    );

    expect(at.rows("holdsUnderKey", channel)).toEqual([
      at.key(file, "7", "int_literal"),
    ]);
    expect(
      at.rows("choosesWrittenEntry", at.key(file, "<-ch", "unary_expression")),
    ).toEqual([channel]);
  });
});

describe("a type switch", () => {
  const SWITCH = `package shop

func Describe(raw any) {
	switch v := raw.(type) {
	case *Parcel:
		v.Ship()
	case *Missing, *Ledger:
		_ = v
	default:
		_ = v
	}
}
`;

  it("types the alias in a clause of one type, and gives it the switched value otherwise", async () => {
    const at = await project({ "shop/models.go": MODELS, [file]: SWITCH });
    const several = at.key(file, "case *Missing", "type_case");
    const fallback = at.key(file, "default:\n\t\t_ = v", "default_case");
    const raw = nameKey(
      at.key(file, "func Describe", "function_declaration"),
      "raw",
    );

    expect(selectorResolves(at, "v.Ship")).toEqual([
      method(at, "func (p *Parcel) Ship"),
    ]);
    expect(at.rows("binds", nameKey(several, "v"))).toEqual([raw]);
    expect(at.rows("binds", nameKey(fallback, "v"))).toEqual([raw]);
  });
});

describe("templates and comparisons", () => {
  const TEMPLATES = `package shop

import (
	"fmt"
	other "example.com/app/fmt"
)

func Paths(id string, n int) (string, string, string, bool) {
	a := fmt.Sprintf("/parcels/%s/items/%d", id, n)
	b := "/parcels/" + id + "/items"
	c := other.Sprintf("/parcels/%s", id)
	return a, b, c, id != ""
}
`;

  it("states fmt.Sprintf and a + of strings as parts and holes", async () => {
    const at = await project({
      [file]: TEMPLATES,
      "fmt/fmt.go":
        "package fmt\n\nfunc Sprintf(f string, a ...any) string { return f }\n",
    });
    const fn = at.key(file, "func Paths", "function_declaration");
    const id = nameKey(fn, "id");
    const sprintf = at.key(
      file,
      'fmt.Sprintf("/parcels/%s/items/%d", id, n)',
      "call_expression",
    );
    const sum = at.key(
      file,
      '"/parcels/" + id + "/items"',
      "binary_expression",
    );
    const other = at.key(
      file,
      'other.Sprintf("/parcels/%s", id)',
      "call_expression",
    );

    expect(at.rows("partAt", sprintf)).toEqual(["0 /parcels/", "2 /items/"]);
    expect(at.rows("holeAt", sprintf)).toEqual([
      `1 ${id}`,
      `3 ${nameKey(fn, "n")}`,
    ]);
    expect(at.rows("partAt", sum)).toEqual(["0 /parcels/", "2 /items"]);
    expect(at.rows("holeAt", sum)).toEqual([`1 ${id}`]);
    expect(at.rows("partAt", other)).toEqual([]);
  });

  it("states what a comparison compares and with which operator", async () => {
    const at = await project({
      [file]: TEMPLATES,
      "fmt/fmt.go":
        "package fmt\n\nfunc Sprintf(f string, a ...any) string { return f }\n",
    });
    const fn = at.key(file, "func Paths", "function_declaration");

    expect(
      at.rows("comparesWith", at.key(file, 'id != ""', "binary_expression")),
    ).toEqual([
      `${nameKey(fn, "id")} != ${at.key(file, '""', "interpreted_string_literal")}`,
    ]);
  });
});

describe("formatPieces", () => {
  it("pairs each verb with an argument and keeps %% as text", () => {
    expect(formatPieces("%d%% of %v", ["a", "b"])).toEqual([
      { text: "" },
      { hole: "a" },
      { text: "% of " },
      { hole: "b" },
      { text: "" },
    ]);
  });

  it("gives up on a verb that takes its argument by index or its width from one", () => {
    expect(formatPieces("%[1]s", ["a"])).toBeNull();
    expect(formatPieces("%*d", ["a", "b"])).toBeNull();
    expect(formatPieces("%s %s", ["a"])).toBeNull();
  });
});

describe("const and iota", () => {
  it("gives a const spec without a value the iota of the spec that writes one", async () => {
    const at = await project({
      [file]: `package shop

const (
	Pending = iota
	Shipped
)
`,
    });
    const shipped = at.key(file, "Shipped", "identifier");

    expect(at.rows("binds", nameKey(at.path("shop"), "Shipped"))).toEqual([
      shipped,
    ]);
    expect(at.rows("writtenValue", shipped)).toEqual([""]);
  });

  it("gives a const spec without a value the same value when the spec before writes no iota", async () => {
    const at = await project({
      [file]: `package shop

const (
	Low = "low"
	Also
)
`,
    });

    expect(at.rows("binds", nameKey(at.path("shop"), "Also"))).toEqual([
      at.key(file, '"low"', "interpreted_string_literal"),
    ]);
  });
});

describe("a range clause", () => {
  it("states positions for a literal it ranges over, none for a call, and a channel's element", async () => {
    const at = await project({
      "shop/models.go": MODELS,
      [file]: `package shop

func parcels() []*Parcel { return nil }

func Loop(ch chan *Parcel) {
	for i, p := range []*Parcel{} {
		_, _ = i, p
	}
	for j, q := range parcels() {
		_, _ = j, q
	}
	for r := range ch {
		r.Ship()
	}
}
`,
    });
    const first = at.key(file, "for i, p", "for_statement");
    const second = at.key(file, "for j, q", "for_statement");
    const third = at.key(file, "for r", "for_statement");
    const fn = at.key(file, "func Loop", "function_declaration");

    expect(at.rows("positionOf", nameKey(first, "i"))).toEqual([
      nameKey(first, "p"),
    ]);
    expect(at.rows("positionOf", nameKey(second, "j"))).toEqual([]);
    expect(at.rows("elementOf", nameKey(third, "r"))).toEqual([
      nameKey(fn, "ch"),
    ]);
    expect(selectorResolves(at, "r.Ship")).toEqual([
      method(at, "func (p *Parcel) Ship"),
    ]);
  });

  it("reads one entry through the element's name, and may call what isn't declared as a collection", async () => {
    const at = await project({
      [file]: `package shop

func Loop(ch chan int, all []int, given Sizes) {
	for _, one := range all {
		_ = one
	}
	for i := range all {
		_ = i
	}
	for got := range ch {
		_ = got
	}
	for range 3 {
	}
	for range given {
	}
}
`,
      "shop/sizes.go": "package shop\n\ntype Sizes map[string]int\n",
    });
    const fn = at.key(file, "func Loop", "function_declaration");
    const readBy = (name: string) =>
      at.rows("choosesWrittenEntry", at.key(file, name, "identifier"));
    const loop = at.key(file, "range given", "range_clause");

    expect(readBy("one := range")).toEqual([nameKey(fn, "all")]);
    expect(readBy("i := range")).toEqual([]);
    expect(readBy("got := range")).toEqual([nameKey(fn, "ch")]);
    expect(at.db.facts("loopsOver")).toEqual([[loop, nameKey(fn, "given")]]);
    expect(at.db.has("makesCall", [fn, loop])).toBe(true);
  });
});

describe("writes to a field", () => {
  it("settles a field a function writes through its own variable, and leaves others unplaced", async () => {
    const at = await project({
      "shop/models.go": MODELS,
      [file]: `package shop

func Weigh(given *Parcel) {
	parcel := &Parcel{}
	parcel.Weight = 3
	given.Weight = 4
}
`,
    });
    const fn = at.key(file, "func Weigh", "function_declaration");

    expect(at.rows("storesProperty", nameKey(fn, "parcel"))).toEqual([
      `Weight ${at.key(file, "3", "int_literal")} name`,
    ]);
    expect(at.rows("storesProperty", nameKey(fn, "given"))).toEqual([
      `Weight ${at.key(file, "4", "int_literal")} unplaced`,
    ]);
  });

  it("makes a write through a pointer receiver the method's own, in a closure too", async () => {
    const at = await project({
      "shop/models.go": MODELS,
      [file]: `package shop

func (p *Parcel) Weigh() {
	p.Weight = 1
	p.Weight = 2
	each(func() { p.Label = "a" })
}

func (p *Parcel) Pick(heavy bool) {
	if heavy {
		p.Weight = 8
	} else {
		p.Weight = 9
	}
}

func (p Parcel) Copy() {
	p.Weight = 7
}
`,
    });
    const method = (name: string) =>
      at.key(
        file,
        `func (p ${name === "Copy" ? "" : "*"}Parcel) ${name}(`,
        "method_declaration",
      );
    const int = (text: string) => at.key(file, text, "int_literal");

    const label = at.key(file, '"a"', "interpreted_string_literal");
    expect(at.rows("storesProperty", method("Weigh"))).toEqual(
      [`Label ${label} receiver`, `Weight ${int("2")} receiver`].sort(),
    );
    expect(at.rows("storesProperty", nameKey(method("Weigh"), "p"))).toEqual([
      `Weight ${int("1")} unplaced`,
    ]);
    expect(at.rows("storesProperty", method("Pick"))).toEqual(
      [`Weight ${int("8")} receiver`, `Weight ${int("9")} receiver`].sort(),
    );
    expect(at.rows("storesProperty", method("Copy"))).toEqual([]);
    expect(at.rows("storesProperty", nameKey(method("Copy"), "p"))).toEqual([
      `Weight ${int("7")} unplaced`,
    ]);
  });

  it("leaves a value written over, and a write through a chain of fields, unplaced", async () => {
    const at = await project({
      "shop/models.go": MODELS,
      [file]: `package shop

type Crate struct {
	Parcel *Parcel
}

func Pack(crate *Crate) {
	parcel := &Parcel{}
	parcel.Weight = 1
	parcel.Weight = 2
	crate.Parcel.Weight = 5
}
`,
    });
    const fn = at.key(file, "func Pack", "function_declaration");

    expect(at.rows("storesProperty", nameKey(fn, "parcel"))).toEqual(
      [
        `Weight ${at.key(file, "2", "int_literal")} name`,
        `Weight ${at.key(file, "1", "int_literal")} unplaced`,
      ].sort(),
    );
    expect(
      at.rows(
        "storesProperty",
        at.key(file, "crate.Parcel", "selector_expression"),
      ),
    ).toEqual([`Weight ${at.key(file, "5", "int_literal")} unplaced`]);
  });
});
