import { describe, expect, it } from "vitest";

import { pathsToNodes } from "@suss/extractor";

import { field } from "../ast.js";
import { parsePython } from "../parser.js";
import { operandsOf, predicateOf } from "./predicates.js";
import { bodyWithNodes } from "./statementsIn.js";

import type { PyNode } from "../parser.js";

async function pathsFor(source: string) {
  const tree = await parsePython(source);
  const fn = tree.rootNode.namedChildren[0] as PyNode;
  const body = field(fn, "body") as PyNode;
  const returns: PyNode[] = [];
  const walk = (n: PyNode) => {
    for (const c of n.namedChildren) {
      if (c === null) {
        continue;
      }
      if (c.type === "function_definition" || c.type === "lambda") {
        continue;
      }
      if (c.type === "return_statement") {
        returns.push(c);
      }
      walk(c);
    }
  };
  walk(body);
  const result = pathsToNodes(bodyWithNodes(body), { ends: returns });
  return { returns, result };
}

describe("the paths to each return of a body", () => {
  it("gives each return of an if/else its own condition set", async () => {
    const { returns, result } = await pathsFor(
      [
        "def get(self):",
        "    if not found:",
        '        return {"error": "nope"}, 404',
        '    return {"a": 1}, 200',
      ].join("\n"),
    );
    expect(returns).toHaveLength(2);
    const early = result.byTerminal.get(returns[0] as PyNode);
    const late = result.byTerminal.get(returns[1] as PyNode);
    expect(early?.[0]?.map((c) => [c.sourceText, c.polarity])).toEqual([
      ["not found", "positive"],
    ]);
    expect(late?.[0]?.map((c) => [c.sourceText, c.polarity])).toEqual([
      ["not found", "negative"],
    ]);
  });

  it("walks an elif chain as nested else arms", async () => {
    const { returns, result } = await pathsFor(
      [
        "def get(self):",
        "    if a:",
        "        return 1",
        "    elif b:",
        "        return 2",
        "    return 3",
      ].join("\n"),
    );
    expect(
      result.byTerminal
        .get(returns[2] as PyNode)?.[0]
        ?.map((c) => [c.sourceText, c.polarity]),
    ).toEqual([
      ["a", "negative"],
      ["b", "negative"],
    ]);
  });
  it("lowers a while loop, so a return inside it is gated on the loop running", async () => {
    const { returns, result } = await pathsFor(
      [
        "def get(self):",
        "    while more:",
        "        return 1",
        "    return 2",
      ].join("\n"),
    );
    expect(
      result.byTerminal.get(returns[0] as PyNode)?.[0]?.length,
    ).toBeGreaterThan(0);
    expect(result.byTerminal.has(returns[1] as PyNode)).toBe(true);
  });

  it("lowers a for loop the same way", async () => {
    const { returns, result } = await pathsFor(
      [
        "def get(self):",
        "    for item in items:",
        "        return 1",
        "    return 2",
      ].join("\n"),
    );
    expect(result.byTerminal.has(returns[0] as PyNode)).toBe(true);
    expect(result.byTerminal.has(returns[1] as PyNode)).toBe(true);
  });

  it("lowers try, except and finally, and reaches a return in each", async () => {
    const { returns, result } = await pathsFor(
      [
        "def get(self):",
        "    try:",
        "        return 1",
        "    except ValueError:",
        "        return 2",
        "    finally:",
        "        cleanup()",
      ].join("\n"),
    );
    expect(returns).toHaveLength(2);
    expect(result.byTerminal.has(returns[0] as PyNode)).toBe(true);
    expect(result.byTerminal.has(returns[1] as PyNode)).toBe(true);
  });

  it("runs one case and never the next, so the cases rejoin before the return after the match", async () => {
    const { returns, result } = await pathsFor(
      [
        "def send_it(verb):",
        "    match verb:",
        '        case "get":',
        "            log_read()",
        '        case "put" | "patch":',
        "            log_write()",
        "        case other:",
        "            log_other(other)",
        "    return 1",
      ].join("\n"),
    );
    expect(
      result.byTerminal
        .get(returns[0] as PyNode)
        ?.map((path) => path.map((c) => [c.sourceText, c.polarity])),
    ).toEqual([[]]);
  });

  it("reads each case's condition as the subject compared with its pattern", async () => {
    const { returns, result } = await pathsFor(
      [
        "def read_reply(reply, strict):",
        "    match reply.status:",
        "        case 200:",
        "            return 1",
        '        case "gone" | "lost":',
        "            return 2",
        "        case None:",
        "            return 3",
        "        case Reply(code=500) if strict:",
        "            return 4",
        "        case code if code > 400:",
        "            return 5",
      ].join("\n"),
    );
    const read = returns.map((one) => {
      const condition = result.byTerminal.get(one)?.[0]?.[0];
      return [
        condition?.sourceText,
        condition?.expression === null || condition?.expression === undefined
          ? null
          : predicateOf(condition.expression),
      ];
    });
    const status = {
      type: "dependency",
      name: "reply",
      accessChain: ["status"],
    };
    const statusIs = (value: string | number) => ({
      type: "comparison",
      left: status,
      op: "eq",
      right: { type: "literal", value },
    });
    expect(read).toEqual([
      ["reply.status == 200", statusIs(200)],
      [
        'reply.status == "gone" or reply.status == "lost"',
        {
          type: "compound",
          op: "or",
          operands: [statusIs("gone"), statusIs("lost")],
        },
      ],
      [
        "reply.status is None",
        { type: "nullCheck", subject: status, negated: false },
      ],
      [
        "reply.status matches Reply(code=500) and strict",
        {
          type: "compound",
          op: "and",
          operands: [
            {
              type: "opaque",
              sourceText: "reply.status matches Reply(code=500)",
              reason: "complexExpression",
            },
            {
              type: "truthinessCheck",
              subject: { type: "unresolved", sourceText: "strict" },
              negated: false,
            },
          ],
        },
      ],
      [
        "code > 400",
        {
          type: "comparison",
          left: { type: "unresolved", sourceText: "code" },
          op: "gt",
          right: { type: "literal", value: 400 },
        },
      ],
    ]);
  });

  it("compares a named value or a bound literal, and quotes a sequence or a signed number", async () => {
    const { returns, result } = await pathsFor(
      [
        "def read_reply(reply, kind, strict):",
        "    match reply:",
        "        case Status.GONE:",
        "            return 1",
        '        case "lost" as why:',
        "            return 2",
        "        case -1:",
        "            return 3",
        "    match reply, kind:",
        "        case 1, 2:",
        "            return 4",
        "        case (code, _) if strict:",
        "            return 5",
      ].join("\n"),
    );
    const read = returns.map((one) => {
      const condition = result.byTerminal.get(one)?.[0]?.at(-1);
      const expression = condition?.expression;
      return [
        condition?.sourceText,
        expression === null || expression === undefined
          ? []
          : operandsOf(expression).map((node) => node.text),
      ];
    });
    expect(read).toEqual([
      ["reply == Status.GONE", ["reply"]],
      ['reply == "lost"', ["reply"]],
      ["reply matches -1", []],
      ["reply, kind matches 1, 2", []],
      ["reply, kind matches (code, _) and strict", ["strict"]],
    ]);
  });

  it("lowers match and case, with the wildcard case as the default group", async () => {
    const { returns, result } = await pathsFor(
      [
        "def get(self):",
        "    match kind:",
        "        case 1:",
        "            return 1",
        "        case _:",
        "            return 2",
      ].join("\n"),
    );
    expect(returns).toHaveLength(2);
    expect(result.byTerminal.has(returns[0] as PyNode)).toBe(true);
    expect(result.byTerminal.has(returns[1] as PyNode)).toBe(true);
  });

  it("leaves a nested function's return to that function", async () => {
    const { returns, result } = await pathsFor(
      [
        "def get(self):",
        "    def helper():",
        "        return 99",
        "    return 1",
      ].join("\n"),
    );
    expect(returns).toHaveLength(1);
    expect(result.byTerminal.has(returns[0] as PyNode)).toBe(true);
  });

  it("reads a raise as a throw rather than a return", async () => {
    const { returns, result } = await pathsFor(
      [
        "def get(self):",
        "    if bad:",
        "        raise ValueError()",
        "    return 1",
      ].join("\n"),
    );
    expect(
      result.byTerminal.get(returns[0] as PyNode)?.[0]?.map((c) => c.polarity),
    ).toEqual(["negative"]);
  });

  it("keeps a break and a continue out of the terminal set", async () => {
    const { returns, result } = await pathsFor(
      [
        "def get(self):",
        "    for item in items:",
        "        if item:",
        "            continue",
        "        break",
        "    return 1",
      ].join("\n"),
    );
    expect(returns).toHaveLength(1);
    expect(result.byTerminal.has(returns[0] as PyNode)).toBe(true);
  });
});

/** Each return's text with the conditions on every path that reaches it, for a body written under `def get():`. */
async function returnsOf(
  ...lines: string[]
): Promise<Record<string, string[]>> {
  const { returns, result } = await pathsFor(
    ["def get():", ...lines.map((line) => `    ${line}`)].join("\n"),
  );
  return Object.fromEntries(
    returns.map((written) => [
      written.text,
      (result.byTerminal.get(written) ?? []).map((path) =>
        path
          .map((c) => (c.polarity === "positive" ? "" : "not ") + c.sourceText)
          .join(" and "),
      ),
    ]),
  );
}

describe("a try with several clauses", () => {
  it("reaches a return in every except, and in the else", async () => {
    expect(
      await returnsOf(
        "try:",
        "    x = read()",
        "except A:",
        "    return 404",
        "except (B, C) as e:",
        "    return 409",
        "except:",
        "    x = None",
        "else:",
        "    return 201",
        "return 200",
      ),
    ).toEqual({
      "return 404": ["catch"],
      "return 409": ["catch"],
      "return 201": [""],
      "return 200": ["catch"],
    });
  });

  // One group of errors can run both of them.
  it("gives each except* paths of its own", async () => {
    expect(
      await returnsOf(
        "try:",
        "    x = read()",
        "except* A:",
        "    x = 1",
        "except* B:",
        "    x = 2",
        "return 200",
      ),
    ).toEqual({ "return 200": ["", "catch", "catch"] });
  });
});

describe("a with", () => {
  it("walks its body where it is written", async () => {
    expect(
      await returnsOf(
        "with lock, open(path) as f:",
        "    if a:",
        "        return 404",
        "    read(f)",
        "return 200",
      ),
    ).toEqual({ "return 404": ["a"], "return 200": ["not a"] });
  });

  it("reaches the code after one whose body always leaves, in case the manager swallows", async () => {
    expect(
      await returnsOf("with session() as s:", "    return 200", "return 500"),
    ).toEqual({ "return 200": [""], "return 500": ["catch"] });
    expect(
      await returnsOf(
        "try:",
        "    with a:",
        "        with b:",
        "            return 200",
        "except A:",
        "    return 404",
        "# a note",
        "return 500",
      ),
    ).toEqual({
      "return 200": [""],
      "return 404": ["catch"],
      "return 500": ["catch"],
    });
  });

  it("doesn't assume that when the body leaves at the end of the function", async () => {
    expect(
      await returnsOf(
        "if a:",
        "    with lock:",
        "        return 1",
        "        # a note",
        "return 2",
      ),
    ).toEqual({ "return 1": ["a"], "return 2": ["not a"] });
  });

  it.each([
    "from contextlib import suppress",
    "from contextlib import suppress as quietly",
    "import contextlib",
  ])("knows that suppress swallows, imported as %s", async (imported) => {
    const called: Record<string, string> = {
      "import contextlib": "contextlib.suppress",
      "from contextlib import suppress as quietly": "quietly",
    };
    const tree = await parsePython(
      [
        imported,
        "def get():",
        `    with ${called[imported] ?? "suppress"}(A):`,
        "        x = read()",
        "    return 200",
      ].join("\n"),
    );
    const fn = tree.rootNode.namedChildren[1] as PyNode;
    const body = field(fn, "body") as PyNode;
    const returned = body.namedChildren[1] as PyNode;
    const result = pathsToNodes(bodyWithNodes(body), { ends: [returned] });
    expect(
      result.byTerminal
        .get(returned)
        ?.map((path) => path.map((c) => c.sourceText)),
    ).toEqual([[], ["catch"]]);
  });

  it("doesn't take another function called suppress for it", async () => {
    expect(
      await returnsOf("with suppress(A):", "    x = read()", "return 200"),
    ).toEqual({ "return 200": [""] });
  });
});

describe("a loop that never ends by itself", () => {
  it("is left through a break, also one in a try", async () => {
    expect(
      await returnsOf(
        "while True:",
        "    if a:",
        "        break",
        "return 200",
      ),
    ).toEqual({ "return 200": [""] });
    expect(
      await returnsOf(
        "while True:",
        "    try:",
        "        read()",
        "        break",
        "    finally:",
        "        done()",
        "return 200",
      ),
    ).toEqual({ "return 200": [""] });
  });

  it("has no path past it when nothing breaks out of it", async () => {
    expect(
      await returnsOf(
        "while True:",
        "    if a:",
        "        return 404",
        "return 200",
      ),
    ).toEqual({
      "return 404": ["some iteration of: True and a"],
      "return 200": [],
    });
  });
});

describe("an assert", () => {
  it("leaves the paths after it as they are", async () => {
    expect(await returnsOf('assert a, "no a"', "return 200")).toEqual({
      "return 200": [""],
    });
  });
});

describe("a loop's else", () => {
  it("runs whenever the loop has no break of its own", async () => {
    expect(
      await returnsOf(
        "for item in items:",
        "    for part in item:",
        "        break",
        "else:",
        "    if a:",
        "        return 404",
        "return 200",
      ),
    ).toEqual({ "return 404": ["a"], "return 200": ["not a"] });
  });

  it("runs only when the loop wasn't broken out of", async () => {
    const notBroken = { "return 404": ["not loop exited via break: items"] };
    expect(
      await returnsOf(
        "for item in items:",
        "    if item:",
        "        break",
        "else:",
        "    return 404",
        "return 200",
      ),
    ).toEqual({
      ...notBroken,
      "return 200": ["some iteration of: items and item"],
    });
    // A break in an inner loop's else ends the outer loop.
    expect(
      await returnsOf(
        "for item in items:",
        "    while item:",
        "        break",
        "    else:",
        "        break",
        "else:",
        "    return 404",
        "return 200",
      ),
    ).toEqual({
      ...notBroken,
      "return 200": [
        "some iteration of: items and not loop exited via break: item",
      ],
    });
    expect(
      await returnsOf(
        "while items:",
        "    with item:",
        "        break",
        "else:",
        "    return 404",
        "return 200",
      ),
    ).toEqual({
      ...notBroken,
      "return 200": ["some iteration of: items"],
    });
  });
});
