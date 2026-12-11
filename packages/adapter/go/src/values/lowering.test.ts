import { afterEach, describe, expect, it } from "vitest";

import {
  evaluatedProject as project,
  removeProjects,
  render,
  soundAt,
  valueAt,
} from "./__fixtures__/evaluatedProject.js";
import { evaluatedValue } from "./evaluator.js";

afterEach(removeProjects);

const USE = "func use(values ...any) {}";

describe("literals", () => {
  it("reads Go's spellings of a number and leaves the ones it can't write as holes", async () => {
    const at = await project({
      "app/literals.go": `package app

${USE}

func Literals() {
	hex := 0x1F
	octal := 017
	newOctal := 0o17
	binary := 0b101
	grouped := 1_000
	float := 1.5
	hexFloat := 0x1p4
	letter := 'a'
	escaped := '\\n'
	imaginary := 2i
	raw := \`/raw\`
	use(hex, octal, newOctal, binary, grouped, float, hexFloat, letter, escaped, imaginary, raw)
}
`,
    });
    const read = (text: string): string =>
      valueAt(at, "app/literals.go", text, "identifier");

    expect(read("hex,")).toBe("31");
    expect(read("octal,")).toBe("15");
    expect(read("newOctal,")).toBe("15");
    expect(read("binary,")).toBe("5");
    expect(read("grouped,")).toBe("1000");
    expect(read("float,")).toBe("1.5");
    expect(read("hexFloat,")).toBe("{hexFloat}");
    expect(read("letter,")).toBe("97");
    expect(read("escaped,")).toBe("{escaped}");
    expect(read("imaginary,")).toBe("{imaginary}");
    expect(read("raw)")).toBe("/raw");
  });
});

describe("conversions and builtins", () => {
  it("keeps the value a conversion to a named type or an interface converts", async () => {
    const at = await project({
      "app/convert.go": `package app

${USE}

type Code int

type Box[T any] struct{ value T }

func Convert() {
	whole := int(2.7)
	ratio := float64(3)
	word := string("x")
	letter := string(65)
	code := Code(404)
	boxed := interface{}("any")
	generic := Box[int](nil)
	bytes := []byte("x")
	use(whole, ratio, word, letter, code, boxed, generic, bytes)
}
`,
    });
    const read = (text: string): string =>
      valueAt(at, "app/convert.go", text, "identifier");

    expect(read("whole,")).toBe("2");
    expect(read("ratio,")).toBe("3");
    expect(read("word,")).toBe("x");
    expect(read("letter,")).toBe("{letter}");
    expect(read("code,")).toBe("404");
    expect(read("boxed,")).toBe("any");
    expect(read("generic,")).toBe("nil");
    expect(read("bytes)")).toBe("{bytes}");
  });

  it("counts a slice through append and a string by its bytes", async () => {
    const at = await project({
      "app/slices.go": `package app

${USE}

func Slices() {
	start := []string{"a"}
	more := []string{"c", "d"}
	grown := append(start, "b")
	all := append(grown, more...)
	var empty []string
	filled := append(empty, "x")
	sized := make([]string, 3)
	use(len(all), len("héllo"), len(filled), len(sized), len(start))
}
`,
    });
    const read = (text: string): string =>
      valueAt(at, "app/slices.go", text, "call_expression");

    expect(read("len(all)")).toBe("4");
    expect(read(`len("héllo")`)).toBe("6");
    expect(read("len(filled)")).toBe("1");
    expect(read("len(sized)")).toBe("{value}");
    expect(read("len(start)")).toBe("1");
  });

  it("writes a number's digits for strconv", async () => {
    const at = await project({
      "app/digits.go": `package app

import "strconv"

${USE}

func Digits(n int) {
	use(strconv.Itoa(42), strconv.FormatInt(255, 16), strconv.FormatInt(int64(n), 10))
}
`,
    });
    const read = (text: string): string =>
      valueAt(at, "app/digits.go", text, "call_expression");

    expect(read("strconv.Itoa(42)")).toBe("42");
    expect(read("strconv.FormatInt(255, 16)")).toBe("ff");
    expect(read("strconv.FormatInt(int64(n), 10)")).toBe("{value}");
  });

  it("reads new of a value as that value, and new of a type as its zero value", async () => {
    const at = await project({
      "app/new.go": `package app

import "net/url"

${USE}

type point struct{ x int }

func New() {
	p := new(point)
	u := new(url.URL)
	use(p.x, new(int), u.Path)
}
`,
    });
    const file = "app/new.go";

    expect(valueAt(at, file, "p.x", "selector_expression")).toBe("0");
    expect(valueAt(at, file, "new(int)", "call_expression")).toBe("0");
    expect(valueAt(at, file, "u.Path", "selector_expression")).toBe("{Path}");
  });
});

describe("composite literals", () => {
  it("reads a map's keys, a struct's fields and a slice's elements", async () => {
    const at = await project({
      "app/composite.go": `package app

${USE}

type point struct{ x, y int }

type names []string

type table map[string]int

func Composite() {
	byKey := map[string]int{"a": 1}
	p := point{x: 1}
	q := &point{y: 2}
	list := names{"a", "b"}
	named := table{"k": 3}
	keyed := [...]string{0: "a"}
	nested := [][]string{{"a"}, {"b", "c"}}
	use(byKey["a"], p.x, q.y, len(list), named["k"], keyed, len(nested), len(nested[1]))
}
`,
    });
    const file = "app/composite.go";

    expect(valueAt(at, file, `byKey["a"]`, "index_expression")).toBe("1");
    expect(valueAt(at, file, "p.x", "selector_expression")).toBe("1");
    expect(valueAt(at, file, "q.y", "selector_expression")).toBe("2");
    expect(valueAt(at, file, "len(list)", "call_expression")).toBe("2");
    expect(valueAt(at, file, `named["k"]`, "index_expression")).toBe("3");
    expect(valueAt(at, file, "keyed,", "identifier")).toBe("{keyed}");
    expect(valueAt(at, file, "len(nested)", "call_expression")).toBe("2");
    expect(valueAt(at, file, "len(nested[1])", "call_expression")).toBe("2");
  });
});

describe("struct fields the code doesn't write", () => {
  const DECISION = `type decision struct {
	id     string
	direct bool
}`;

  it("reads a field a literal leaves out as its zero value or a later write, never the write alone", async () => {
    const at = await project({
      "app/decide.go": `package app

${USE}

${DECISION}

func Decide(ok bool, items []string) {
	d := &decision{id: "x"}
	if ok {
		d.direct = true
	}
	l := decision{id: "y"}
	for _, item := range items {
		if item == "" {
			l.direct = true
		}
	}
	u := decision{id: "z"}
	use(d.direct, l.direct, u.direct)
}
`,
    });
    const file = "app/decide.go";

    expect(valueAt(at, file, "d.direct,", "selector_expression")).toBe(
      "false|true",
    );
    expect(valueAt(at, file, "l.direct,", "selector_expression")).toBe(
      "false|true",
    );
    expect(valueAt(at, file, "u.direct)", "selector_expression")).toBe("false");
  });

  it("gives every field of new(T) and var x T its zero value", async () => {
    const at = await project({
      "app/zero.go": `package app

${USE}

${DECISION}

func Zero(ok bool) {
	n := new(decision)
	var v decision
	if ok {
		v.id = "set"
	}
	var anon struct{ on bool }
	use(n.direct, n.id, v.id, anon.on)
}
`,
    });
    const file = "app/zero.go";
    const read = (text: string): string =>
      valueAt(at, file, text, "selector_expression");

    expect(read("n.direct")).toBe("false");
    expect(read("n.id")).toBe("");
    expect(read("v.id,")).toBe("(|set)");
    expect(read("anon.on")).toBe("false");
  });

  it("matches a literal's values to the fields by position", async () => {
    const at = await project({
      "app/pair.go": `package app

${USE}

type pair struct {
	a string
	b int
}

type base struct{ name string }

type wrapped struct {
	base
	on bool
}

func Pairs() {
	p := pair{"x", 2}
	w := wrapped{base{"n"}, true}
	use(p.a, p.b, w.on)
}
`,
    });
    const file = "app/pair.go";
    const read = (text: string): string =>
      valueAt(at, file, text, "selector_expression");

    expect(read("p.a")).toBe("x");
    expect(read("p.b")).toBe("2");
    expect(read("w.on")).toBe("{on}");
  });

  it("keeps a struct open where it embeds another type or the facts don't find it", async () => {
    const at = await project({
      "app/open.go": `package app

import "net/url"

${USE}

type base struct{ name string }

type wrapped struct {
	base
	on bool
}

func Open() {
	w := wrapped{}
	u := url.URL{Host: "h"}
	use(w.on, w.name, u.Host, u.Path)
}
`,
    });
    const file = "app/open.go";
    const read = (text: string): string =>
      valueAt(at, file, text, "selector_expression");

    expect(read("w.on")).toBe("false");
    expect(read("w.name")).toBe("{name}");
    expect(read("u.Host")).toBe("h");
    expect(read("u.Path")).toBe("{Path}");
  });

  it("finds the fields of a struct from another package, a generic one, and one a literal in a slice leaves its type off", async () => {
    const at = await project({
      "model/model.go": `package model

type Remote struct {
	URL  string
	Port int
}
`,
      "app/types.go": `package app

import "example.com/app/model"

${USE}

${DECISION}

type box[T any] struct {
	item T
	n    int
}

type named decision

type alias = decision

func Types() {
	r := model.Remote{URL: "u"}
	b := box[string]{}
	list := []decision{{id: "a"}}
	byKey := map[string]*decision{"k": {id: "b"}}
	c := named{id: "c"}
	a := alias{id: "d"}
	use(r.Port, b.n, b.item, list[0].direct, byKey["k"].direct, c.direct, a.direct)
}
`,
    });
    const file = "app/types.go";
    const read = (text: string): string =>
      valueAt(at, file, text, "selector_expression");

    expect(read("r.Port")).toBe("0");
    expect(read("b.n")).toBe("0");
    expect(read("b.item")).toBe("{item}");
    expect(read("list[0].direct")).toBe("false");
    expect(read(`byKey["k"].direct`)).toBe("false");
    expect(read("c.direct")).toBe("false");
    expect(read("a.direct")).toBe("false");
  });

  it("leaves a receiver unknown after a method that may take its address", async () => {
    const at = await project({
      "app/method.go": `package app

${USE}

type req struct {
	name string
	on   bool
}

type outer struct{ inner *req }

func (r *req) enable() { r.on = true }

func (r req) peek() bool { return r.on }

func Methods() {
	m := &req{}
	m.enable()
	v := req{name: "x"}
	_ = v.peek()
	o := outer{inner: &req{}}
	o.inner.enable()
	use(m.on, v.on, o.inner.on)
}
`,
    });
    const file = "app/method.go";
    const read = (text: string): string =>
      valueAt(at, file, text, "selector_expression");

    expect(read("m.on,")).toBe("{on}");
    expect(read("v.on,")).toBe("false");
    expect(read("o.inner.on)")).toBe("{on}");
  });

  it("leaves a pointer unknown after a function literal hands it to a call", async () => {
    const at = await project({
      "app/wrapped.go": `package app

import "net/http"

${USE}

type recorder struct{ code int }

func (b *recorder) Header() http.Header         { return nil }
func (b *recorder) Write(p []byte) (int, error) { return len(p), nil }
func (b *recorder) WriteHeader(code int)        { b.code = code }

func Wrapped(next http.Handler, r *http.Request, release func()) {
	buf := &recorder{}
	plain := recorder{}
	func() {
		defer release()
		next.ServeHTTP(buf, r)
		use(plain)
	}()
	use(buf.code, plain.code)
}
`,
    });
    const file = "app/wrapped.go";
    const read = (text: string): string =>
      valueAt(at, file, text, "selector_expression");

    expect(read("buf.code")).toBe("{code}");
    expect(read("plain.code")).toBe("0");
  });

  it("leaves a field unknown after a call is handed its address, and a pointer after a call is handed it", async () => {
    const at = await project({
      "app/handed.go": `package app

${USE}

type inner struct{ deep bool }

type settings struct {
	on    bool
	other bool
	sub   inner
}

func parseBool(p *bool, name string) error { return nil }

func fill(s *settings) {}

func Handed() {
	s := &settings{}
	_ = parseBool(&s.on, "ON")
	_ = parseBool(&s.sub.deep, "DEEP")
	p := &settings{}
	fill(p)
	use(s.on, s.other, s.sub.deep, p.on)
}
`,
    });
    const read = (text: string): string =>
      valueAt(at, "app/handed.go", text, "selector_expression");

    expect(read("s.on, s.other")).toBe("{on}");
    expect(read("s.other,")).toBe("false");
    expect(read("s.sub.deep, p")).toBe("{deep}");
    expect(read("p.on)")).toBe("{on}");
  });

  it("leaves a value Go reads after a call in the same statement unknown", async () => {
    const at = await project({
      "app/order.go": `package app

${USE}

type list struct{ first int }

func filter(l *list) error {
	l.first = 7
	return nil
}

func count(l *list) int { return 1 }

func first() (int, error) {
	l := &list{}
	return l.first, filter(l)
}

func Order() {
	got, _ := first()
	l := &list{}
	n, err := l.first, filter(l)
	m := &list{}
	sum := m.first + count(m)
	k := list{}
	before, size := k.first, len("x")
	use(got, n, err, sum, before, size)
}
`,
    });
    const file = "app/order.go";
    const read = (text: string): string =>
      valueAt(at, file, text, "identifier");

    expect(valueAt(at, file, "first()", "call_expression", 1)).toBe(
      "[{first}, nil]",
    );
    expect(read("got, n")).toBe("{got}");
    expect(read("n, err, sum")).toBe("{n}");
    expect(read("sum, before")).toBe("{sum}");
    expect(read("before, size)")).toBe("0");
  });

  it("leaves unknown a struct the function built when a return in a branch gives it back", async () => {
    const at = await project({
      "app/early.go": `package app

type basis struct {
	grantID string
	allowed bool
}

func decide(caller string) basis {
	b := basis{}
	if caller == "root" {
		b.grantID = "root"
		return b
	}
	return b
}

func decidePointer(caller string) *basis {
	b := &basis{}
	if caller == "root" {
		b.grantID = "root"
		return b
	}
	return b
}

func named(caller string) (b basis, err error) {
	if caller == "root" {
		b.grantID = "root"
		return
	}
	return
}

func guarded(caller string) basis {
	var b basis
	if caller == "" {
		return b
	}
	b.grantID = "caller"
	return b
}

func kept(caller string) basis {
	b := basis{}
	b.allowed = caller == "root"
	return b
}

func Read(caller string) {
	fromDecide := decide(caller)
	fromPointer := decidePointer(caller)
	fromNamed, _ := named(caller)
	fromGuarded := guarded(caller)
	fromKept := kept(caller)
	use(fromDecide, fromPointer, fromNamed, fromGuarded, fromKept)
}

${USE}
`,
    });
    const grantOf = (text: string): string => {
      const value = evaluatedValue(
        at.node("app/early.go", text, "identifier", 1),
        at.db,
      );
      const field =
        value.kind === "record" ? value.fields.get("grantID") : null;
      return field ? render(field.value) : value.kind;
    };

    expect(grantOf("fromDecide")).toBe("hole");
    expect(grantOf("fromPointer")).toBe("hole");
    expect(grantOf("fromNamed")).toBe("hole");
    expect(grantOf("fromGuarded")).toBe("hole");
    expect(grantOf("fromKept")).toBe("");
  });

  it("keeps a struct open when the facts give the value it was written as somewhere else", async () => {
    const at = await project({
      "app/config.go": `package app

import "encoding/json"

${USE}

type settings struct {
	debug bool
	inner struct{ on bool }
}

var Config = settings{}

var Fallback settings

func Setup(debug bool) {
	Config.debug = debug
	Config.inner.on = debug
	Fallback.debug = debug
}

type hook struct{ commits []string }

func parse(b []byte) (*hook, error) {
	h := new(hook)
	return h, json.Unmarshal(b, h)
}

func fromHook(h *hook) {
	use(len(h.commits) > 0)
}

func Read(b []byte) {
	h, _ := parse(b)
	fromHook(h)
	use(Config.debug, Config.inner.on, Fallback.debug)
}
`,
    });
    const file = "app/config.go";
    const read = (text: string, type = "selector_expression"): string =>
      valueAt(at, file, text, type);

    expect(read("len(h.commits) > 0", "binary_expression")).toBe("{value}");
    expect(read("Config.debug,")).toBe("{debug}");
    expect(read("Config.inner.on,")).toBe("{on}");
    expect(read("Fallback.debug)")).toBe("{debug}");
  });

  it("stops at a struct a broken file declares inside itself", async () => {
    const at = await project({
      "app/loop.go": `package app

${USE}

type loop struct{ next loop }

func Loop() {
	var l loop
	use(l.next)
}
`,
    });

    expect(valueAt(at, "app/loop.go", "l.next", "selector_expression")).toBe(
      "record",
    );
  });
});

describe("operators", () => {
  it("adds, compares and negates what it knows, and leaves a parameter open", async () => {
    const at = await project({
      "app/operators.go": `package app

${USE}

func Operators(flag bool) {
	sum := 1 + 2
	joined := "a" + "b"
	negative := -3
	not := !true
	less := 1 < 2
	order := "a" >= "b"
	same := "a" == "a"
	differ := 1 != 1
	both := true && false
	either := false || true
	open := flag && true
	use(sum, joined, negative, not, less, order, same, differ, both, either, open)
}
`,
    });
    const read = (text: string): string =>
      valueAt(at, "app/operators.go", text, "identifier");

    expect(read("sum,")).toBe("3");
    expect(read("joined,")).toBe("ab");
    expect(read("negative,")).toBe("-3");
    expect(read("not,")).toBe("false");
    expect(read("less,")).toBe("true");
    expect(read("order,")).toBe("false");
    expect(read("same,")).toBe("true");
    expect(read("differ,")).toBe("false");
    expect(read("both,")).toBe("false");
    expect(read("either,")).toBe("true");
    expect(read("open)")).toBe("{open}");
  });
});

describe("assignments", () => {
  it("gives a comma-ok read its value and leaves the flag open", async () => {
    const at = await project({
      "app/assign.go": `package app

${USE}

type pair struct{ a int }

func Assign(m map[string]int, v any, ch chan int) {
	lookup := map[string]int{"a": 1}
	n, ok := lookup["a"]
	s, isString := v.(string)
	got, open := <-ch
	var p pair
	p.a, n = 1, 2
	count := 0
	count += 5
	count++
	count--
	_ = count
	var found int
	found, ok = lookup["a"]
	use(n, ok, s, isString, got, open, count, found)
}
`,
    });
    const read = (text: string): string =>
      valueAt(at, "app/assign.go", text, "identifier");

    expect(read("n, ok, s")).toBe("2");
    expect(read("ok, s")).toBe("{ok}");
    expect(read("isString, got")).toBe("{isString}");
    expect(read("got, open, count")).toBe("{got}");
    expect(read("count, found")).toBe("5");
    expect(read("found)")).toBe("1");
  });

  it("gives each name the result at its position, through a var spec too", async () => {
    const at = await project({
      "app/results.go": `package app

${USE}

func pair() (string, error) { return "/x", nil }

func Results() {
	path, err := pair()
	var a, b = pair()
	var c, d string
	c, d = pair()
	use(path, err, a, b, c, d)
}
`,
    });
    const read = (text: string): string =>
      valueAt(at, "app/results.go", text, "identifier");

    expect(read("path, err, a")).toBe("/x");
    expect(read("err, a, b")).toBe("nil");
    expect(read("a, b, c")).toBe("/x");
    expect(read("b, c, d")).toBe("nil");
    expect(read("c, d)")).toBe("/x");
  });

  it("gives a var with a type and no value its zero value", async () => {
    const at = await project({
      "app/zero.go": `package app

${USE}

type outer struct{ on bool }

type status string

type reader interface{ Read() }

func Zero() {
	type inner struct{ n int }
	var (
		n   int
		s   string
		ok  bool
		err error
		p   *int
		xs  []string
		o   outer
		i   inner
		st  status
		r   reader
		a   [2]int
	)
	const k = 3
	use(n, s, ok, err, p, xs, o.on, i.n, st, r, a, k)
}
`,
    });
    const read = (text: string): string =>
      valueAt(at, "app/zero.go", text, "identifier");

    expect(read("n, s")).toBe("0");
    expect(read("s, ok")).toBe("");
    expect(read("ok, err")).toBe("false");
    expect(read("err, p")).toBe("nil");
    expect(read("p, xs")).toBe("nil");
    expect(read("xs, o")).toBe("nil");
    expect(valueAt(at, "app/zero.go", "o.on", "selector_expression")).toBe(
      "false",
    );
    expect(valueAt(at, "app/zero.go", "i.n", "selector_expression")).toBe("0");
    expect(read("st, r")).toBe("");
    expect(read("r, a")).toBe("nil");
    expect(read("a, k")).toBe("{a}");
    expect(read("k)")).toBe("3");
  });

  it("reads a package name a later declaration in the function shadows", async () => {
    const at = await project({
      "app/shadow.go": `package app

${USE}

const base = "/a"

func Shadow() {
	first := base
	base := "/b"
	use(first, base)
}
`,
    });
    const read = (text: string): string =>
      valueAt(at, "app/shadow.go", text, "identifier");

    expect(read("first,")).toBe("/a");
    expect(read("base)")).toBe("/b");
  });

  it("lets go of a local a call is handed the address of", async () => {
    const at = await project({
      "app/address.go": `package app

import (
	"encoding/json"
	"flag"
	"strings"
)

${USE}

type config struct{ url string }

type store struct{}

func (s *store) scan(dest *bool) {}

func (s *store) exists() bool {
	var result bool
	s.scan(&result)
	return result
}

func Decode(b []byte, s *store) {
	var cfg *config
	_ = json.Unmarshal(b, &cfg)
	enabled := false
	flag.BoolVar(&enabled, "enabled", false, "")
	var text string
	if err := json.Unmarshal(b, &text); err != nil {
		return
	}
	kept := "a"
	_ = strings.ToUpper(kept)
	use(cfg == nil, enabled, text != "", s.exists(), kept)
}
`,
    });
    const file = "app/address.go";

    expect(valueAt(at, file, "cfg == nil", "binary_expression")).toBe(
      "{value}",
    );
    expect(valueAt(at, file, "enabled, text", "identifier")).toBe("{enabled}");
    expect(valueAt(at, file, `text != ""`, "binary_expression")).toBe(
      "{value}",
    );
    expect(valueAt(at, file, "s.exists()", "call_expression")).toBe("{result}");
    expect(valueAt(at, file, "kept)", "identifier")).toBe("a");
    expect(valueAt(at, file, "b, &cfg", "identifier")).toBe("{b}");
  });

  it("lets go of a pointer, and the local it was declared to point at, after a write through it", async () => {
    const at = await project({
      "app/pointer.go": `package app

${USE}

type manifest struct{ web *string }

func Pointer(m *manifest) {
	code := 200
	p := &code
	*p = 500
	copied := new(manifest)
	*copied = *m
	use(code, copied.web != nil)
}
`,
    });
    const file = "app/pointer.go";

    expect(soundAt(at, file, "code,", "identifier")).toBe("{code}");
    expect(valueAt(at, file, "code,", "identifier")).toBe("{code}");
    expect(valueAt(at, file, "copied.web != nil", "binary_expression")).toBe(
      "{value}",
    );
  });
});

describe("loops", () => {
  it("widens a variable a loop writes and keeps one it doesn't", async () => {
    const at = await project({
      "app/loops.go": `package app

${USE}

func Loops(items []string, m map[string]int) {
	code := 200
	kept := 200
	for i := 0; i < len(items); i++ {
		code = 404
	}
	for key, value := range m {
		_ = key
		_ = value
	}
	key := "none"
	for key = range m {
	}
	steps := 0
	for steps < 3 {
		steps++
	}
	for {
		break
	}
outer:
	for _, item := range items {
		if item == "" {
			continue outer
		}
	}
	use(code, key, steps, kept)
}
`,
    });
    const file = "app/loops.go";

    expect(valueAt(at, file, "code, key", "identifier")).toBe("{value}");
    expect(valueAt(at, file, "key, steps", "identifier")).toBe("{value}");
    expect(valueAt(at, file, "steps, kept", "identifier")).toBe("{value}");
    expect(valueAt(at, file, "kept)", "identifier")).toBe("200");
    expect(soundAt(at, file, "kept)", "identifier")).toBe("200");
    expect(soundAt(at, file, "code, key", "identifier")).toBe("{code}");
  });
});

describe("statements that end or leave the path", () => {
  it("ends a path at panic, log.Fatal and os.Exit", async () => {
    const at = await project({
      "app/ending.go": `package app

import (
	"log"
	"os"
)

func Ending(bad, worse, worst bool) int {
	code := 200
	if bad {
		code = 500
		panic("bad")
	}
	if worse {
		code = 501
		log.Fatal("worse")
	}
	if worst {
		code = 502
		os.Exit(1)
	}
	return code
}
`,
    });

    expect(valueAt(at, "app/ending.go", "code\n}", "identifier")).toBe("200");
  });

  it("keeps the path past a panic the function recovers from", async () => {
    const at = await project({
      "app/recovered.go": `package app

func Recovered(bad bool) int {
	defer func() {
		recover()
	}()
	code := 200
	if bad {
		code = 503
		panic("bad")
	}
	return code
}
`,
    });

    expect(valueAt(at, "app/recovered.go", "code\n}", "identifier")).toBe(
      "200|503",
    );
  });

  it("doesn't let the sound reader follow a result a deferred call can change", async () => {
    const at = await project({
      "app/deferred.go": `package app

${USE}

func done() {}

func named() (code int) {
	defer func() { code = 500 }()
	code = 200
	return
}

func plain() int {
	defer done()
	code := 200
	return code
}

func Deferred() {
	use(named(), plain())
}
`,
    });
    const file = "app/deferred.go";

    expect(soundAt(at, file, "named()", "call_expression", 1)).toBe("{value}");
    expect(valueAt(at, file, "plain()", "call_expression", 1)).toBe("200");
  });

  it("lets a variable go that a goroutine, a send or a jump may change", async () => {
    const at = await project({
      "app/later.go": `package app

${USE}

func Later(ch chan *int, kind string, skip bool) {
	started := 1
	go func() { started = 2 }()
	sent := 1
	ch <- &sent
	jumped := 1
	if skip {
		goto end
	}
	jumped = 2
end:
	selected := 1
	select {
	case <-ch:
		selected = 2
	default:
	}
	switched := 1
	switch kind {
	case "a":
		if skip {
			break
		}
		switched = 2
	}
	use(started, sent, jumped, selected, switched)
}
`,
    });
    const read = (text: string): string =>
      soundAt(at, "app/later.go", text, "identifier");

    expect(read("started,")).toBe("{started}");
    expect(read("sent,")).toBe("{sent}");
    expect(read("jumped,")).toBe("{jumped}");
    expect(read("selected,")).toBe("{selected}");
    expect(read("switched)")).toBe("{switched}");
  });
});

describe("type switches", () => {
  it("joins every clause, and the value from before when no clause matches", async () => {
    const at = await project({
      "app/kinds.go": `package app

func Kinds(v any) string {
	name := "other"
	switch t := v.(type) {
	case string:
		name = t + "!"
	case int, int64:
		name = "number"
	}
	return name
}

func Defaulted(v any) string {
	name := ""
	switch v.(type) {
	case string:
		name = "string"
	default:
		name = "default"
	}
	return name
}
`,
    });
    const file = "app/kinds.go";

    expect(valueAt(at, file, "name\n}", "identifier")).toBe("{value}");
    expect(valueAt(at, file, "name\n}", "identifier", 1)).toBe(
      "(default|string)",
    );
  });
});

describe("what the sound reader lets go at a call", () => {
  it("keeps a slice a library row reads, and lets go of one a call without a row is given and of a method's receiver", async () => {
    const at = await project({
      "app/calls.go": `package app

import "strings"

${USE}

type list []string

func (l *list) push(v string) { *l = append(*l, v) }

func Calls() {
	parts := []string{"a", "b"}
	_ = strings.Join(parts, ",")
	dst := make([]string, 1)
	copied := []string{"x"}
	copy(dst, copied)
	use(len(parts), len(copied))
}

func Receiver() {
	pushed := list{"a"}
	pushed.push("b")
	kept := list{"a"}
	use(len(pushed), len(kept))
}
`,
    });
    const file = "app/calls.go";

    expect(soundAt(at, file, "len(parts)", "call_expression")).toBe("2");
    expect(soundAt(at, file, "len(copied)", "call_expression")).toBe("{value}");
    expect(soundAt(at, file, "len(pushed)", "call_expression")).toBe("{value}");
    expect(soundAt(at, file, "len(kept)", "call_expression")).toBe("1");
  });

  it("tells the engine a builtin that only reads its arguments leaves them as they were", async () => {
    const at = await project({
      "app/alone.go": `package app

${USE}

type opts struct{ on bool }

func Alone(external func(opts)) {
	byKey := map[string]int{"k": 1}
	println(byKey)
	given := opts{on: true}
	external(given)
	use(byKey["k"], given.on)
}
`,
    });
    const file = "app/alone.go";

    expect(valueAt(at, file, `byKey["k"]`, "index_expression")).toBe("1");
    expect(valueAt(at, file, "given.on)", "selector_expression")).toBe("{on}");
  });
});

describe("imports", () => {
  it("matches a row through an aliased import, and through a dot import the facts resolve", async () => {
    const at = await project({
      "app/imports.go": `package app

import (
	p "path"
	. "strings"
)

${USE}

func Imports() {
	use(p.Join("/a", "b"), Join([]string{"x", "y"}, "/"))
}
`,
    });
    const file = "app/imports.go";
    const aliased = at.node(file, `p.Join("/a", "b")`, "call_expression");
    const dotted = at.node(
      file,
      `Join([]string{"x", "y"}, "/")`,
      "call_expression",
    );

    expect(render(evaluatedValue(aliased, at.db))).toBe("/a/b");
    expect(render(evaluatedValue(dotted, at.db))).toBe("x/y");
    expect(render(evaluatedValue(aliased))).toBe("/a/b");
    expect(render(evaluatedValue(dotted))).toBe("{value}");
  });
});

describe("parameters", () => {
  it("passes an argument by position past a parameter with no name", async () => {
    const at = await project({
      "app/params.go": `package app

${USE}

func pick(string, int) int { return 3 }

func second(_ string, n int) int { return n }

func Params() {
	use(pick("a", 1), second("a", 7))
}
`,
    });
    const file = "app/params.go";

    expect(valueAt(at, file, `pick("a"`, "call_expression")).toBe("3");
    expect(valueAt(at, file, `second("a"`, "call_expression")).toBe("7");
  });

  it("names a hole after what a pointer or a field read points at", async () => {
    const at = await project({
      "app/holes.go": `package app

${USE}

type config struct{ Base string }

func Holes(p *string, cfg config) {
	use(*p, cfg.Base)
}
`,
    });
    const file = "app/holes.go";

    expect(valueAt(at, file, "*p", "unary_expression")).toBe("{p}");
    expect(valueAt(at, file, "cfg.Base", "selector_expression")).toBe("{Base}");
  });
});

describe("names and calls through the facts", () => {
  it("follows a conversion to another package's type, a local function and a later iota", async () => {
    const at = await project({
      "model/code.go": `package model

type Code int
`,
      "app/calls.go": `package app

import (
	"path/filepath"

	"example.com/app/model"
)

${USE}

type inner struct{ name string }

func (i inner) Get(prefix string) string { return prefix + i.name }

type service struct{ inner inner }

const (
	first  = iota + 1
	second = iota + 1
)

func Calls(s service, handlers []func(string) string, ch chan string, read func() (string, error)) {
	f := func() string { return "/f" }
	lookup := map[string]int{"a": 1}
	var v, ok = lookup["a"]
	got := <-ch
	a, b := read()
	use(model.Code(404), f(), second, filepath.Join("a", "b"))
	use(s.inner.Get("/"), handlers[0]("x"), v, ok, got, a, b, missing)
}
`,
    });
    const file = "app/calls.go";
    const call = (text: string): string =>
      valueAt(at, file, text, "call_expression");
    const name = (text: string): string =>
      valueAt(at, file, text, "identifier");

    expect(call("model.Code(404)")).toBe("404");
    expect(call("f()")).toBe("/f");
    expect(name("second,")).toBe("2");
    expect(call(`filepath.Join("a", "b")`)).toBe("a/b");
    expect(call(`s.inner.Get("/")`)).toBe("/{name}");
    expect(call(`handlers[0]("x")`)).toBe("{value}");
    expect(name("v, ok, got")).toBe("1");
    expect(name("ok, got")).toBe("{ok}");
    expect(name("got, a")).toBe("{got}");
    expect(name("a, b, missing")).toBe("{a}");
    expect(name("missing)")).toBe("{missing}");
  });

  it("reads two named results, a bare block, and a package var another function writes", async () => {
    const at = await project({
      "app/more.go": `package app

${USE}

var base = "/a"

func init() {
	base = "/b"
}

func two() (path string, err error) {
	path = "/two"
	return
}

func More() {
	got, _ := two()
	code := 200
	{
		code = 404
	}
	use(got, code, base)
}
`,
    });
    const file = "app/more.go";
    const name = (text: string): string =>
      valueAt(at, file, text, "identifier");

    expect(name("got, code")).toBe("/two");
    expect(name("code, base")).toBe("404");
    expect(name("base)")).toBe("{base}");
  });

  it("reads a local struct's field without the facts", async () => {
    const at = await project({
      "app/local.go": `package app

${USE}

type point struct{ x int }

func Local() {
	p := point{x: 3}
	use(p.x)
}
`,
    });
    const node = at.node("app/local.go", "p.x", "selector_expression");

    expect(render(evaluatedValue(node))).toBe("3");
  });

  it("reads a name inside a var spec in a function", async () => {
    const at = await project({
      "app/spec.go": `package app

${USE}

func Spec() {
	prefix := "/a"
	var joined = prefix + "/x"
	use(joined)
}
`,
    });
    const file = "app/spec.go";

    expect(valueAt(at, file, `prefix + "/x"`, "binary_expression")).toBe(
      "/a/x",
    );
    expect(valueAt(at, file, "joined)", "identifier")).toBe("/a/x");
  });

  it("compares strings and numbers by their order", async () => {
    const at = await project({
      "app/order.go": `package app

${USE}

func Order() {
	use(1 <= 2, 2 > 1, "b" < "a", "a" + "b")
}
`,
    });
    const file = "app/order.go";
    const read = (text: string): string =>
      valueAt(at, file, text, "binary_expression");

    expect(read("1 <= 2")).toBe("true");
    expect(read("2 > 1")).toBe("true");
    expect(read(`"b" < "a"`)).toBe("false");
    expect(soundAt(at, file, `"a" + "b"`, "binary_expression")).toBe("ab");
  });

  it("loses the length of a slice grown in a loop or by a spread it can't read", async () => {
    const at = await project({
      "app/grow.go": `package app

${USE}

func Grow(more []string) {
	var xs []string
	for i := 0; i < 3; i++ {
		xs = append(xs, "x")
	}
	grown := append(xs, "y")
	spread := append([]string{"a"}, more...)
	use(len(grown), len(spread))
}
`,
    });
    const file = "app/grow.go";

    expect(valueAt(at, file, "len(grown)", "call_expression")).toBe("{value}");
    expect(valueAt(at, file, "len(spread)", "call_expression")).toBe("{value}");
  });
});

describe("where a node is read", () => {
  it("reads a node in a loop's test, a loop's body, a declaration, a panic and a write it can't follow", async () => {
    const at = await project({
      "app/sites.go": `package app

${USE}

func Sites(items []string, p *int) {
	for i := 0; i < len(items); i++ {
		use(items[i])
	}
	var spec = "/spec"
	if len(items) > 9 {
		panic(spec + "/panic")
	}
	*p = len(spec + "/write")
	use(spec)
}
`,
    });
    const file = "app/sites.go";

    expect(valueAt(at, file, "i < len(items)", "binary_expression")).toBe(
      "{value}",
    );
    expect(valueAt(at, file, "items[i]", "index_expression")).toBe("{value}");
    expect(valueAt(at, file, `"/spec"`, "interpreted_string_literal")).toBe(
      "/spec",
    );
    expect(valueAt(at, file, `spec + "/panic"`, "binary_expression")).toBe(
      "/spec/panic",
    );
    expect(valueAt(at, file, `spec + "/write"`, "binary_expression")).toBe(
      "/spec/write",
    );
  });

  it("runs past an empty statement and a label at the end of a function", async () => {
    const at = await project({
      "app/ends.go": `package app

${USE}

func ends(skip bool) {
	kept := 1;;
	if skip {
		goto end
	}
	kept = 2
end:
}

func Ends() {
	use(ends(true))
}
`,
    });

    expect(valueAt(at, "app/ends.go", "ends(true)", "call_expression")).toBe(
      "undefined",
    );
  });
});

describe("what the sound reader follows", () => {
  it("leaves a switch with fallthrough opaque, and follows a swap, a loop test, a switch's value and a labeled break", async () => {
    const at = await project({
      "app/sound.go": `package app

${USE}

func record(items []string) {}

func Fall(kind string) {
	fell := 1
	switch kind {
	case "a":
		fell = 2
		fallthrough
	case "b":
		fell = 3
	}
	use(fell)
}

func Labeled(kinds []string) {
	broke := 1
outer:
	for _, kind := range kinds {
		switch kind {
		case "a":
			break outer
		}
	}
	use(broke)
}

func Swap() {
	a, b := 1, 2
	a, b = b, a
	use(a, b)
}

func Shapes(v any, kind string, n int) {
	tested := 1
	for n < 3 {
		n++
	}
	switch kind {
	case "a":
		tested = 2
	}
	switch v.(type) {
	case string:
		tested = 3
	}
	var xs = []string{"a"}
	record(xs)
	use(tested, len(xs))
}
`,
    });
    const file = "app/sound.go";
    const read = (text: string, type = "identifier"): string =>
      soundAt(at, file, text, type);

    expect(valueAt(at, file, "fell)", "identifier")).toBe("1|3");
    expect(read("fell)")).toBe("{fell}");
    expect(read("broke)")).toBe("1");
    expect(read("a, b)")).toBe("2");
    expect(read("b)")).toBe("1");
    expect(read("tested,")).toBe("1|2|3");
    expect(read("len(xs)", "call_expression")).toBe("1");
  });

  it("keeps the path past a panic that a deferred named function recovers from", async () => {
    const at = await project({
      "app/rescued.go": `package app

func rescue() { recover() }

func Rescued(bad bool) int {
	defer rescue()
	code := 200
	if bad {
		code = 503
		panic("bad")
	}
	return code
}
`,
    });

    expect(soundAt(at, "app/rescued.go", "code\n}", "identifier")).toBe(
      "200|503",
    );
  });

  it("lets go of a variable whose field a closure writes", async () => {
    const at = await project({
      "app/nested.go": `package app

${USE}

type pair struct{ a struct{ b int } }

func Nested(run func(func())) {
	var p pair
	run(func() { p.a.b = 1 })
	use(p)
}
`,
    });

    expect(soundAt(at, "app/nested.go", "p)", "identifier")).toBe("{p}");
  });
});
