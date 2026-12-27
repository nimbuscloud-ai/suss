import { afterAll, describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import { packProject, removePackProjects } from "./__fixtures__/packProject.js";
import { goFactSource } from "./factSource.js";
import { rangeMember, valueKeyOf } from "./facts/names.js";

import type { FillingMethod } from "./factSource.js";

afterAll(removePackProjects);

const SHAPES = `package shapes

import "time"

type Base struct {
	ID string \`json:"id"\`
}

type Order struct {
	Base
	Total  int       \`json:"total"\`
	Note   *string   \`json:"note,omitempty"\`
	Secret string    \`json:"-"\`
	Placed time.Time \`json:"placed"\`
	Tags   []string
	Count  int64 \`json:"count,string"\`
}

func Make() {
	var order Order
	use(order)
}
`;

describe("the Go fact source", () => {
  it("refuses a database no project was bound to", () => {
    expect(() => goFactSource(new Database())).toThrow(/bindGoProject/);
  });

  it("goes from a function to the calls that run it, under another name, on a value and through a parameter", async () => {
    const at = await packProject({
      "shelf/shelf.go": `package shelf

type Shelf struct{}

func (s *Shelf) Count(n int) int { return n }

func (s *Shelf) Recount(n int) int { return s.Count(n) }

func Stock(n int) int { return n }
`,
      "main.go": `package main

import "example.com/app/shelf"

func passed(n int) int { return n }

func run(each func(int) int) int { return each(9) }

func main() {
	fill := shelf.Stock
	fill(1)
	shelf.Stock(2)
	kept := &shelf.Shelf{}
	kept.Count(3)
	kept.Recount(4)
	run(passed)
}
`,
    });
    const functions = at.db.facts("func").map(([key]) => String(key));
    const callers = at.source.callers?.callersOf(functions);
    const listed = functions.map((key) => [
      /^func (?:\(.*?\) )?(\w+)/.exec(at.source.textOf(key))?.[1],
      (callers?.get(key) ?? [])
        .map(({ call }) => at.source.textOf(call))
        .sort(),
    ]);

    expect(Object.fromEntries(listed)).toEqual({
      Count: ["kept.Count(3)", "s.Count(n)"],
      Recount: ["kept.Recount(4)"],
      Stock: ["fill(1)", "shelf.Stock(2)"],
      passed: ["each(9)"],
      run: ["run(passed)"],
      main: [],
    });
  });

  it("drops the member names a range, an index or a second result state, and keeps a field", async () => {
    const at = await packProject({ "app/app.go": "package app\n" });

    expect(at.source.memberName?.(rangeMember(0))).toBeNull();
    expect(at.source.memberName?.(rangeMember(1))).toBeNull();
    expect(at.source.memberName?.("1")).toBeNull();
    expect(at.source.memberName?.("Total")).toBe("Total");
  });

  it("says a project New function constructs the type it returns, pointer and error included, and a library's constructs nothing it can see", async () => {
    const at = await packProject({
      "store/store.go": `package store

type Ledger struct{}

func NewLedger() (*Ledger, error) { return &Ledger{}, nil }

func Newest() *Ledger { return nil }

func NewCount() int { return 1 }
`,
      "main.go": `package main

import (
	"example.com/app/store"
	"example.com/remote"
)

func main() {
	store.NewLedger()
	store.Newest()
	store.NewCount()
	remote.NewClient()
}
`,
    });
    const constructed = (text: string) =>
      at.source.constructedClass?.(
        at.key("main.go", text, "selector_expression"),
      ) ?? null;

    expect(constructed("store.NewLedger")).toBe("Ledger");
    expect(constructed("store.Newest")).toBeNull();
    expect(constructed("store.NewCount")).toBeNull();
    expect(constructed("remote.NewClient")).toBeNull();
  });

  it("reads a struct's JSON shape from its tags: the key, an optional field, a dropped one, an embedded struct's fields and a number written as text", async () => {
    const at = await packProject({ "shapes/shapes.go": SHAPES });
    const shape = at.call("shapes/shapes.go", "use(").valueAt(0)?.shape?.();

    expect(shape).toMatchObject({
      type: "record",
      properties: {
        id: { type: "text" },
        total: { type: "integer" },
        note: {
          type: "union",
          variants: expect.arrayContaining([{ type: "undefined" }]),
        },
        placed: { type: "text" },
        Tags: { type: "array", items: { type: "text" } },
        count: { type: "text" },
      },
    });
    expect(shape?.type === "record" && "Secret" in shape.properties).toBe(
      false,
    );
  });

  it("spells a package member by its import path, and calls a builtin by its own name only where no name hides it", async () => {
    const at = await packProject({
      "main.go": `package main

import (
	"net/http"
	"os"
)

func main() {
	use(os.Stdout)
	use(http.DefaultClient)
	panic("stop")
}

func shadow(panic func(string)) {
	panic("mine")
}
`,
    });
    const selector = (text: string) =>
      at.key("main.go", text, "selector_expression");

    expect(at.source.spellsGlobal?.(selector("os.Stdout"), "os.Stdout")).toBe(
      true,
    );
    expect(
      at.source.spellsGlobal?.(
        selector("http.DefaultClient"),
        "net/http.DefaultClient",
      ),
    ).toBe(true);
    expect(
      at.source.callsGlobal?.(
        at.key("main.go", 'panic("stop")', "call_expression"),
        "panic",
      ),
    ).toBe(true);
    expect(
      at.source.callsGlobal?.(
        at.key("main.go", 'panic("mine")', "call_expression"),
        "panic",
      ),
    ).toBe(false);
  });

  it("reads a receiver typed as a library type, through a pointer, and a value the run cannot type as no match", async () => {
    const at = await packProject({
      "main.go": `package main

import "example.com/relay"

func send(to *relay.Dispatcher, other any) {
	to.Dispatch("orders")
	other.Dispatch("orders")
}
`,
    });
    const call = (text: string) => at.key("main.go", text, "call_expression");
    const origin = {
      origin: "typed",
      importedFrom: ["example.com/relay"],
      named: ["Dispatcher"],
    } as const;

    expect(at.source.typedAs?.(call('to.Dispatch("orders")'), origin)).toBe(
      true,
    );
    expect(at.source.typedAs?.(call('other.Dispatch("orders")'), origin)).toBe(
      false,
    );
  });

  it("reads what encoding/json decodes, called in place and through a decoder built on a stream", async () => {
    const at = await packProject({
      "main.go": `package main

import (
	"encoding/json"
	"net/http"
)

func handle(r *http.Request, body []byte) {
	var into map[string]any
	json.Unmarshal(body, &into)
	decoder := json.NewDecoder(r.Body)
	decoder.Decode(&into)
	json.NewEncoder(nil).Encode(into)
}
`,
    });
    const coded = (text: string, way: "decodedOf" | "encodedOf") => {
      const found =
        at.source[way]?.(at.key("main.go", text, "call_expression")) ?? null;
      return found === null ? null : at.source.textOf(found.value);
    };

    expect(coded("json.Unmarshal(", "decodedOf")).toBe("body");
    expect(coded("decoder.Decode(", "decodedOf")).toBe("r.Body");
    expect(coded("json.NewEncoder(nil).Encode(", "encodedOf")).toBe("into");
  });

  it("reads literals, a func literal and a map literal by their forms, and a variadic argument's position", async () => {
    const at = await packProject({
      "main.go": `package main

func main() {
	run("text", 7, true, nil, func() {}, map[string]int{"a": 1}, []int{1, 2}, rest...)
}
`,
    });
    const call = at.call("main.go", "run(");
    const values = [0, 1, 2, 3, 4, 5, 6].map((at) => call.valueAt(at));

    expect(values.slice(0, 3).map((value) => value?.literal?.())).toEqual([
      "text",
      7,
      true,
    ]);
    expect(values.map((value) => value?.form?.())).toEqual([
      "other",
      "other",
      "other",
      "other",
      "function",
      "object",
      "other",
    ]);
    expect(
      at.source.splatsOf?.(at.key("main.go", "run(", "call_expression")),
    ).toEqual({ positionalFrom: 7, keywords: false });
  });

  it("reads an effect's arguments as a string, a number, a boolean, nil, a call with its arguments, or the expression as written", async () => {
    const at = await packProject({
      "main.go": `package main

import "strconv"

func record(count int) {
	emit("orders", 3, false, nil, strconv.Itoa(count), count)
}
`,
    });
    const call = at.key("main.go", "emit(", "call_expression");
    const args = [0, 1, 2, 3, 4, 5].map((position) =>
      at.source.argOf?.(
        at.call("main.go", "emit(").valueAt(position)?.site?.() ?? call,
      ),
    );

    expect(args).toEqual([
      { kind: "string", value: "orders" },
      { kind: "number", value: 3 },
      { kind: "boolean", value: false },
      { kind: "null" },
      {
        kind: "call",
        callee: "strconv.Itoa",
        args: [{ kind: "identifier", name: "count" }],
      },
      { kind: "identifier", name: "count" },
    ]);
  });

  it("says which constant an argument's text came from when that has the name of a secret", async () => {
    const at = await packProject({
      "main.go": `package main

const apiToken = "made-up-value"
const queue = "orders"

func login() {
	use(apiToken, queue, "made-up-value")
}
`,
    });
    const value = (position: number) =>
      at.call("main.go", "use(").valueAt(position)?.site?.() ?? "";

    expect(
      [0, 1, 2].map((position) => at.source.argOf?.(value(position))),
    ).toEqual([
      { kind: "string", value: "made-up-value", secrets: ["made-up-value"] },
      { kind: "string", value: "orders" },
      { kind: "string", value: "made-up-value" },
    ]);
  });

  it("says nil writes nothing, lists a list literal's items, and gives the text around each part of a string it can't settle", async () => {
    const at = await packProject({
      "main.go": `package main

func query(id string) {
	use(nil, []string{"a", "b"}, "/users/"+id+"/posts", 4)
}
`,
    });
    const value = (position: number) =>
      at.call("main.go", "use(").valueAt(position)?.site?.() ?? "";

    expect(at.source.writesNothing?.(value(0))).toBe(true);
    expect(at.source.writesNothing?.(value(1))).toBe(false);
    expect(at.source.writtenItemsOf?.(value(1))).toEqual(['"a"', '"b"']);
    expect(at.source.partsOf?.(value(2))).toEqual(["/users/", "/posts"]);
    expect(at.source.partsOf?.(value(3))).toBeNull();
  });

  it("reads a parameter's declared type and the package a receiver's type comes from", async () => {
    const at = await packProject({
      "main.go": `package main

import "example.com/relay"

func send(to *relay.Dispatcher, count int) {
	to.Dispatch("orders")
	use(to, count)
}
`,
    });
    const origin = {
      origin: "typed",
      importedFrom: ["example.com/relay"],
    } as const;
    const dispatch = at.key("main.go", "to.Dispatch(", "call_expression");
    const argument = (position: number) =>
      at.call("main.go", "use(").valueAt(position)?.site?.() ?? "";

    expect(at.source.valueTypedAs?.(argument(0), origin)).toBe(true);
    expect(at.source.valueTypedAs?.(argument(1), origin)).toBe(false);
    expect(at.source.declares?.(dispatch, "example.com/relay")).toBe(true);
    expect(at.source.declares?.(dispatch, "example.com/other")).toBe(false);
  });

  it("reads the type a New function returns through a package, a type parameter list and a lone result, and no type from three results", async () => {
    const at = await packProject({
      "box/box.go": `package box

import "example.com/remote"

type Box[T any] struct{ Item T }

func NewBox() *Box[int] { return nil }

func NewRemote() remote.Client { return remote.Client{} }

func NewTriple() (*Box[int], int, error) { return nil, 0, nil }
`,
      "main.go": `package main

import "example.com/app/box"

func main() {
	box.NewBox()
	box.NewRemote()
	box.NewTriple()
}
`,
    });
    const constructed = (text: string) =>
      at.source.constructedClass?.(
        at.key("main.go", text, "selector_expression"),
      ) ?? null;

    expect(constructed("box.NewBox")).toBe("Box");
    expect(constructed("box.NewRemote")).toBe("Client");
    expect(constructed("box.NewTriple")).toBeNull();
  });

  it("reads no codec from a decoder's other methods, or from a call that builds no coder", async () => {
    const at = await packProject({
      "main.go": `package main

import (
	"encoding/json"
	"net/http"
)

func handle(r *http.Request) {
	decoder := json.NewDecoder(r.Body)
	decoder.Buffered()
	r.Body.Close()
}
`,
    });
    const call = (text: string) => at.key("main.go", text, "call_expression");

    expect(at.source.decodedOf?.(call("decoder.Buffered("))).toBeNull();
    expect(at.source.decodedOf?.(call("r.Body.Close("))).toBeNull();
  });

  it("says which argument a decode fills: encoding/json's, called in place or through a decoder, and a library method a pack lists", async () => {
    const at = await packProject({
      "main.go": `package main

import (
	"encoding/json"
	"io"
	"net/http"

	"example.com/router"
)

type Order struct {
	Sku string \`json:"sku"\`
}

func handle(w http.ResponseWriter, r *http.Request, c *router.Context, other *router.Engine) {
	var req Order
	body, _ := io.ReadAll(r.Body)
	json.Unmarshal(body, &req)
	json.NewDecoder(r.Body).Decode(&req)
	decoder := json.NewDecoder(r.Body)
	into := &Order{}
	decoder.Decode(into)
	c.BindBody(&req)
	other.BindBody(&req)
	json.NewEncoder(w).Encode(req)
	json.Marshal(req)
	decoder.Buffered()
}
`,
    });
    const binders: readonly FillingMethod[] = [
      {
        codec: "json",
        on: {
          origin: "typed",
          importedFrom: ["example.com/router"],
          named: ["Context"],
        },
        method: "BindBody",
        into: 0,
      },
    ];
    const filled = (text: string, methods = binders) => {
      const found = at.source.decodedInto(
        at.key("main.go", text, "call_expression"),
        methods,
      );
      return found === null
        ? null
        : {
            codec: found.codec,
            value: at.source.textOf(found.value),
            into: at.source.textOf(found.into),
          };
    };

    expect(filled("json.Unmarshal(")).toEqual({
      codec: "json",
      value: "body",
      into: "req",
    });
    expect(filled("json.NewDecoder(r.Body).Decode(")).toEqual({
      codec: "json",
      value: "r.Body",
      into: "req",
    });
    expect(filled("decoder.Decode(")).toEqual({
      codec: "json",
      value: "r.Body",
      into: "into",
    });
    expect(filled("c.BindBody(")).toEqual({
      codec: "json",
      value: "c",
      into: "req",
    });
    expect(filled("c.BindBody(", [])).toBeNull();
    expect(filled("other.BindBody(")).toBeNull();
    expect(filled("json.NewEncoder(w).Encode(")).toBeNull();
    expect(filled("json.Marshal(")).toBeNull();
    expect(filled("decoder.Buffered(")).toBeNull();
  });

  it("gives the type a name is declared as, and what a named type in any file is declared as", async () => {
    const at = await packProject({
      "shapes/shapes.go": `package shapes

type Order struct {
	Sku string \`json:"sku"\`
}
`,
      "main.go": `package main

import (
	"net/http"

	"example.com/app/shapes"
)

type Local struct {
	ID int \`json:"id"\`
}

func handle() {
	var local Local
	var req shapes.Order
	var ptr *shapes.Order
	var client http.Client
	_, _, _, _ = local, req, ptr, client
}
`,
    });
    // The name a read of each refers to, in `_, _, _, _ = local, req, ptr, client`.
    const declared = (name: string) => {
      const read = at.node("main.go", name, "identifier", 1);
      const key = valueKeyOf(at.names("main.go"), read);
      return at.source.declaredTypeOf(key);
    };

    expect(declared("local")?.type).toBe("struct_type");
    expect(declared("req")?.text).toBe("shapes.Order");
    expect(declared("ptr")?.text).toBe("shapes.Order");
    expect(declared("client")?.text).toBe("http.Client");
    const named = declared("req");
    expect(named === null ? null : at.source.resolveType(named)?.type).toBe(
      "struct_type",
    );
    const library = declared("client");
    expect(library === null ? null : at.source.resolveType(library)).toBeNull();
  });

  it("follows a name read off a library call's first result to the call, where the rules give nothing", async () => {
    const at = await packProject({
      "main.go": `package main

import "example.com/relayhttp"

type User struct {
	Name string
}

func find() (*User, error) {
	u := &User{Name: "a"}
	return u, nil
}

func handle(client *relayhttp.Client) {
	built := relayhttp.NewRequest("POST", "/one", nil)
	req, err := relayhttp.NewRequest("POST", "/two", nil)
	user, _ := find()
	_, failed := relayhttp.NewRequest("GET", "/three", nil)
	client.Do(built)
	client.Do(req)
	_, _, _ = err, user, failed
}
`,
    });
    const sent = (text: string) =>
      at
        .call("main.go", text)
        .valueAt(0)
        ?.asCall?.({ follow: "writtenAs" })
        ?.valueAt(1)
        ?.text();
    const written = (name: string) => {
      const key = valueKeyOf(
        at.names("main.go"),
        at.node("main.go", name, "identifier", 1),
      );
      return {
        one: at.source.writtenAs(key),
        each: at.source.writtenAsEach?.(key) ?? [],
      };
    };

    expect(sent("client.Do(built)")).toBe("/one");
    expect(sent("client.Do(req)")).toBe("/two");
    const two = at.key(
      "main.go",
      'relayhttp.NewRequest("POST", "/two", nil)',
      "call_expression",
    );
    expect(written("req")).toEqual({ one: two, each: [two] });
    const user = written("user").one;
    expect(user === null ? null : at.source.textOf(user)).toBe(
      'User{Name: "a"}',
    );
    expect(written("failed")).toEqual({ one: null, each: [] });
  });

  it("answers the questions a pack asks of the run as a whole", async () => {
    const at = await packProject({
      "store/store.go": "package store\n\nfunc Save(id string) {}\n",
      "main.go": `package main

import "example.com/app/store"

func main() {
	store.Save("a-1")
}
`,
    });
    const save = at.key("main.go", 'store.Save("a-1")', "call_expression");
    const argument =
      at.call("main.go", "store.Save(").valueAt(0)?.site?.() ?? "";

    expect(at.source.importsProjectFile?.("example.com/app/store")).toBe(true);
    expect(at.source.importsProjectFile?.("example.com/remote")).toBe(false);
    expect(at.source.takingArms?.(new Map()).memberName?.("Save")).toBe("Save");
    expect(
      Array.isArray(
        at.source.anchorCalls(save, {
          origin: "imported",
          importedFrom: ["example.com/app/store"],
        }),
      ),
    ).toBe(true);
    expect(at.source.writtenUnder?.(argument, save)).toBeNull();
    expect(
      at.source.urlOf?.(argument, undefined, {
        call: save,
        at: { keyword: "id" },
      }),
    ).toEqual({ path: "a-1", host: undefined });
  });

  it("evaluates a path with a loop's variable bound by name", async () => {
    const at = await packProject({
      "main.go": `package main

func main() {
	for _, name := range []string{"a", "b"} {
		get("/items/" + name)
	}
}
`,
    });
    const path = at.call("main.go", "get(").valueAt(0);

    expect(path?.evaluatedWith?.(new Map([["name", "a"]]))).toBe("/items/a");
  });
});
