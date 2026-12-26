import { afterEach, describe, expect, it } from "vitest";

import { goFixture } from "../__fixtures__/goProject.js";

import type { GoFixture } from "../__fixtures__/goProject.js";

const GO_MOD = "module example.com/app\n\ngo 1.22\n";

let fixture: GoFixture | null = null;

afterEach(() => {
  fixture?.remove();
  fixture = null;
});

const MODEL = `package model

type Item struct{}

type List[T any] struct{}

type Pair[K comparable, V any] struct{}

type ID = int64

type Items = []*Item
`;

const SHARED = `package shared

type Token struct{}
`;

/** A file of the app package that declares one interface with these methods, beside the types they use. */
function appWith(...methods: string[]): string {
  return `package app

import "C"

import (
	"context"
	"os"

	m "example.com/app/model"
	. "example.com/app/shared"
	"example.com/lib/v2/wire"
)

type Own struct{}

type Mine = m.Items

type Around = Back

type Back = Around

type Api interface {
	${methods.join("\n\t")}
}
`;
}

/** What each method of the interface states, by position. The folder of the project is left out of a type's text. */
async function statedBy(
  method: string,
  relation = "methodType",
): Promise<string[]> {
  fixture = await goFixture({
    "go.mod": GO_MOD,
    "model/model.go": MODEL,
    "shared/shared.go": SHARED,
    "app/api.go": appWith(method),
  });
  const at = fixture;
  return at
    .rows(relation, at.key("app/api.go", method, "method_elem"))
    .map((row) => row.replaceAll(`${at.root}/`, ""));
}

describe("the types a method states", () => {
  it("are one for each parameter and each result, by position", async () => {
    const method = "Find(ctx context.Context, a, b int) (item *Own, err error)";

    expect(await statedBy(method)).toEqual([
      "0 context.Context",
      "1 int",
      "2 int",
      "result 0 *app.Own",
      "result 1 error",
    ]);
  });

  it.each([
    ["Close()", ["0"]],
    ["Close() error", ["1"]],
    ["Close() (n int, err error)", ["2"]],
    ["Close() (a, b, c int)", ["3"]],
  ])("come with the number of results of %s", async (method, count) => {
    expect(await statedBy(method, "resultCount")).toEqual(count);
  });

  it.each([
    ["a type of its own package", "Own", "app.Own"],
    ["a type of another package", "m.Item", "model.Item"],
    ["a type of a dot import", "Token", "shared.Token"],
    ["a type of the standard library", "context.Context", "context.Context"],
    ["another name in the standard library", "os.FileInfo", "io/fs.FileInfo"],
    [
      "a type of a module nobody read",
      "wire.Frame",
      "example.com/lib/v2/wire.Frame",
    ],
    ["an alias for a built-in type", "m.ID", "int64"],
    ["an alias for an alias", "Mine", "[]*model.Item"],
    ["any", "any", "interface{}"],
    ["byte", "byte", "uint8"],
    ["rune", "rune", "int32"],
    ["a type in parentheses", "(Own)", "app.Own"],
    ["an array", "[0x10]Own", "[16]app.Own"],
    ["an array with an octal length", "[020]Own", "[16]app.Own"],
    ["a map", "map[string][]Own", "map[string][]app.Own"],
    ["a channel both ways", "chan Own", "chan app.Own"],
    ["a channel to receive from", "<-chan Own", "<-chan app.Own"],
    ["a channel to send to", "chan<- Own", "chan<- app.Own"],
    ["a generic type", "m.List[Own]", "model.List[app.Own]"],
    [
      "a generic type with two arguments",
      "m.Pair[string, *Own]",
      "model.Pair[string,*app.Own]",
    ],
    [
      "a function",
      "func(a, b Own, rest ...int) (bool, error)",
      "func(app.Own,app.Own,...int)(bool,error)",
    ],
    ["a function with no result", "func()", "func()()"],
    ["an empty struct", "struct{}", "struct{}"],
    ["an empty interface", "interface{}", "interface{}"],
  ])(
    "are the same text wherever they're written, for %s",
    async (_what, written, text) => {
      expect(await statedBy(`Do(x ${written})`)).toEqual([`0 ${text}`]);
    },
  );

  it("have dots in front for a variadic parameter", async () => {
    expect(await statedBy("Do(first Own, rest ...Own)")).toEqual([
      "0 app.Own",
      "1 ...app.Own",
    ]);
  });

  it.each([
    ["a struct written in place", "struct{ id int }"],
    ["an interface written in place", "interface{ Run() }"],
    ["an array whose length is a constant", "[size]Own"],
    ["a C type", "C.int"],
    ["a name that nothing declares", "Missing"],
    ["an alias that leads back to itself", "Around"],
    ["a list of a type with no text", "[]struct{ id int }"],
    ["a map to a type with no text", "map[string]C.int"],
    ["a function that takes a type with no text", "func(C.int)"],
  ])("leave out %s", async (_what, written) => {
    expect(await statedBy(`Do(x ${written}, y int)`)).toEqual(["1 int"]);
  });

  it("say which package an unexported method belongs to", async () => {
    expect(await statedBy("find(id int)")).toEqual([
      "0 int",
      "declared in app",
    ]);
  });

  it("aren't stated for a method that no interface lists", async () => {
    fixture = await goFixture({
      "go.mod": GO_MOD,
      "app/app.go": `package app

type Finder interface{ Find(id int) }

type Own struct{}

func (Own) Find(id int) {}

func (Own) Other(id int) {}
`,
    });
    const key = (text: string) =>
      (fixture as GoFixture).key("app/app.go", text, "method_declaration");

    expect(fixture.rows("methodType", key("func (Own) Find"))).toEqual([
      "0 int",
    ]);
    expect(fixture.rows("methodType", key("func (Own) Other"))).toEqual([]);
  });

  it("leave out a type parameter", async () => {
    fixture = await goFixture({
      "go.mod": GO_MOD,
      "app/app.go": `package app

type Store[T any] interface{ Put(item T, id int) }
`,
    });
    const put = fixture.key("app/app.go", "Put(item T, id int)", "method_elem");

    expect(fixture.rows("methodType", put)).toEqual(["1 int"]);
  });
});
