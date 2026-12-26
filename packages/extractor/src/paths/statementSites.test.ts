import { describe, expect, it } from "vitest";

import {
  enumerateWithCalls,
  keyedOnLowering,
  statementSites,
} from "./statementSites.js";

import type { StructuredStatement } from "./structuredStatement.js";

/** A parse-tree node as a tree-sitter adapter sees it: a fresh object each read, the same id. */
interface Node {
  id: number;
  line: number;
  parent: Node | null;
}

const node = (id: number, line: number, parent: Node | null = null): Node => ({
  id,
  line,
  parent,
});

const body = node(0, 1);

/**
 * A body of `try { if (a) { <first> } } finally { <cleanup> }`, with the
 * try on lines 4 to 9. Each statement is a terminal when the caller asks
 * about it.
 */
function lowerBody(first: Node, cleanup: Node) {
  return (statements: readonly Node[]) => {
    const asked = (id: number) => statements.filter((one) => one.id === id);
    const firstStatement: StructuredStatement<string> = {
      kind: "opaque",
      exitKind: null,
    };
    const cleanupStatement: StructuredStatement<string> = {
      kind: "opaque",
      exitKind: null,
    };
    const tried: StructuredStatement<string> = {
      kind: "try",
      tryBody: [
        {
          kind: "if",
          condition: { sourceText: "a", expression: "a" },
          thenBody: [firstStatement],
          elseBody: null,
          exitKind: null,
        },
      ],
      handlers: [],
      elseBody: null,
      finallyBody: [cleanupStatement],
      exitKind: null,
      lines: { start: 4, end: 9 },
    };
    return {
      statements: [tried],
      terminalsByStmt: new Map([
        [firstStatement, asked(first.id)],
        [cleanupStatement, asked(cleanup.id)],
      ]),
    };
  };
}

describe("statementSites", () => {
  const first = node(10, 5, body);
  const cleanup = node(30, 8, body);
  const sites = statementSites(
    [
      node(1, 5, first),
      node(2, 5, node(10, 5, body)),
      node(3, 8, cleanup),
      node(9, 2),
    ],
    {
      body,
      lower: lowerBody(first, cleanup),
      firstLine: (one) => one.line,
    },
  );

  it("asks about two calls in one statement through the same statement", () => {
    expect(sites.plainSiteOf(node(1, 5, first))).toEqual(
      sites.plainSiteOf(node(2, 5, first)),
    );
    expect(sites.plainSiteOf(node(2, 5, first)).preconditions).toMatchObject([
      { sourceText: "a", polarity: "positive" },
    ]);
  });

  it("puts the predicate a caller has for a guard on it, and none where the caller has none", () => {
    const predicate = {
      type: "opaque",
      sourceText: "a",
      reason: "complexExpression",
    } as const;
    const guardRead = (read: typeof predicate | null) =>
      sites.plainSiteOf(node(1, 5, first), () => read).preconditions?.[0]
        ?.structured;

    expect(guardRead(predicate)).toEqual(predicate);
    expect(guardRead(null)).toBeNull();
  });

  it("asks about a call through the innermost node around it that the lowering reads", () => {
    // `log() if a`: the lowering reads the call as the arm's statement,
    // and never takes the statement around it.
    const modifier = node(40, 3, body);
    const call = node(4, 3, modifier);
    const arm: StructuredStatement<string> = { kind: "opaque", exitKind: null };
    const guarded = statementSites([call], {
      body,
      lower: (asked) => ({
        statements: [
          {
            kind: "if",
            condition: { sourceText: "a", expression: "a" },
            thenBody: [arm],
            elseBody: null,
            exitKind: null,
          },
        ],
        terminalsByStmt: new Map([
          [arm, asked.filter((one) => one.id === call.id)],
        ]),
      }),
      firstLine: (one) => one.line,
    });

    expect(guarded.plainSiteOf(call).preconditions).toMatchObject([
      { sourceText: "a", polarity: "positive" },
    ]);
  });

  it("places a node written outside every statement by its own line, under no guards", () => {
    expect(sites.plainSiteOf(node(9, 2))).toEqual({
      line: 2,
      preconditions: [],
      cleansUpFrom: undefined,
    });
  });

  it("places a call in a cleanup body by its try, and reads the rest of the body all the same", () => {
    expect(sites.plainSiteOf(node(3, 8))).toEqual({
      line: 8,
      preconditions: [],
      cleansUpFrom: 4,
    });
    expect(sites.pathsTo(node(1, 5))).toEqual([
      [
        {
          sourceText: "a",
          polarity: "positive",
          source: "explicit",
          expression: "a",
        },
      ],
    ]);
  });
});

describe("enumerateWithCalls", () => {
  it("finds the paths to the caller's own terminals and to each call in one walk", () => {
    // `if (a) { <first> }` then `return`.
    const first = node(10, 5, body);
    const returned = node(20, 7, body);
    const firstStatement: StructuredStatement<string> = {
      kind: "opaque",
      exitKind: null,
    };
    const returnStatement: StructuredStatement<string> = {
      kind: "exit",
      exit: "return",
      exitKind: "return",
    };
    const enumerated = enumerateWithCalls({
      body,
      own: [returned],
      calls: [node(1, 5, first), node(9, 2)],
      lower: (asked) => ({
        statements: [
          {
            kind: "if",
            condition: { sourceText: "a", expression: "a" },
            thenBody: [firstStatement],
            elseBody: null,
            exitKind: null,
          },
          returnStatement,
        ],
        terminalsByStmt: new Map<StructuredStatement<string>, Node[]>([
          [firstStatement, asked.filter((one) => one.id === first.id)],
          [returnStatement, asked.filter((one) => one.id === returned.id)],
        ]),
      }),
      keepsArms: () => true,
    });

    expect(enumerated.keys).toEqual([first, undefined]);
    expect(enumerated.byTerminal.get(first)).toMatchObject([
      [{ sourceText: "a", polarity: "positive" }],
    ]);
    expect(enumerated.byTerminal.get(returned)).toHaveLength(2);
  });

  it("keys each mark on the statement the lowering took around it, and says which marks each path passed", () => {
    // `if (a) { <write>; <write> }` then `return`.
    const written = node(10, 5, body);
    const returned = node(20, 7, body);
    const writeStatement: StructuredStatement<string> = {
      kind: "opaque",
      exitKind: null,
    };
    const returnStatement: StructuredStatement<string> = {
      kind: "exit",
      exit: "return",
      exitKind: "return",
    };
    const enumerated = enumerateWithCalls({
      body,
      own: [returned],
      calls: [],
      marks: [node(1, 5, written), node(2, 5, written), node(9, 2)],
      lower: (asked) => ({
        statements: [
          {
            kind: "if",
            condition: { sourceText: "a", expression: "a" },
            thenBody: [writeStatement],
            elseBody: null,
            exitKind: null,
          },
          returnStatement,
        ],
        terminalsByStmt: new Map<StructuredStatement<string>, Node[]>([
          [writeStatement, asked.filter((one) => one.id === written.id)],
          [returnStatement, asked.filter((one) => one.id === returned.id)],
        ]),
      }),
    });

    expect(enumerated.markKeys).toEqual([written, written, undefined]);
    expect(enumerated.byTerminal.get(written)).toBeUndefined();
    expect(enumerated.marks.get(returned)).toEqual([[written], []]);
  });
});

describe("keyedOnLowering", () => {
  const opaque = (): StructuredStatement<string> => ({
    kind: "opaque",
    exitKind: null,
  });

  it("keys a node on the innermost node around it that the lowering took, and walks only those and the caller's own", () => {
    const call = node(1, 5);
    const statement = node(2, 5);
    const block = node(3, 4);
    const own = node(9, 8);
    const first = opaque();
    const second = opaque();
    const lowered = {
      statements: [first, second],
      terminalsByStmt: new Map([
        [first, [statement, block]],
        [second, [own]],
      ]),
    };

    const keyed = keyedOnLowering(lowered, [own], [[call, statement, block]]);

    expect(keyed.keys).toEqual([statement]);
    expect([...keyed.lowered.terminalsByStmt]).toEqual([
      [first, [statement]],
      [second, [own]],
    ]);
  });

  it("keys nothing for a node the lowering took nothing around", () => {
    const lowered = { statements: [], terminalsByStmt: new Map() };

    expect(
      keyedOnLowering(lowered, [], [[node(1, 5), node(2, 5)]]).keys,
    ).toEqual([undefined]);
  });
});
