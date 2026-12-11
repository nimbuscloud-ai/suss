// unreadSendSites.test.ts: a handler that says its response goes out
// somewhere else, and a response that is a property of a parameter.

import { SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { extractRawBranches } from "../assembly.js";
import { ResolutionStore } from "../facts/store.js";

import type {
  ParameterAddress,
  RawBranch,
  StatusWritePattern,
  TerminalPattern,
  UnreadSendPattern,
} from "@suss/extractor";
import type { FunctionRoot } from "../conditions.js";

const REPLY: ParameterAddress = { parameterPosition: 1 };
const RAW: ParameterAddress = {
  parameterPosition: 1,
  parameterProperty: "raw",
};

/** How the Fastify pack declares the reply, Node's response under it, and a returned value. */
const FASTIFY: TerminalPattern[] = [
  {
    kind: "response",
    match: {
      type: "parameterMethodCall",
      ...REPLY,
      methodChain: ["code", "send"],
    },
    extraction: {
      statusCode: { from: "argument", position: 0 },
      body: { from: "argument", position: 0 },
    },
  },
  {
    kind: "response",
    match: { type: "parameterMethodCall", ...REPLY, methodChain: ["send"] },
    extraction: {
      body: { from: "argument", position: 0 },
      defaultStatusCode: 200,
      sendsWrittenStatus: true,
    },
  },
  {
    kind: "response",
    match: { type: "parameterMethodCall", ...RAW, methodChain: ["end"] },
    extraction: {
      body: { from: "argument", position: 0 },
      defaultStatusCode: 200,
      sendsWrittenStatus: true,
    },
  },
  {
    kind: "response",
    match: { type: "returnStatement", excludeCallReturns: true },
    extraction: { defaultStatusCode: 200, sendsWrittenStatus: true },
  },
];

const STATUS_WRITES: StatusWritePattern[] = [
  { type: "parameterMethodCall", ...REPLY, method: "code", statusArgument: 0 },
  { type: "parameterPropertyWrite", ...RAW, property: "statusCode" },
];

const UNREAD_SENDS: UnreadSendPattern[] = [
  { match: { type: "parameterReturn", ...REPLY } },
  { match: { type: "parameterAwait", ...REPLY } },
  { match: { type: "parameterMethodCall", ...REPLY, method: "hijack" } },
  { match: { type: "parameterPropertyWrite", ...REPLY, property: "sent" } },
];

function branchesOf(source: string): RawBranch[] {
  const project = createTestProject();
  project.createSourceFile("/handler.ts", source);
  const handler = project
    .getSourceFiles()
    .flatMap((file) =>
      file.getDescendantsOfKind(SyntaxKind.FunctionDeclaration),
    )
    .find((fn) => fn.getName() === "handler") as FunctionRoot | undefined;
  if (handler === undefined) {
    throw new Error("the fixture needs a function named handler");
  }
  const store = new ResolutionStore();
  return extractRawBranches(
    handler,
    FASTIFY,
    [],
    [],
    undefined,
    store,
    undefined,
    undefined,
    (callee) => store.resolveCallable(callee),
    false,
    undefined,
    undefined,
    STATUS_WRITES,
    undefined,
    [],
    UNREAD_SENDS,
  ).branches;
}

function statusesOf(branches: RawBranch[]): unknown[] {
  return branches
    .filter(({ terminal }) => terminal.kind === "response")
    .map(({ terminal }) =>
      terminal.statusCode?.type === "literal"
        ? terminal.statusCode.value
        : terminal.statusCode !== null && "sourceText" in terminal.statusCode
          ? terminal.statusCode.sourceText
          : null,
    );
}

describe("a statement that says the reply goes out somewhere else", () => {
  it("adds nothing on a path that sent already, and the return isn't a 200", () => {
    const branches = branchesOf(`
      export async function handler(request: any, reply: any) {
        if (!request.user) {
          reply.code(401).send({ error: "auth" });
          return reply;
        }
        return { ok: true };
      }
    `);
    expect(statusesOf(branches)).toEqual([401, 200]);
  });

  it("leaves the response unread on a path that sent nothing, named after what it says", () => {
    expect(
      statusesOf(
        branchesOf(`
          export async function handler(request: any, reply: any) {
            return await reply;
          }
        `),
      ),
    ).toEqual(["reply"]);
    expect(
      statusesOf(
        branchesOf(`
          export async function handler(request: any, reply: any) {
            await reply;
          }
        `),
      ),
    ).toEqual(["await reply"]);
    expect(
      statusesOf(
        branchesOf(`
          export async function handler(request: any, reply: any) {
            reply.hijack();
            return;
          }
        `),
      ),
    ).toEqual(["reply.hijack()"]);
    expect(
      statusesOf(
        branchesOf(`
          export async function handler(request: any, reply: any) {
            reply.sent = true;
          }
        `),
      ),
    ).toEqual(["reply.sent = true"]);
  });

  it("names the response after a library call made before the return", () => {
    const branches = branchesOf(`
      import { render } from "some-renderer";
      export async function handler(request: any, reply: any) {
        render(request, reply);
        return reply;
      }
    `);
    expect(statusesOf(branches)).toEqual(["render(request, reply)"]);
  });

  it("leaves a return of the reply inside a callback to the callback", () => {
    const branches = branchesOf(`
      declare function later(run: () => unknown): void;
      export async function handler(request: any, reply: any) {
        later(() => {
          return reply;
        });
        return reply.send({ ok: true });
      }
    `);
    expect(statusesOf(branches)).toEqual([200]);
  });
});

describe("a response that is a property of a parameter", () => {
  it("sends through it, with the status written on either", () => {
    expect(
      statusesOf(
        branchesOf(`
          export async function handler(request: any, reply: any) {
            reply.code(201);
            reply.raw.end();
          }
        `),
      ),
    ).toEqual([201]);
    expect(
      statusesOf(
        branchesOf(`
          export async function handler(request: any, reply: any) {
            reply.raw.statusCode = 404;
            return reply.send({ error: "missing" });
          }
        `),
      ),
    ).toEqual([404]);
  });

  it("is read in a function the handler hands it, or hands the parameter it is under", () => {
    expect(
      statusesOf(
        branchesOf(`
          function made(res: any) {
            res.statusCode = 201;
            res.end("made");
          }
          export async function handler(request: any, reply: any) {
            made(reply.raw);
          }
        `),
      ),
    ).toEqual([201]);
    expect(
      statusesOf(
        branchesOf(`
          function done(r: any) {
            r.raw.end("done");
          }
          export async function handler(request: any, reply: any) {
            done(reply);
          }
        `),
      ),
    ).toEqual([200]);
  });
});
