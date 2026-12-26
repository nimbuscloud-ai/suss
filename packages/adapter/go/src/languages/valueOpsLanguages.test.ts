/**
 * The Go copy of the CLI's cross-language test of the value ops over the
 * facts, asked the same questions about the same call. Go writes the
 * object as a map literal, a component as a package's member, and the
 * text as a sum, and its project is one module, so an import gives the
 * package's path.
 */

import { afterAll, describe, expect, it } from "vitest";

import { factValueOps } from "@suss/recognize/ops";

import {
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";

import type { ValueOps } from "@suss/extractor";
import type { PackProject } from "../__fixtures__/packProject.js";

const USE = `package main

import "example.com/app/things"

const kind = "primary"

func named() any { return nil }

func keep[T any](value T) T { return value }

func makeRender() func() any { return func() any { return nil } }

var options = map[string]any{"label": kind + " x", "count": 2, "render": func() any { return nil }, "comp": things.Thing, "named": named, "made": makeRender()}

func main() {
	register(map[string]any{"label": kind + " x", "count": 2, "render": func() any { return nil }, "comp": things.Thing, "named": named, "made": makeRender()})
	register(keep(options))
}
`;

const THINGS = `package things

func Thing() {}
`;

afterAll(removePackProjects);

/** The first argument of each call to `callee` in the file, in source order. */
function argumentsOf(
  at: PackProject,
  relative: string,
  callee: string,
): (ValueOps | null)[] {
  return at.calls(relative, callee).map((call) => call.valueAt(0) ?? null);
}

/** What each of the five members says about the object a call is handed. */
function readingsOf(argument: ValueOps | null) {
  const object = argument?.object?.() ?? null;
  const property = (name: string) => object?.property(name) ?? null;
  const isFunction = (name: string) =>
    (property(name)?.function?.() ?? null) !== null;
  return {
    keys: object?.entries("nothing").map((entry) => entry.key) ?? null,
    label: property("label")?.evaluated?.() ?? null,
    count: property("count")?.evaluated?.() ?? null,
    functions: ["render", "named", "made", "label"].filter(isFunction),
    component: property("comp")?.source?.() ?? null,
    importedFrom: property("comp")?.importedFrom?.() ?? null,
  };
}

/** The encoding a value is written with, and the keys of what went in. */
function encodingOf(argument: ValueOps | null) {
  const encoded = argument?.encoded?.() ?? null;
  return encoded === null
    ? null
    : {
        codec: encoded.codec,
        keys: encoded.value.entries("nothing").map((entry) => entry.key),
      };
}

const READ_IN_GO = {
  keys: ["label", "count", "render", "comp", "named", "made"],
  label: "primary x",
  count: 2,
  functions: ["render", "named", "made"],
  component: "things.Thing",
  importedFrom: "example.com/app/things",
};

/** Why the fields of a struct literal don't read through a name yet. */
const STRUCT_BEHIND_A_NAME =
  "waits for ValueOps.object to take the literal a name was written as, since the rules follow the name to the struct's type";

describe("the value ops over Go's facts", () => {
  it("read an object written in place the way the other languages do", async () => {
    const at = await packProject({
      "use.go": USE,
      "things/things.go": THINGS,
    });
    const [written] = argumentsOf(at, "use.go", "register");

    expect(readingsOf(written ?? null)).toEqual(READ_IN_GO);
  });

  it("follow an object through a name and a function that returns its argument", async () => {
    const at = await packProject({
      "use.go": USE,
      "things/things.go": THINGS,
    });
    const [, kept] = argumentsOf(at, "use.go", "register");

    expect(readingsOf(kept ?? null)).toEqual(READ_IN_GO);
  });

  it("read what encoding/json was handed, through a name too, and no other package's encoder", async () => {
    const at = await packProject({
      "send.go": `package main

import (
	"encoding/json"

	"example.com/codec"
)

func main() {
	kept, _ := json.MarshalIndent(map[string]int{"b": 2}, "", "  ")
	send(json.Marshal(map[string]int{"a": 1}))
	send(kept, nil)
	send(json.Marshal(map[string]int{"c": 3}))
	send(codec.Marshal(map[string]int{"d": 4}))
}
`,
    });

    expect(argumentsOf(at, "send.go", "send").map(encodingOf)).toEqual([
      { codec: "json", keys: ["a"] },
      { codec: "json", keys: ["b"] },
      { codec: "json", keys: ["c"] },
      null,
    ]);
  });

  it("read a statement's pieces off what a project function returns", async () => {
    const at = await packProject({
      "run.go": `package main

func ledgerQuery() string {
	return "SELECT * FROM ledger"
}

func bySide(side string) string {
	return "SELECT id FROM tapes WHERE side = " + side
}

func main() {
	run(ledgerQuery())
	run(bySide("a"))
}
`,
    });
    const piecesOf = (statement: ValueOps | null) => ({
      parts: statement?.parts?.() ?? null,
      holes: statement?.interpolated?.().length ?? null,
    });

    expect(argumentsOf(at, "run.go", "run").map(piecesOf)).toEqual([
      { parts: ["SELECT * FROM ledger"], holes: 0 },
      { parts: ["SELECT id FROM tapes WHERE side = ", ""], holes: 1 },
    ]);
  });

  it("say which parameter of a function a value is", async () => {
    const at = await packProject({
      "handle.go": `package main

func handle(first any, second any) {
	use(second)
	use(first)
	use(other)
}
`,
    });
    const handle = factValueOps(
      at.key("handle.go", "func handle", "function_declaration"),
      at.source,
    );

    expect(
      argumentsOf(at, "handle.go", "use").map((value) =>
        value?.parameterAt?.(handle),
      ),
    ).toEqual([1, 0, null]);
    expect(handle.elements?.("Chip")).toEqual([]);
  });

  it("say where a value is declared, through an import and in its own file", async () => {
    const at = await packProject({
      "use.go": `package main

import (
	renamed "example.com/app/things"

	"example.com/missing"
)

func local() {}

func main() {
	register(renamed.Thing)
	register(local)
	register(missing.Missing)
}
`,
      "things/things.go": THINGS,
    });

    expect(
      argumentsOf(at, "use.go", "register").map(
        (value) => value?.declaration?.() ?? null,
      ),
    ).toEqual([
      { file: at.path("things/things.go"), name: "Thing" },
      { file: at.path("use.go"), name: "local" },
      null,
    ]);
  });

  it.todo(
    `say where a member read off a struct the file writes out is declared (${STRUCT_BEHIND_A_NAME})`,
    async () => {
      const at = await packProject({
        "card.go": `package main

func cardRoot() {}

var Card = struct{ Root func() }{Root: cardRoot}

func main() {
	register(Card.Root)
	register(Card.Missing)
}
`,
      });

      expect(
        argumentsOf(at, "card.go", "register").map(
          (value) => value?.declaration?.() ?? null,
        ),
      ).toEqual([{ file: at.path("card.go"), name: "cardRoot" }, null]);
    },
  );
});
