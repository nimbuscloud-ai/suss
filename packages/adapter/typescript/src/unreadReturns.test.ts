/**
 * A pack's terminals only describe the return patterns it knows about.
 * When a function returns something none of them match, the summary has
 * to record the gap. Without one it looks like a function that does
 * nothing, rather than one nothing managed to read.
 */

import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { extractRawBranches } from "./assembly.js";
import { ResolutionStore } from "./facts/store.js";
import { findTerminals } from "./terminals/index.js";
import { unreadReturnsOf } from "./unreadReturns.js";
import { NO_BARRIERS } from "./walk/descent.js";

import type { TerminalPattern } from "@suss/extractor";
import type { FunctionRoot } from "./conditions.js";

const HTTP_TERMINALS: TerminalPattern[] = [
  {
    kind: "response",
    match: { type: "returnShape", requiredProperties: ["statusCode"] },
    extraction: {},
  },
];

const countUnread = (...args: Parameters<typeof unreadReturnsOf>): number =>
  unreadReturnsOf(...args).length;

function countIn(source: string, name: string): number {
  const project = createTestProject();
  const file = project.createSourceFile("/mod.ts", source);
  const decl = file.getVariableDeclarationOrThrow(name);
  const func = decl.getInitializerOrThrow() as unknown as FunctionRoot;
  return countUnread(func, findTerminals(func, HTTP_TERMINALS));
}

describe("a value reached through a wrapper", () => {
  const HELPER = `function respond(code: number) {
    return { statusCode: code, body: "" };
  }`;

  function readsFrom(source: string): { terminals: number; unread: number } {
    const project = createTestProject();
    const file = project.createSourceFile("/mod.ts", source);
    const func = file
      .getVariableDeclarationOrThrow("handler")
      .getInitializerOrThrow() as unknown as FunctionRoot;
    const terminals = findTerminals(func, HTTP_TERMINALS);
    return {
      terminals: terminals.length,
      unread: countUnread(func, terminals),
    };
  }

  it("reads a helper the handler awaited", () => {
    expect(
      readsFrom(`${HELPER}
       export const handler = async () => { return await respond(200); };`),
    ).toEqual({ terminals: 1, unread: 0 });
  });

  it("reads a helper the handler wrapped in parentheses", () => {
    expect(
      readsFrom(`${HELPER}
       export const handler = async () => { return (respond(200)); };`),
    ).toEqual({ terminals: 1, unread: 0 });
  });

  it("leaves a getter's return to the getter", () => {
    // The getter is its own scope, so its 500 is not a second outcome
    // of the handler around it.
    expect(
      readsFrom(`export const handler = async () => {
         return {
           statusCode: 200,
           get inner() { return { statusCode: 500 }; },
         };
       };`),
    ).toEqual({ terminals: 1, unread: 0 });
  });
});

describe("the returns no terminal describes", () => {
  it("counts a return the terminals do not describe", () => {
    expect(
      countIn(
        `export const handler = async () => {
           return { batchItemFailures: [] };
         };`,
        "handler",
      ),
    ).toBe(1);
  });

  it("counts nothing when a terminal claims the return", () => {
    expect(
      countIn(
        `export const handler = async () => {
           return { statusCode: 200, body: "" };
         };`,
        "handler",
      ),
    ).toBe(0);
  });

  it("counts each unmatched return separately", () => {
    expect(
      countIn(
        `export const handler = async (flag: boolean) => {
           if (flag) {
             return { batchItemFailures: [] };
           }
           return { ok: true };
         };`,
        "handler",
      ),
    ).toBe(2);
  });

  it("sees a ternary return as one return, claimed once", () => {
    expect(
      countIn(
        `export const handler = async (flag: boolean) => {
           return flag
             ? { statusCode: 200, body: "" }
             : { statusCode: 404, body: "" };
         };`,
        "handler",
      ),
    ).toBe(0);
  });

  it("sees through the parentheses a concise arrow needs", () => {
    expect(
      countIn(
        `export const handler = async () => ({ statusCode: 200, body: "" });`,
        "handler",
      ),
    ).toBe(0);
  });

  it("sees through parentheses around a returned value", () => {
    expect(
      countIn(
        `export const handler = async () => {
           return ({ statusCode: 200, body: "" });
         };`,
        "handler",
      ),
    ).toBe(0);
  });

  it("does not blame a return inside a getter on the function around it", () => {
    expect(
      countIn(
        `export const handler = async () => {
           return {
             statusCode: 200,
             get body() {
               return { somethingElse: true };
             },
           };
         };`,
        "handler",
      ),
    ).toBe(0);
  });

  it("leaves a bare return alone, since falling off the end covers it", () => {
    expect(
      countIn(
        `export const handler = async (flag: boolean) => {
           if (flag) {
             return;
           }
         };`,
        "handler",
      ),
    ).toBe(0);
  });

  it("does not count returns belonging to a nested function", () => {
    expect(
      countIn(
        `export const handler = async () => {
           const inner = () => {
             return { somethingElse: true };
           };
           return { statusCode: 200, body: inner() };
         };`,
        "handler",
      ),
    ).toBe(0);
  });
});

describe("the returns no terminal describes, for other terminals", () => {
  it("sees through an await around a returned call", () => {
    const project = createTestProject();
    const file = project.createSourceFile(
      "/mod.ts",
      `declare function json(body: unknown): { statusCode: number };
       export const handler = async () => {
         return await json({ a: 1 });
       };`,
    );
    const func = file
      .getVariableDeclarationOrThrow("handler")
      .getInitializerOrThrow() as unknown as FunctionRoot;

    const terminals: TerminalPattern[] = [
      {
        kind: "response",
        match: { type: "functionCall", functionName: "json" },
        extraction: {},
      },
    ];

    expect(countUnread(func, findTerminals(func, terminals))).toBe(0);
  });

  it("says nothing is unread when the whole function is the terminal", () => {
    const project = createTestProject();
    const file = project.createSourceFile(
      "/mod.tsx",
      "export const Card = () => <div />;",
    );
    const func = file
      .getVariableDeclarationOrThrow("Card")
      .getInitializerOrThrow() as unknown as FunctionRoot;

    const terminals: TerminalPattern[] = [
      { kind: "render", match: { type: "jsxReturn" }, extraction: {} },
    ];

    // A component that returns JSX with no return statement: the
    // terminal is anchored on the function itself.
    expect(countUnread(func, findTerminals(func, terminals))).toBe(0);
  });

  it.each([
    ["const res = json({}); res.set(1); return res;", 0],
    ["let res = json({}); if (flag) { res = json({ a: 1 }); } return res;", 0],
    ["const first = json({}); const res = first; return res;", 0],
    ["let res = json({}); if (flag) { res = other(); } return res;", 1],
    ["const res = json({}); return res.body;", 1],
    ["const res = other(); return res;", 1],
  ])("counts a response built before it is returned: %s", (body, unread) => {
    const project = createTestProject();
    const file = project.createSourceFile(
      "/mod.ts",
      `declare function json(body: unknown): any;
       declare function other(): any;
       export const handler = (flag: boolean) => { ${body} };`,
    );
    const func = file
      .getVariableDeclarationOrThrow("handler")
      .getInitializerOrThrow() as unknown as FunctionRoot;
    const terminals = findTerminals(func, [
      {
        kind: "response",
        match: { type: "functionCall", functionName: "json" },
        extraction: {},
      },
    ]);

    expect(
      countUnread(func, terminals, { resolution: new ResolutionStore() }),
    ).toBe(unread);
  });

  it.each([
    ["flag ? json({}) : other()", ["other()"]],
    ["flag ? other() : (await json({}))", ["other()"]],
    ["flag ? json({}) : more ? json({}) : other()", ["other()"]],
    ["flag ? json({}) : more ? other() : null", ["more ? other() : null"]],
    ["flag ? json({}) : json({})", []],
    ["flag ? other() : null", ["flag ? other() : null"]],
  ])("lists the arms of a choice that weren't read: %s", (value, unread) => {
    const project = createTestProject();
    const file = project.createSourceFile(
      "/mod.ts",
      `declare function json(body: unknown): any;
       declare function other(): any;
       export const handler = async (flag: boolean, more: boolean) => {
         return ${value};
       };`,
    );
    const func = file
      .getVariableDeclarationOrThrow("handler")
      .getInitializerOrThrow() as unknown as FunctionRoot;
    const terminals = findTerminals(func, [
      {
        kind: "response",
        match: { type: "functionCall", functionName: "json" },
        extraction: {},
      },
    ]);

    expect(
      unreadReturnsOf(func, terminals).map((one) => one.value.getText()),
    ).toEqual(unread);
  });
});

/** `c.json(body, status?)`, which responds once the handler returns it. */
const RETURNED_RESPONSE: TerminalPattern = {
  kind: "response",
  match: {
    type: "parameterMethodCall",
    parameterPosition: 0,
    methodChain: ["json"],
  },
  sentOnceReturned: true,
  extraction: {
    statusCode: { from: "argument", position: 1 },
    defaultStatusCode: 200,
  },
};

/** `res.json(body)`, which responds where it is written. */
const SENT_RESPONSE: TerminalPattern = {
  kind: "response",
  match: {
    type: "parameterMethodCall",
    parameterPosition: 0,
    methodChain: ["json"],
  },
  extraction: { defaultStatusCode: 200 },
};

const THROWN: TerminalPattern = {
  kind: "throw",
  match: { type: "throwExpression" },
  extraction: {},
};

const RENDERED: TerminalPattern = {
  kind: "render",
  match: { type: "jsxReturn" },
  extraction: {},
};

const JOB: TerminalPattern[] = [
  { kind: "return", match: { type: "returnShape" }, extraction: {} },
  { kind: "return", match: { type: "functionFallthrough" }, extraction: {} },
];

/** Each path as its ending, with a `?` when suss didn't read it, and the calls on it. */
function pathsOf(
  handler: string,
  patterns: TerminalPattern[],
  continuations: number[] = [],
): string[] {
  // Which calls a path makes is decided by line, so no two statements share one.
  const onLines = handler.replace(/(?<=[;{}]) /g, "\n");
  const file = createTestProject().createSourceFile(
    "/mod.ts",
    `declare function read(): any;
     declare function made(value?: unknown): any;
     function fail(res?: unknown): never { throw new Error("no"); }
     export const handler = ${onLines};`,
  );
  const func = file
    .getVariableDeclarationOrThrow("handler")
    .getInitializerOrThrow() as unknown as FunctionRoot;
  const { branches, unreadReturns } = extractRawBranches(
    func,
    patterns,
    [],
    [],
    NO_BARRIERS,
    new ResolutionStore(),
    undefined,
    undefined,
    undefined,
    false,
    undefined,
    undefined,
    [],
    undefined,
    continuations,
  );
  const paths = branches.map(({ terminal, effects }) => {
    const status = terminal.statusCode;
    const given =
      status?.type === "dynamic" ? status.sourceText : String(status?.value);
    const written =
      terminal.kind === "delegate" ? `to ${terminal.delegateTarget}` : given;
    const unread = terminal.unreadSend ?? terminal.statusDoubt !== undefined;
    const calls = effects.flatMap((one) =>
      one.type === "invocation" ? [one.callee] : [],
    );
    return `${terminal.kind} ${written}${unread ? " ?" : ""}: ${calls.join(", ")}`;
  });
  return [...paths, `${unreadReturns} unread`];
}

describe("the path to a return no terminal describes", () => {
  it.each([
    [
      "async (c: any) => { if (c.id) { return c.json({}, 400); } read(); return made(1); }",
      ["response 400: ", "response made(1) ?: read, made", "1 unread"],
    ],
    [
      "(c: any) => made(read())",
      ["response made(read()) ?: read, made", "1 unread"],
    ],
    [
      "(c: any) => { const found = read(); return found ? c.json(found) : made(); }",
      ["response 200: read", "response made() ?: read, made", "1 unread"],
    ],
    [
      "(c: any) => { try { return made(read()); } catch { return c.json({}, 502); } }",
      [
        "response 502: read, made",
        "response made(read()) ?: read, made",
        "1 unread",
      ],
    ],
  ])(
    "keeps its calls when the handler returns its response: %s",
    (handler, paths) => {
      expect(pathsOf(handler, [RETURNED_RESPONSE])).toEqual(paths);
    },
  );

  it.each([
    [
      "(res: any) => { read(); return made(1); }",
      ["response made(1) ?: read, made", "1 unread"],
    ],
    [
      "(res: any) => { read(); res.json({}); return true; }",
      ["response 200: read", "0 unread"],
    ],
    [
      "(res: any) => { if (read()) { res.json({}); } return made(1); }",
      ["response 200: read", "response made(1) ?: read, made", "1 unread"],
    ],
  ])(
    "ends only where nothing was sent when the handler sends its response: %s",
    (handler, paths) => {
      expect(pathsOf(handler, [SENT_RESPONSE])).toEqual(paths);
    },
  );

  it.each([
    [
      "(res: any, next: any) => { if (read()) { return next(made()); } res.json({}); return next(); }",
      ["response 200: read", "delegate to next: read, made, next", "1 unread"],
    ],
    [
      "(res: any, next: any) => { read(); return made(res, next); }",
      ["delegate to next ?: read, made", "1 unread"],
    ],
    [
      "(res: any, next: any) => { return made(read()).then(() => next()); }",
      ["delegate to next ?: read, made, next, made(read()).then", "1 unread"],
    ],
    [
      "(res: any, next: any) => { return made(1).then(() => { res.json({}); next(); }); }",
      ["response 200: made, made(1).then", "0 unread"],
    ],
  ])(
    "hands the request on when it returns a call with the continuation in it: %s",
    (handler, paths) => {
      expect(pathsOf(handler, [SENT_RESPONSE], [1])).toEqual(paths);
    },
  );

  it.each([
    ["(res: any) => { return fail(); }", ["throw undefined: fail"]],
    ["(res: any) => { return fail(res); }", ["throw undefined: fail"]],
    ["(res: any) => { fail(); return made(1); }", ["throw undefined: fail"]],
    [
      "(res: any) => { if (read()) { return fail(res); } return made(1); }",
      ["throw undefined: read, fail", "response made(1) ?: read, made"],
    ],
  ])(
    "ends in the throw at a call of a function that always throws: %s",
    (handler, paths) => {
      const unread = `${paths.length - 1} unread`;

      for (const response of [RETURNED_RESPONSE, SENT_RESPONSE]) {
        expect(pathsOf(handler, [response, THROWN])).toEqual([
          ...paths,
          unread,
        ]);
      }
    },
  );

  it("sends the response through the returned call when only its error is handed on", () => {
    expect(
      pathsOf(
        "(res: any, next: any) => { return res.sendFile(read(), (err: any) => { if (err) { next(err); } }); }",
        [SENT_RESPONSE],
        [1],
      ),
    ).toEqual([
      "response res.sendFile(read(), (err: any) => { if (err) { next(err); } }) ?: read, res.sendFile",
      "1 unread",
    ]);
  });

  it.each(["null", "undefined", "false", '"skipped"'])(
    "counts a value the source writes out as read: %s",
    (value) => {
      const paths = pathsOf(
        `(event: any) => { read(); if (event.id) { return ${value}; } return made(1); }`,
        [RENDERED],
      );

      expect(paths).toEqual([
        "return undefined: read",
        "return undefined ?: read, made",
        "1 unread",
      ]);
    },
  );

  it("gives the value to the caller when the unit may return any", () => {
    expect(
      pathsOf(
        "(event: any) => { if (event.id) { return { ok: true }; } read(); return made(1); }",
        JOB,
      ),
    ).toEqual([
      "return undefined: ",
      "return undefined ?: read, made",
      "1 unread",
    ]);
  });
});
