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
});
