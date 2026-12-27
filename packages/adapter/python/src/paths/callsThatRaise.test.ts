/** Which calls of project functions end a path, asked about one at a time over the facts of one file. */

import { describe, expect, it } from "vitest";

import { calledName, field } from "../ast.js";
import { parsePython } from "../parser.js";
import { factsForFile } from "../project.js";
import { bindModule } from "../scope.js";
import { alwaysRaises, raisingCallsAgain } from "./callsThatRaise.js";
import { functionsThatMayRaise } from "./lastStatement.js";

import type { Database } from "@suss/datalog";
import type { PyNode } from "../parser.js";

const HELPERS = `
import asyncio
import contextlib
from contextlib import suppress
from helpers import *

def fail():
    raise ValueError()

def fail_deep():
    print("x")
    return (fail())

def fail_otherwise(which):
    if which == 1:
        raise ValueError()
    elif which == 2:
        fail()
    else:
        fail_deep()

def fail_matched(which):
    match which:
        case 1:
            fail()
        case _:
            raise ValueError()

def fail_tried():
    try:
        fail()
    except ValueError:
        raise KeyError()

def fail_at_last():
    try:
        print("x")
    finally:
        raise ValueError()

def fail_for_some(which):
    if which:
        return 1
    raise ValueError()

def fail_unmatched(which):
    match which:
        case 1:
            fail()

async def fail_later():
    await fail_later_still()

async def fail_later_still():
    raise ValueError()

def fail_for_each():
    yield 1
    raise ValueError()

@contextlib.contextmanager
def fail_decorated():
    raise ValueError()

@contextlib.contextmanager
def quietly():
    try:
        yield
    except ValueError:
        print("x")

@contextlib.contextmanager
def quietly_too():
    with suppress(ValueError):
        yield

@contextlib.contextmanager
def loudly():
    try:
        yield
    except ValueError:
        raise

@contextlib.contextmanager
def beside():
    try:
        print("x")
    except ValueError:
        yield

class Keeps:
    def __exit__(self, kind, error, trace):
        return kind is ValueError

class KeepsToo(Keeps, Unknown):
    pass

class InARing(InARing):
    pass

class PassesOn:
    def __exit__(self, kind, error, trace):
        if kind:
            return False
        return None

def fail_kept():
    with Keeps():
        raise ValueError()

class Guard:
    def refuse(self):
        raise ValueError()

    @classmethod
    def make(cls):
        raise ValueError()

    def left(self):
        raise NotImplementedError("later")

    def left_too(self):
        raise NotImplementedError

keeps = Keeps()
`;

async function factsOf(
  source: string,
): Promise<{ root: PyNode; db: Database }> {
  const { rootNode: root } = await parsePython(source);
  const module = bindModule(root);
  return {
    root,
    db: factsForFile({ file: "/app/errors.py", root, module, packs: [] }),
  };
}

/** The statements that never come back, each one in a function of its own. */
async function endingAmong(statements: readonly string[]): Promise<string[]> {
  const callers = statements.map((statement, at) => {
    const lines = statement.split("\n").map((line) => `    ${line}`);
    return `async def caller_${at}(other):\n${lines.join("\n")}\n`;
  });
  const { root, db } = await factsOf(`${HELPERS}\n${callers.join("\n")}`);
  const functions = root.descendantsOfType("function_definition");
  return statements.filter((_, at) =>
    functions
      .find((fn) => fn && field(fn, "name")?.text === `caller_${at}`)
      ?.descendantsOfType("call")
      .some(
        (call) =>
          call !== null &&
          /^(fail|refuse|make|left)/.test(calledName(call)) &&
          alwaysRaises(call, db),
      ),
  );
}

describe("a call of a function that always raises", () => {
  it("ends the path", async () => {
    const statements = [
      "fail()",
      "return fail_deep()",
      "fail_otherwise(other)",
      "fail_matched(other)",
      "fail_tried()",
      "fail_at_last()",
      "await fail_later()",
      "return (await fail_later())",
      "Guard().refuse()",
      "Guard.make()",
      "with loudly():\n    fail()",
      "with beside():\n    fail()",
      "with PassesOn():\n    fail()",
      "with InARing():\n    fail()",
    ];

    expect(await endingAmong(statements)).toEqual(statements);
  });

  it("doesn't end it when the call may come back", async () => {
    const statements = [
      "fail_for_some(other)",
      "fail_unmatched(other)",
      "fail_later()",
      "fail_for_each()",
      "fail_decorated()",
      "fail_kept()",
      "Guard().left()",
      "Guard().left_too()",
      "with quietly():\n    fail()",
      "with quietly_too():\n    fail()",
      "with Keeps():\n    fail()",
      "with KeepsToo():\n    fail()",
      "with keeps:\n    fail()",
      "with brought_in_by_the_star():\n    fail()",
      "other.fail()",
    ];

    expect(await endingAmong(statements)).toEqual([]);
  });

  it("has nothing to say without the facts of a run", async () => {
    const { root } = await factsOf("fail()\n");
    const [call] = root.descendantsOfType("call");

    expect(alwaysRaises(call as PyNode, undefined)).toBe(false);
  });

  it("looks up again only what it noted itself", async () => {
    const { db } = await factsOf(HELPERS);

    expect(raisingCallsAgain(db, "names that throw /app/errors.py")).toContain(
      "fail_deep",
    );
    expect(raisingCallsAgain(db, "names that throw /app/gone.py")).toBe("");
    expect(raisingCallsAgain(db, "something else")).toBeNull();
  });
});

describe("a function whose last statement may raise", () => {
  it("says which functions would have to raise too", async () => {
    const { rootNode } = await parsePython(HELPERS);
    const written = rootNode
      .descendantsOfType("function_definition")
      .filter((fn): fn is PyNode => fn !== null);
    const found = functionsThatMayRaise(written, new Set(["fail"]));
    const needs = Object.fromEntries(
      found.map(({ name, ifThrows }) => [name, ifThrows]),
    );

    expect(needs).toMatchObject({
      fail: [],
      fail_deep: [],
      fail_otherwise: ["fail_deep"],
      fail_later: ["fail_later_still"],
      fail_at_last: [],
    });
    expect(Object.keys(needs)).not.toContain("left");
    expect(Object.keys(needs)).not.toContain("__exit__");
  });
});
