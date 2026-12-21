import { describe, expect, it } from "vitest";

import { field } from "../ast.js";
import { parsePython } from "../parser.js";
import { heldTypeAt, heldTypeOf } from "./heldTypes.js";

import type { PyNode } from "../parser.js";

/** The function `view`, with these parameters and body lines, in a module that imports `Optional` and the other typing generics. */
async function view(lines: string[], parameters = ""): Promise<PyNode> {
  const tree = await parsePython(
    [
      "import typing",
      "from typing import Annotated, Final, List, Literal, Optional, Tuple, Union",
      "from other import Thing",
      "shared = 'a'",
      `def view(${parameters}):`,
      ...lines.map((line) => `    ${line}`),
      "    return None",
      "",
    ].join("\n"),
  );
  const root = tree.rootNode as unknown as PyNode;
  return root.descendantsOfType("function_definition")[0] as PyNode;
}

/** What `view` states for `value`, with the types sorted. */
async function heldIn(lines: string[], parameters = "") {
  const held = heldTypeOf(await view(lines, parameters), "value");
  return held === null
    ? null
    : { types: [...held.types].sort(), immutable: held.immutable };
}

const immutable = (...types: string[]) => ({ types, immutable: true });
const mutable = (...types: string[]) => ({ types, immutable: false });

describe("heldTypeOf", () => {
  it.each([
    ["str", "value: str = read()", immutable("str")],
    ["int or None", "value: int | None = read()", immutable("None", "int")],
    ["Optional", "value: Optional[float] = read()", immutable("None", "float")],
    [
      "Optional through the module",
      "value: typing.Optional[str] = read()",
      immutable("None", "str"),
    ],
    ["Union", "value: Union[str, bytes] = read()", immutable("bytes", "str")],
    ["Literal", 'value: Literal["a", 1, -2] = read()', immutable("int", "str")],
    [
      "a tuple of immutables",
      "value: tuple[str, int] = read()",
      immutable("tuple"),
    ],
    [
      "a Tuple of any length",
      "value: Tuple[str, ...] = read()",
      immutable("tuple"),
    ],
    ["Annotated", 'value: Annotated[str, "x"] = read()', immutable("str")],
    ["Final", "value: Final[bool] = read()", immutable("bool")],
    ["list", "value: list[str] = read()", mutable("list")],
    ["List", "value: List[str] = read()", mutable("list")],
    [
      "a dict or None",
      "value: dict[str, int] | None = read()",
      mutable("None", "dict"),
    ],
    ["a bare tuple", "value: tuple = read()", mutable("tuple")],
    ["a class suss can't read", "value: Thing = read()", null],
    ["Optional of one", "value: Optional[Thing] = read()", null],
    ["a quoted type", 'value: "str" = read()', null],
  ])("reads the annotation %s", async (_, line, expected) => {
    expect(await heldIn([line])).toEqual(expected);
  });

  it.each([
    ["a string", ['value = "a"'], immutable("str")],
    ["joined strings", ['value = "a" "b"'], immutable("str")],
    ["bytes", ['value = (b"a")'], immutable("bytes")],
    ["a negative number", ["value = -1"], immutable("int")],
    ["a negation", ["value = not ready"], immutable("bool")],
    ["a tuple of immutables", ['value = (1, "a")'], immutable("tuple")],
    ["a tuple holding a list", ["value = (1, [])"], mutable("tuple")],
    ["str()", ["value = str(read())"], immutable("str")],
    ["len()", ["value = len(read())"], immutable("int")],
    ["tuple()", ["value = tuple(read())"], mutable("tuple")],
    ["a dict", ["value = {}"], mutable("dict")],
    ["a comprehension", ["value = [x for x in read()]"], mutable("list")],
    [
      "a string, then a number",
      ['value = "a"', "value = 1"],
      immutable("int", "str"),
    ],
    ["a call", ["value = read()"], null],
    ["a string, then a call", ['value = "a"', "value = read()"], null],
    ["another name", ["value = other"], null],
    ["a loop's target", ["for value in read(): pass"], null],
  ])("reads a name set to %s", async (_, lines, expected) => {
    expect(await heldIn(lines)).toEqual(expected);
  });

  it("reads a parameter's annotation, and nothing for one without", async () => {
    expect(await heldIn(["pass"], "value: str")).toEqual(immutable("str"));
    expect(await heldIn(["pass"], "value")).toBeNull();
  });
});

describe("heldTypeAt", () => {
  it("reads a name as the function that binds it states, and a literal as itself", async () => {
    const fn = await view([
      "value: str = read()",
      "', '.join(value)",
      "shared.strip()",
    ]);
    const calls = fn.descendantsOfType("call") as PyNode[];
    const receiverOf = (method: string): PyNode => {
      const call = calls.find(
        (one) =>
          field(field(one, "function") as PyNode, "attribute")?.text === method,
      ) as PyNode;
      return field(field(call, "function") as PyNode, "object") as PyNode;
    };
    const argument = (
      field(
        calls.find((one) => one.text.includes("join")) as PyNode,
        "arguments",
      ) as PyNode
    ).namedChild(0) as PyNode;

    expect(heldTypeAt(receiverOf("join"))?.types).toEqual(new Set(["str"]));
    expect(heldTypeAt(argument)?.immutable).toBe(true);
    expect(heldTypeAt(receiverOf("strip"))).toBeNull();
  });
});
