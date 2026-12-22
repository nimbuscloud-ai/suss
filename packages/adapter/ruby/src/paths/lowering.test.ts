import { describe, expect, it } from "vitest";

import { enumerateStructuredPaths } from "@suss/extractor";

import { field } from "../ast.js";
import { parseRuby } from "../parser.js";
import { factsForFile } from "../project.js";
import { lowerRubyBody } from "./lowering.js";
import { operandsOf, predicateOf } from "./predicates.js";

import type { Database } from "@suss/datalog";
import type { RubyPack } from "../pack.js";
import type { RbNode } from "../parser.js";
import type { RubyLoweringOptions } from "./lowering.js";

const CAPTURES = new Set(["method", "lambda", "class", "module"]);

/** Every return written for this method, which is what the engine keys paths by. */
function returnsOf(body: RbNode): RbNode[] {
  const found: RbNode[] = [];
  const walk = (node: RbNode) => {
    for (const child of node.namedChildren) {
      if (child === null || CAPTURES.has(child.type)) {
        continue;
      }
      if (child.type === "return") {
        found.push(child);
      }
      walk(child);
    }
  };
  walk(body);
  return found;
}

async function pathsFor(source: string, options: RubyLoweringOptions = {}) {
  const tree = await parseRuby(source);
  const method = tree.rootNode.namedChildren[0] as RbNode;
  const body = field(method, "body");
  const returns = returnsOf(body as RbNode);
  const lowered = lowerRubyBody(body, returns, options);
  const result = enumerateStructuredPaths({
    statements: lowered.statements,
    terminalsByStmt: lowered.terminalsByStmt,
  });
  return { returns, result };
}

/** The calls to these methods written as statements of their own, each standing in as a terminal. */
async function callPathsFor(source: string, names: readonly string[]) {
  const tree = await parseRuby(source);
  const method = tree.rootNode.namedChildren[0] as RbNode;
  const body = field(method, "body");
  const calls: RbNode[] = [];
  const walk = (node: RbNode) => {
    for (const child of node.namedChildren) {
      if (child === null) {
        continue;
      }
      if (child.type === "identifier" && names.includes(child.text)) {
        calls.push(child);
      }
      walk(child);
    }
  };
  walk(body as RbNode);
  const lowered = lowerRubyBody(body, calls);
  const result = enumerateStructuredPaths({
    statements: lowered.statements,
    terminalsByStmt: lowered.terminalsByStmt,
  });
  return { calls, result };
}

describe("ruby lowering feeds the shared path engine", () => {
  it("gives each return of an if/else its own condition set", async () => {
    const { returns, result } = await pathsFor(
      [
        "def get",
        "  if missing",
        "    return 404",
        "  end",
        "  return 200",
        "end",
      ].join("\n"),
    );
    expect(returns).toHaveLength(2);
    expect(
      result.byTerminal
        .get(returns[0] as RbNode)?.[0]
        ?.map((c) => [c.sourceText, c.polarity]),
    ).toEqual([["missing", "positive"]]);
    expect(
      result.byTerminal
        .get(returns[1] as RbNode)?.[0]
        ?.map((c) => [c.sourceText, c.polarity]),
    ).toEqual([["missing", "negative"]]);
  });

  it("walks an elsif chain as nested else arms", async () => {
    const { returns, result } = await pathsFor(
      [
        "def get",
        "  if a",
        "    return 1",
        "  elsif b",
        "    return 2",
        "  end",
        "  return 3",
        "end",
      ].join("\n"),
    );
    expect(
      result.byTerminal
        .get(returns[2] as RbNode)?.[0]
        ?.map((c) => [c.sourceText, c.polarity]),
    ).toEqual([
      ["a", "negative"],
      ["b", "negative"],
    ]);
  });

  it("keeps a return written in a do block, because it returns from the method", async () => {
    const { returns, result } = await pathsFor(
      [
        "def get",
        "  items.each do |i|",
        "    return 1",
        "  end",
        "  return 2",
        "end",
      ].join("\n"),
    );
    expect(returns).toHaveLength(2);
    expect(result.byTerminal.has(returns[0] as RbNode)).toBe(true);
  });

  it("leaves a lambda's return to the lambda", async () => {
    const { returns } = await pathsFor(
      ["def get", "  g = -> { return 1 }", "  return 2", "end"].join("\n"),
    );
    expect(returns).toHaveLength(1);
  });

  it("reads raise as a throw even though it is an ordinary call", async () => {
    const { returns, result } = await pathsFor(
      [
        "def get",
        "  if bad",
        "    raise ArgumentError",
        "  end",
        "  return 1",
        "end",
      ].join("\n"),
    );
    expect(
      result.byTerminal.get(returns[0] as RbNode)?.[0]?.map((c) => c.polarity),
    ).toEqual(["negative"]);
  });

  it("lowers begin, rescue and ensure, and reaches a return in each", async () => {
    const { returns, result } = await pathsFor(
      [
        "def get",
        "  begin",
        "    return 1",
        "  rescue Err => e",
        "    return 2",
        "  ensure",
        "    cleanup",
        "  end",
        "end",
      ].join("\n"),
    );
    expect(returns).toHaveLength(2);
    expect(result.byTerminal.has(returns[0] as RbNode)).toBe(true);
    expect(result.byTerminal.has(returns[1] as RbNode)).toBe(true);
  });

  /** Each return's text with the conditions on every path that reaches it, for a body written in `def get`. */
  async function returnsIn(
    ...lines: string[]
  ): Promise<Record<string, string[]>> {
    return returnsLoweredWith({}, lines);
  }

  async function returnsLoweredWith(
    options: RubyLoweringOptions,
    lines: readonly string[],
  ): Promise<Record<string, string[]>> {
    const { returns, result } = await pathsFor(
      ["def get", ...lines, "end"].join("\n"),
      options,
    );
    return Object.fromEntries(
      returns.map((written) => [
        written.text,
        (result.byTerminal.get(written) ?? []).map((path) =>
          path
            .map(
              (c) => (c.polarity === "positive" ? "" : "not ") + c.sourceText,
            )
            .join(" and "),
        ),
      ]),
    );
  }

  it("walks the body before a method's own rescue, and each rescue after it", async () => {
    expect(
      await returnsIn(
        "  read",
        "  return 200 if a",
        "rescue Lost",
        "  return 404",
        "rescue Taken, Gone => e",
        "  log(e)",
        "rescue",
        "  return 500",
      ),
    ).toEqual({
      "return 200": ["a"],
      "return 404": ["catch"],
      "return 500": ["catch"],
    });
  });

  it("runs a method's else after its body, and its ensure on the way out", async () => {
    expect(
      await returnsIn(
        "  read",
        "rescue Lost",
        "  return 404",
        "else",
        "  return 201",
        "ensure",
        "  close",
      ),
    ).toEqual({ "return 404": ["catch"], "return 201": [""] });
  });

  it("reads the rescue of a block the same way", async () => {
    expect(
      await returnsIn(
        "  items.each do |item|",
        "    send_one(item)",
        "  rescue Lost",
        "    return 404",
        "  rescue Taken",
        "    return 409",
        "  end",
        "  return 200",
      ),
    ).toEqual({
      "return 404": ["some iteration of: items.each and catch"],
      "return 409": ["some iteration of: items.each and catch"],
      "return 200": ["not loop exited via return: items.each"],
    });
  });

  it("runs a rescue modifier's handler only when its expression raised", async () => {
    expect(await returnsIn("  read rescue return 404", "  return 200")).toEqual(
      { "return 404": ["catch"], "return 200": [""] },
    );
  });

  it("reaches the else of a begin, and every rescue in it", async () => {
    expect(
      await returnsIn(
        "  begin",
        "    read",
        "  rescue Lost",
        "    return 404",
        "  rescue Taken",
        "    return 409",
        "  else",
        "    return 201",
        "  end",
        "  return 200",
      ),
    ).toEqual({
      "return 404": ["catch"],
      "return 409": ["catch"],
      "return 201": [""],
      "return 200": [],
    });
  });

  it("doesn't reach the code after a begin from a rescue that raises again or retries", async () => {
    const expected = { "return 200": [""] };
    for (const ending of ["raise", "fail", "retry", "raise Lost"]) {
      expect(
        await returnsIn(
          "  begin",
          "    read",
          "  rescue Lost",
          "    log",
          `    ${ending}`,
          "  end",
          "  return 200",
        ),
      ).toEqual(expected);
    }
  });

  it("reads a local called fail as the local", async () => {
    expect(
      await returnsIn("  fail = read", "  log", "  fail", "  return 200"),
    ).toEqual({ "return 200": [""] });
  });

  it("runs one when arm and never the next, so the arms rejoin before the return after the case", async () => {
    const { returns, result } = await pathsFor(
      [
        "def send_it(verb)",
        "  case verb",
        "  when :get",
        "    log_read",
        "  when :put, :patch",
        "    log_write",
        "  else",
        "    log_other",
        "  end",
        "  return 1",
        "end",
      ].join("\n"),
    );
    expect(
      result.byTerminal
        .get(returns[0] as RbNode)
        ?.map((path) => path.map((c) => [c.sourceText, c.polarity])),
    ).toEqual([[]]);
  });

  it("reads each arm's condition as the subject compared with its patterns", async () => {
    const { returns, result } = await pathsFor(
      [
        "def send_it(verb)",
        "  case verb",
        "  when :get then return 1",
        "  when :put, :patch then return 2",
        "  when Integer then return 3",
        "  end",
        "end",
      ].join("\n"),
    );
    const [get, write, number] = returns.map((one) => {
      const expression = result.byTerminal.get(one)?.[0]?.[0]?.expression;
      return expression === null || expression === undefined
        ? null
        : predicateOf(expression);
    });
    const verbIs = (symbol: string) => ({
      type: "comparison",
      left: { type: "unresolved", sourceText: "verb" },
      op: "eq",
      right: { type: "unresolved", sourceText: symbol },
    });
    expect(get).toEqual(verbIs(":get"));
    expect(write).toEqual({
      type: "compound",
      op: "or",
      operands: [verbIs(":put"), verbIs(":patch")],
    });
    expect(number).toEqual({
      type: "opaque",
      sourceText: "Integer === verb",
      reason: "complexExpression",
    });
  });

  it("reads a case with no subject as an elsif chain on each arm's own test", async () => {
    const { returns, result } = await pathsFor(
      [
        "def size_of(n)",
        "  case",
        "  when n > 10",
        "    return :big",
        "  when n > 1, n < -1",
        "    return :medium",
        "  end",
        "  return :small",
        "end",
      ].join("\n"),
    );
    const conditions = (at: number) =>
      result.byTerminal
        .get(returns[at] as RbNode)
        ?.map((path) => path.map((c) => [c.sourceText, c.polarity]));
    expect(conditions(1)).toEqual([
      [
        ["n > 10", "negative"],
        ["n > 1 || n < -1", "positive"],
      ],
    ]);
    expect(conditions(2)).toEqual([
      [
        ["n > 10", "negative"],
        ["n > 1 || n < -1", "negative"],
      ],
    ]);
    const medium = result.byTerminal.get(returns[1] as RbNode)?.[0]?.[1];
    expect(
      medium?.expression === null || medium?.expression === undefined
        ? null
        : predicateOf(medium.expression).type,
    ).toBe("compound");
  });

  it("reads the arms of a case written as the value an assignment stores", async () => {
    const { calls, result } = await callPathsFor(
      [
        "def send_it(verb)",
        "  response = case verb",
        "  when :get then fetch_one",
        "  when :post then create_one",
        "  end",
        "  response",
        "end",
      ].join("\n"),
      ["fetch_one", "create_one"],
    );
    expect(
      calls.map((call) =>
        result.byTerminal
          .get(call)
          ?.map((path) => path.map((c) => [c.sourceText, c.polarity])),
      ),
    ).toEqual([
      [[["verb == :get", "positive"]]],
      [[["verb == :post", "positive"]]],
    ]);
  });

  it("reads an if written as the value of an assignment, even one assigned on again", async () => {
    const { calls, result } = await callPathsFor(
      [
        "def pick(ok)",
        "  first = second = if ok then fetch_one else fetch_two end",
        "  @cached ||= case ok when true then fetch_three end",
        "end",
      ].join("\n"),
      ["fetch_one", "fetch_two", "fetch_three"],
    );
    expect(
      calls.map((call) =>
        result.byTerminal
          .get(call)
          ?.map((path) => path.map((c) => [c.sourceText, c.polarity])),
      ),
    ).toEqual([
      [[["ok", "positive"]]],
      [[["ok", "negative"]]],
      [[["ok == true", "positive"]]],
    ]);
  });

  it("reads an in arm as the pattern it matches, under its guard, and raises when none matches", async () => {
    const { returns, result } = await pathsFor(
      [
        "def read_reply(reply, strict)",
        "  case reply",
        "  in {status: 200} if strict",
        "    return 1",
        "  in :gone | :lost",
        "    return 2",
        "  end",
        "  return 3",
        "end",
      ].join("\n"),
    );
    expect(
      returns.map((one) =>
        result.byTerminal
          .get(one)
          ?.map((path) => path.map((c) => [c.sourceText, c.polarity])),
      ),
    ).toEqual([
      [[["reply in {status: 200} && strict", "positive"]]],
      [[["reply == :gone || reply == :lost", "positive"]]],
      undefined,
    ]);
  });

  it("reads a case with no subject exactly as the elsif chain it stands for", async () => {
    const read = async (branch: string[]) => {
      const { returns, result } = await pathsFor(
        [
          "def size_of(n, ready)",
          "  if ready",
          ...branch,
          "  end",
          "  return :done if n == 0",
          "  return :other",
          "end",
        ].join("\n"),
      );
      return returns.map((one) =>
        result.byTerminal
          .get(one)
          ?.map((path) =>
            path.map((c) => [c.sourceText, c.polarity, c.source]),
          ),
      );
    };
    const chained = await read([
      "    case",
      "    when n > 10 then log_big",
      "    when n < 0 then raise ArgumentError",
      "    else log_small",
      "    end",
    ]);
    expect(chained).toEqual(
      await read([
        "    if n > 10 then log_big",
        "    elsif n < 0 then raise ArgumentError",
        "    else log_small",
        "    end",
      ]),
    );
    expect(chained[1]?.[0]?.[0]).toEqual(["ready", "positive", "explicit"]);
  });

  it("joins an in arm's guard onto its patterns, an unless guard negated", async () => {
    const { returns, result } = await pathsFor(
      [
        "def read_reply(reply, strict)",
        "  case reply",
        "  in :gone | :lost unless strict",
        "    return 1",
        "  in Integer => code if code > 400",
        "    return 2",
        "  in other if strict",
        "    return 3",
        "  else",
        "    return 4",
        "  end",
        "end",
      ].join("\n"),
    );
    const arms = returns.slice(0, 3).map((one) => {
      const condition = result.byTerminal.get(one)?.[0]?.[0];
      const expression = condition?.expression;
      return [
        condition?.sourceText,
        expression === null || expression === undefined
          ? null
          : predicateOf(expression),
        expression === null || expression === undefined
          ? []
          : operandsOf(expression).map((node) => node.text),
      ];
    });
    const replyIs = (symbol: string) => ({
      type: "comparison",
      left: { type: "unresolved", sourceText: "reply" },
      op: "eq",
      right: { type: "unresolved", sourceText: symbol },
    });
    const strict = {
      type: "truthinessCheck",
      subject: { type: "unresolved", sourceText: "strict" },
      negated: false,
    };
    expect(arms).toEqual([
      [
        "(reply == :gone || reply == :lost) && !(strict)",
        {
          type: "compound",
          op: "and",
          operands: [
            {
              type: "compound",
              op: "or",
              operands: [replyIs(":gone"), replyIs(":lost")],
            },
            { type: "negation", operand: strict },
          ],
        },
        ["reply", ":gone", "reply", ":lost", "strict"],
      ],
      [
        "reply in Integer => code && code > 400",
        {
          type: "compound",
          op: "and",
          operands: [
            {
              type: "opaque",
              sourceText: "reply in Integer => code",
              reason: "complexExpression",
            },
            {
              type: "comparison",
              left: { type: "unresolved", sourceText: "code" },
              op: "gt",
              right: { type: "literal", value: 400 },
            },
          ],
        },
        ["reply", "code", "400"],
      ],
      ["strict", strict, ["strict"]],
    ]);
  });

  it("reads the values each when arm compares, for a reader asking where they came from", async () => {
    const { returns, result } = await pathsFor(
      [
        "def route(verb, n)",
        "  case verb",
        "  when :get then return 1",
        "  when Integer then return 2",
        "  end",
        "  case",
        "  when n > 1 then return 3",
        "  end",
        "end",
      ].join("\n"),
    );
    expect(
      returns.map((one) => {
        const path = result.byTerminal.get(one)?.[0] ?? [];
        const expression = path[path.length - 1]?.expression;
        return expression === null || expression === undefined
          ? []
          : operandsOf(expression).map((node) => node.text);
      }),
    ).toEqual([["verb", ":get"], ["verb"], ["n", "1"]]);
  });

  it("reads an in arm that binds a bare name as the arm that matches anything else", async () => {
    const { returns, result } = await pathsFor(
      [
        "def read_reply(reply)",
        "  case reply",
        "  in :gone",
        "    return 1",
        "  in other",
        "    return 2",
        "  end",
        "end",
      ].join("\n"),
    );
    expect(
      result.byTerminal
        .get(returns[1] as RbNode)
        ?.map((path) => path.map((c) => [c.sourceText, c.polarity])),
    ).toEqual([[["reply == :gone", "negative"]]]);
  });

  it("lowers case and when, with else as the default group", async () => {
    const { returns, result } = await pathsFor(
      [
        "def get",
        "  case kind",
        "  when 1",
        "    return 1",
        "  else",
        "    return 2",
        "  end",
        "end",
      ].join("\n"),
    );
    expect(returns).toHaveLength(2);
    expect(result.byTerminal.has(returns[0] as RbNode)).toBe(true);
    expect(result.byTerminal.has(returns[1] as RbNode)).toBe(true);
  });

  it("lowers a while loop", async () => {
    const { returns, result } = await pathsFor(
      [
        "def get",
        "  while more",
        "    return 1",
        "  end",
        "  return 2",
        "end",
      ].join("\n"),
    );
    expect(returns).toHaveLength(2);
    expect(result.byTerminal.has(returns[1] as RbNode)).toBe(true);
  });
  it("walks an explicit else arm", async () => {
    const { returns, result } = await pathsFor(
      [
        "def get",
        "  if missing",
        "    return 404",
        "  else",
        "    return 200",
        "  end",
        "end",
      ].join("\n"),
    );
    expect(returns).toHaveLength(2);
    expect(
      result.byTerminal
        .get(returns[1] as RbNode)?.[0]
        ?.map((c) => [c.sourceText, c.polarity]),
    ).toEqual([["missing", "negative"]]);
  });

  it("lowers unless as an if with the arms the other way around", async () => {
    const { returns, result } = await pathsFor(
      [
        "def get",
        "  unless ok",
        "    return 400",
        "  end",
        "  return 200",
        "end",
      ].join("\n"),
    );
    expect(returns).toHaveLength(2);
    expect(
      result.byTerminal
        .get(returns[0] as RbNode)?.[0]
        ?.map((c) => [c.sourceText, c.polarity]),
    ).toEqual([["ok", "negative"]]);
    expect(
      result.byTerminal
        .get(returns[1] as RbNode)?.[0]
        ?.map((c) => [c.sourceText, c.polarity]),
    ).toEqual([["ok", "positive"]]);
  });

  it("gates a statement an if modifier guards on the test as written", async () => {
    const { returns, result } = await pathsFor(
      ["def get", "  return 400 if missing", "  return 200", "end"].join("\n"),
    );
    expect(returns).toHaveLength(2);
    expect(
      result.byTerminal
        .get(returns[0] as RbNode)?.[0]
        ?.map((c) => [c.sourceText, c.polarity]),
    ).toEqual([["missing", "positive"]]);
    expect(
      result.byTerminal
        .get(returns[1] as RbNode)?.[0]
        ?.map((c) => [c.sourceText, c.polarity]),
    ).toEqual([["missing", "negative"]]);
  });

  /** The conditions on the paths to each `render`, `raise` and other `return` as it is written, and on the paths to the end of the body. */
  async function endingsOf(
    ...lines: string[]
  ): Promise<Record<string, string[]>> {
    const tree = await parseRuby(["def get", ...lines, "end"].join("\n"));
    return endingsIn(tree.rootNode.namedChildren[0] as RbNode);
  }

  /** The same, for `get` written in a class after `prelude`, lowered with the facts a run with these packs states. */
  async function endingsWithPacks(
    packs: readonly RubyPack[],
    prelude: readonly string[],
    ...lines: string[]
  ): Promise<Record<string, string[]>> {
    const source = [
      "class Orders",
      ...prelude,
      "def get",
      ...lines,
      "end",
      "end",
    ];
    const root = (await parseRuby(source.join("\n"))).rootNode;
    const facts = factsForFile({ file: "f.rb", root, packs });
    const get = root
      .descendantsOfType("method")
      .find((one) => field(one as RbNode, "name")?.text === "get");
    return endingsIn(get as RbNode, facts);
  }

  function endingsIn(
    method: RbNode,
    facts?: Database,
  ): Record<string, string[]> {
    const body = field(method, "body");
    const named = (name: string, node: RbNode): RbNode[] =>
      node.namedChildren.flatMap((child) => {
        if (child === null || CAPTURES.has(child.type)) {
          return [];
        }
        const own =
          child.type === name || field(child, "method")?.text === name;
        return [...(own ? [child] : []), ...named(name, child)];
      });
    const [renders, returns, raises] = ["render", "return", "raise"].map(
      (name) => named(name, body as RbNode),
    ) as [RbNode[], RbNode[], RbNode[]];
    const { statements, terminalsByStmt, terminalHome } = lowerRubyBody(
      body,
      [...renders, ...returns, ...raises],
      { responseCalls: renders, endings: true, facts },
    );
    const result = enumerateStructuredPaths({ statements, terminalsByStmt });
    const written = (path: { polarity: string; sourceText: string }[]) =>
      path
        .map((c) => (c.polarity === "positive" ? "" : "not ") + c.sourceText)
        .join(" and ");
    const responding = renders.map((node) => terminalHome.get(node));
    const apart = returns.filter(
      (node) => !responding.includes(terminalHome.get(node)),
    );
    return Object.fromEntries([
      ...[...renders, ...apart, ...raises].flatMap((node) => {
        const paths = result.byTerminal.get(node) ?? [];
        return paths.length === 0 ? [] : [[node.text, paths.map(written)]];
      }),
      ...(result.fallthrough.length === 0
        ? []
        : [["end", result.fallthrough.map(written)]]),
    ]);
  }

  it.each(["x = read or return render(1)", "x = (read || return(render(1)))"])(
    "reads the exit on the right of an or in %s",
    async (line) => {
      const left = line.includes("||") ? "read" : "x = read";
      expect(await endingsOf(`  ${line}`, "  render(2)")).toEqual({
        "render(1)": [`not ${left}`],
        "render(2)": [left],
      });
    },
  );

  it("reads a response or a raise on the right of an and or an or", async () => {
    expect(await endingsOf("  a and render(1)")).toEqual({
      "render(1)": ["a"],
      end: ["not a"],
    });
    expect(await endingsOf("  x = a || raise(Lost)", "  render(1)")).toEqual({
      "raise(Lost)": ["not a"],
      "render(1)": ["a"],
    });
    expect(await endingsOf("  find(a || b) && render(1)")).toEqual({
      "render(1)": ["find(a || b)"],
      end: ["not find(a || b)"],
    });
  });

  it("ends at the response that comes before an and", async () => {
    expect(
      await endingsOf("  render(1) and return if a", "  render(2)"),
    ).toEqual({ "render(1)": ["a"], "render(2)": ["not a"] });
  });

  it("reads the exits on the arms of a ternary, wherever its value goes", async () => {
    const arms = { "render(1)": ["a"], "render(2)": ["not a"] };
    expect(await endingsOf("  a ? render(1) : render(2)")).toEqual(arms);
    expect(await endingsOf("  return a ? render(1) : render(2)")).toEqual(arms);
    expect(await endingsOf("  x = (a ? render(1) : render(2))")).toEqual(arms);
    expect(
      await endingsOf("  log(a ? raise(Lost) : 1)", "  render(1)"),
    ).toEqual({ "raise(Lost)": ["a"], "render(1)": ["not a"] });
  });

  it.each(["return raise Lost", "x = raise Lost", "log(1, raise(Lost))"])(
    "ends at the exit inside %s",
    async (line) => {
      const raised = line.includes("(Lost)") ? "raise(Lost)" : "raise Lost";
      expect(await endingsOf(`  ${line} if a`, "  render(1)")).toEqual({
        [raised]: ["a"],
        "render(1)": ["not a"],
      });
    },
  );

  it("reads a begin whose value is assigned, returned or given to an operator", async () => {
    const begun = (first: string) => [
      `  ${first} begin`,
      "    read",
      "  rescue Lost",
      "    return render(1)",
      "  end",
      "  render(2)",
    ];
    const expected = { "render(1)": ["catch"], "render(2)": [""] };
    expect(await endingsOf(...begun("x ="))).toEqual(expected);
    expect(await endingsOf(...begun("x = y = 1 +"))).toEqual(expected);
    expect(await endingsOf(...begun("x ||="))).toEqual({
      "render(1)": ["not x and catch"],
      "render(2)": [""],
    });
    expect(
      await endingsOf(
        "  return begin",
        "    render(1)",
        "  rescue Lost",
        "    render(2)",
        "  end",
      ),
    ).toEqual({ "render(1)": [""], "render(2)": ["catch"] });
  });

  it("keeps a return apart from the response on one side of its value", async () => {
    expect(await endingsOf("  return a || render(1)")).toEqual({
      "render(1)": ["not a"],
      "return a || render(1)": ["a"],
    });
  });

  it("reads a branch in a test before the statement the test belongs to", async () => {
    expect(
      await endingsOf(
        "  if a",
        "    return",
        "  elsif (x = b or return render(1))",
        "    render(2)",
        "  end",
      ),
    ).toEqual({
      return: ["a"],
      "render(1)": ["not a and not x = b"],
      "render(2)": ["not a and x = b and (x = b or return render(1))"],
      end: ["not a and x = b and not (x = b or return render(1))"],
    });
    expect(
      await endingsOf(
        "  case (a or raise Lost)",
        "  when 1 then render(1)",
        "  end",
      ),
    ).toEqual({
      "raise Lost": ["not a"],
      "render(1)": ["a and (a or raise Lost) == 1"],
      end: ["a and not (a or raise Lost) == 1"],
    });
  });

  it("reads the block of a call inside an expression as the loop it is", async () => {
    expect(
      await endingsOf(
        "  x = items.map { |one| return render(1) if one }.compact",
        "  items.map { |one| next if one }",
        "  render(2)",
      ),
    ).toEqual({
      "render(1)": ["some iteration of: items.map and one"],
      "render(2)": ["not loop exited via return: items.map"],
    });
  });

  describe("a call that rescues what its block raises", () => {
    const TRANSACTIONS: RubyPack = {
      name: "transactions",
      protocol: "postgresql",
      discovery: [],
      suppressingCalls: [
        { method: "transaction", classes: ["ActiveRecord::Rollback"] },
      ],
    };
    const listed = (...lines: string[]) =>
      endingsWithPacks([TRANSACTIONS], [], ...lines);

    it("runs the code after the call whether the block raised or not", async () => {
      expect(
        await listed(
          "  Ledger.transaction do",
          "    raise ActiveRecord::Rollback if dry_run",
          "  end",
          "  render(1)",
        ),
      ).toEqual({
        "raise ActiveRecord::Rollback": ["dry_run"],
        "render(1)": ["not dry_run", "catch"],
      });
    });

    it("runs it after a block that raises on every path", async () => {
      expect(
        await listed(
          "  Ledger.transaction do",
          "    raise ActiveRecord::Rollback",
          "  end",
          "  render(1)",
        ),
      ).toEqual({
        "raise ActiveRecord::Rollback": [""],
        "render(1)": ["catch"],
      });
    });

    it("runs a block without a raise in it once, with one path to the code after", async () => {
      expect(
        await listed(
          "  Ledger.transaction do",
          "    return render(1) if done",
          "    settle",
          "  end",
          "  render(2)",
        ),
      ).toEqual({ "render(1)": ["done"], "render(2)": ["not done"] });
    });

    it("gives the code after the call no catch path when the block raises only a class the entry doesn't list", async () => {
      expect(
        await listed(
          "  Ledger.transaction do",
          "    raise KeyError if missing",
          "  end",
          "  render(1)",
        ),
      ).toEqual({
        "raise KeyError": ["missing"],
        "render(1)": ["not missing"],
      });
    });

    it("gives it a catch path when the block raises a class it can't read", async () => {
      expect(
        await listed(
          "  Ledger.transaction do",
          "    raise build_error if missing",
          "  end",
          "  render(1)",
        ),
      ).toEqual({
        "raise build_error": ["missing"],
        "render(1)": ["not missing", "catch"],
      });
    });

    it("gives it a catch path when the block raises again a Rollback its own rescue caught", async () => {
      expect(
        await listed(
          "  Ledger.transaction do",
          "    begin",
          "      settle",
          "    rescue ActiveRecord::Rollback",
          "      raise",
          "    end",
          "  end",
          "  render(1)",
        ),
      ).toEqual({ "render(1)": ["", "catch"] });
    });

    it("gives it no catch path when the block raises only through a project method", async () => {
      expect(
        await endingsWithPacks(
          [TRANSACTIONS],
          ["def settle", "  raise ActiveRecord::Rollback if dry_run", "end"],
          "  Ledger.transaction do",
          "    settle",
          "  end",
          "  render(1)",
        ),
      ).toEqual({ "render(1)": [""] });
    });

    it("reads suppress with two classes the same way", async () => {
      expect(
        await endingsWithPacks(
          [],
          [],
          "  suppress(IOError, KeyError) do",
          "    raise KeyError if missing",
          "  end",
          "  render(1)",
        ),
      ).toEqual({
        "raise KeyError": ["missing"],
        "render(1)": ["not missing", "catch"],
      });
    });

    it("keeps a block that ends its own run early as a loop inside the try", async () => {
      expect(
        await listed(
          "  Ledger.transaction do",
          "    next if done",
          "    raise ActiveRecord::Rollback",
          "  end",
          "  render(1)",
        ),
      ).toEqual({
        "raise ActiveRecord::Rollback": [
          "some iteration of: Ledger.transaction and not done",
        ],
        "render(1)": ["not loop exited via throw: Ledger.transaction", "catch"],
      });
    });

    it("reads the call as a loop when no pack lists it", async () => {
      expect(
        await endingsWithPacks(
          [],
          [],
          "  Ledger.transaction do",
          "    raise ActiveRecord::Rollback if dry_run",
          "  end",
          "  render(1)",
        ),
      ).toEqual({
        "raise ActiveRecord::Rollback": [
          "some iteration of: Ledger.transaction and dry_run",
        ],
        "render(1)": ["not loop exited via throw: Ledger.transaction"],
      });
    });

    it("reads a project method that runs its block in a transaction as a loop inside a try", async () => {
      expect(
        await endingsWithPacks(
          [TRANSACTIONS],
          ["def atomically", "  Ledger.transaction { yield }", "end"],
          "  atomically do",
          "    raise ActiveRecord::Rollback if dry_run",
          "  end",
          "  render(1)",
        ),
      ).toEqual({
        "raise ActiveRecord::Rollback": [
          "some iteration of: atomically and dry_run",
        ],
        "render(1)": ["not loop exited via throw: atomically", "catch"],
      });
    });

    it("reads a call that runs its block sometimes as a try under a test it can't read", async () => {
      const findOrCreate: RubyPack = {
        ...TRANSACTIONS,
        suppressingCalls: [
          {
            method: "find_or_create_by",
            classes: ["ActiveRecord::Rollback"],
            runsBlock: "sometimes",
          },
        ],
      };
      const ran = "Ledger.find_or_create_by(name: name) runs its block";
      expect(
        await endingsWithPacks(
          [findOrCreate],
          [],
          "  Ledger.find_or_create_by(name: name) do",
          "    return render(1) if full",
          "    raise ActiveRecord::Rollback if dry_run",
          "  end",
          "  render(2)",
        ),
      ).toEqual({
        "render(1)": [`${ran} and full`],
        "raise ActiveRecord::Rollback": [`${ran} and not full and dry_run`],
        "render(2)": [
          `${ran} and not full and not dry_run`,
          `${ran} and catch`,
          `not ${ran}`,
        ],
      });
    });
  });

  it("reads a statement a while modifier repeats as a loop", async () => {
    expect(await endingsOf("  render(1) while a", "  render(2)")).toEqual({
      "render(1)": ["some iteration of: a"],
      "render(2)": ["not loop exited via return: a"],
    });
    expect(
      await endingsOf("  begin", "    return if b", "  end until a"),
    ).toEqual({
      return: ["some iteration of: a and b"],
      end: ["not loop exited via return: a"],
    });
  });

  it("leaves an expression that can't leave the method as one step", async () => {
    expect(
      await endingsOf(
        "  x = a ? b : c",
        "  y = -> { return 1 } && d",
        "  render(1)",
      ),
    ).toEqual({ "render(1)": [""] });
  });

  it("gates a statement an unless modifier guards on the other side of the test", async () => {
    const { returns, result } = await pathsFor(
      ["def get", "  return 400 unless ok", "  return 200", "end"].join("\n"),
    );
    expect(returns).toHaveLength(2);
    expect(
      result.byTerminal
        .get(returns[0] as RbNode)?.[0]
        ?.map((c) => [c.sourceText, c.polarity]),
    ).toEqual([["ok", "negative"]]);
    expect(
      result.byTerminal
        .get(returns[1] as RbNode)?.[0]
        ?.map((c) => [c.sourceText, c.polarity]),
    ).toEqual([["ok", "positive"]]);
  });

  const FORMAT_SWITCH: RubyLoweringOptions = {
    formatSwitch: { name: "respond_to", matchesEvery: ["any", "all"] },
  };

  it("states the earlier format arms false on each later arm", async () => {
    expect(
      await returnsLoweredWith(FORMAT_SWITCH, [
        "  respond_to do |format|",
        "    format.html { return 1 }",
        "    format.json { return 2 }",
        "    format.xml { return 3 }",
        "  end",
      ]),
    ).toEqual({
      "return 1": ["format.html"],
      "return 2": ["not format.html and format.json"],
      "return 3": ["not format.html and not format.json and format.xml"],
    });
  });

  it("runs the catch-all arm after every named arm, wherever it's written", async () => {
    expect(
      await returnsLoweredWith(FORMAT_SWITCH, [
        "  respond_to do |format|",
        "    format.any { return 1 }",
        "    format.json { return 2 }",
        "  end",
      ]),
    ).toEqual({
      "return 1": ["not format.json"],
      "return 2": ["format.json"],
    });
  });

  it("runs a catch-all arm written by itself on every path", async () => {
    expect(
      await returnsLoweredWith(FORMAT_SWITCH, [
        "  respond_to do |format|",
        "    format.any { return 1 }",
        "  end",
      ]),
    ).toEqual({ "return 1": [""] });
  });

  it("reads a format.any that lists formats as an arm, one per call", async () => {
    expect(
      await returnsLoweredWith(FORMAT_SWITCH, [
        "  respond_to do |format|",
        "    format.any(:html, :atom) { return 1 }",
        "    format.any(:xml, :json) { return 2 }",
        "    format.any { return 3 }",
        "  end",
      ]),
    ).toEqual({
      "return 1": ["format.any(:html, :atom)"],
      "return 2": ["not format.any(:html, :atom) and format.any(:xml, :json)"],
      "return 3": [
        "not format.any(:html, :atom) and not format.any(:xml, :json)",
      ],
    });
  });

  it("reads format.all without formats as the catch-all, the way Rails aliases it", async () => {
    expect(
      await returnsLoweredWith(FORMAT_SWITCH, [
        "  respond_to do |format|",
        "    format.html { return 1 }",
        "    format.all { return 2 }",
        "  end",
      ]),
    ).toEqual({
      "return 1": ["format.html"],
      "return 2": ["not format.html"],
    });
  });

  it("reads a splatted format list as an arm, and empty parentheses as the catch-all", async () => {
    expect(
      await returnsLoweredWith(FORMAT_SWITCH, [
        "  respond_to do |format|",
        "    format.any(*supported_formats) { return 1 }",
        "    format.atom { return 2 }",
        "    format.any() { return 3 }",
        "  end",
      ]),
    ).toEqual({
      "return 1": ["format.any(*supported_formats)"],
      "return 2": ["not format.any(*supported_formats) and format.atom"],
      "return 3": ["not format.any(*supported_formats) and not format.atom"],
    });
  });
});
