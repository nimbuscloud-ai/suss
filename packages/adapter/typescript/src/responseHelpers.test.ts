// responseHelpers.test.ts: a handler that hands its response object to a
// function, of the project or of a library, wherever the call is written.

import { SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { extractRawBranches } from "./assembly.js";
import { ResolutionStore } from "./facts/store.js";
import { extractInvocationEffects } from "./resolve/invocationEffects.js";
import { responseHelperCalls } from "./responseHelpers.js";
import { withDefinitions } from "./shapes/definitions.js";

import type {
  RawBranch,
  StatusWritePattern,
  TerminalPattern,
} from "@suss/extractor";
import type { FunctionRoot } from "./conditions.js";

/** How the Express pack declares `res.status(n).json(body)`, `res.json(body)` and the two pipes. */
const EXPRESS: TerminalPattern[] = [
  {
    kind: "response",
    match: {
      type: "parameterMethodCall",
      parameterPosition: 1,
      methodChain: ["status", "json"],
    },
    extraction: {
      statusCode: { from: "argument", position: 0 },
      body: { from: "argument", position: 0 },
    },
  },
  {
    kind: "response",
    match: {
      type: "parameterMethodCall",
      parameterPosition: 1,
      methodChain: ["json"],
    },
    extraction: {
      body: { from: "argument", position: 0 },
      defaultStatusCode: 200,
      sendsWrittenStatus: true,
    },
  },
  {
    kind: "response",
    match: {
      type: "parameterArgumentCall",
      parameterPosition: 1,
      callee: {
        functionName: "pipeline",
        requiresImport: ["node:stream", "stream"],
      },
    },
    extraction: { defaultStatusCode: 200, sendsWrittenStatus: true },
  },
  {
    kind: "response",
    match: {
      type: "parameterArgumentCall",
      parameterPosition: 1,
      callee: { methodName: "pipe" },
    },
    extraction: { defaultStatusCode: 200, sendsWrittenStatus: true },
  },
];

const STATUS_WRITES: StatusWritePattern[] = [
  {
    type: "parameterMethodCall",
    parameterPosition: 1,
    method: "status",
    statusArgument: 0,
  },
];

interface Reading {
  /** `next` at position 2 is the continuation. */
  continuation?: boolean;
  /** The function to read, `handler` when unset. */
  name?: string;
  /** Terminals the unit has besides Express's. */
  patterns?: TerminalPattern[];
}

function functionNamed(source: string, name: string): FunctionRoot {
  const project = createTestProject();
  project.createSourceFile("/handler.ts", source);
  const found = project
    .getSourceFiles()
    .flatMap((file) =>
      file.getDescendantsOfKind(SyntaxKind.FunctionDeclaration),
    )
    .find((fn) => fn.getName() === name) as FunctionRoot | undefined;
  if (found === undefined) {
    throw new Error(`the fixture needs a function named ${name}`);
  }
  return found;
}

/** The branches of one function in the source, read with Express's patterns. */
function branchesOf(source: string, reading: Reading = {}): RawBranch[] {
  return structureOf(source, reading).branches;
}

function structureOf(
  source: string,
  { continuation = false, name = "handler", patterns = [] }: Reading = {},
): ReturnType<typeof extractRawBranches> {
  const handler = functionNamed(source, name);
  const store = new ResolutionStore();
  return extractRawBranches(
    handler,
    [...EXPRESS, ...patterns],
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
    continuation ? [2] : [],
  );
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

function statusesWithTests(branches: RawBranch[]): unknown[][] {
  return branches.map((branch) => [
    statusesOf([branch])[0],
    branch.conditions.map(
      ({ polarity, sourceText }) =>
        `${polarity === "negative" ? "!" : ""}${sourceText}`,
    ),
  ]);
}

describe("a project function the handler hands its response object to", () => {
  it("ends the handler at the call on the paths where the function sends", () => {
    const branches = branchesOf(`
      function sendError(res: any, status: number, message: string) {
        res.status(status).json({ error: message });
      }
      export function handler(req: any, res: any) {
        if (!req.query.id) {
          sendError(res, 400, "missing");
          return;
        }
        res.json({ id: req.query.id });
      }
    `);
    expect(statusesOf(branches)).toEqual([400, 200]);
  });

  it("sends the status this call passed to a write in the function, whatever other calls pass", () => {
    const source = `
      function sendWith(res: any, code: number, body: unknown) {
        res.status(code);
        res.json(body);
      }
      export function created(req: any, res: any) {
        sendWith(res, 201, { made: true });
      }
      export function failed(req: any, res: any) {
        sendWith(res, 500, { failed: true });
      }
      export function chosen(req: any, res: any) {
        sendWith(res, Number(req.query.code), {});
      }
    `;
    expect(statusesOf(branchesOf(source, { name: "created" }))).toEqual([201]);
    expect(statusesOf(branchesOf(source, { name: "failed" }))).toEqual([500]);
    expect(statusesOf(branchesOf(source, { name: "chosen" }))).toEqual([
      "Number(req.query.code)",
    ]);
  });

  it("goes on past a function that only sets a header", () => {
    const branches = branchesOf(`
      function tag(res: any) {
        res.set("x-tag", "1");
      }
      export function handler(req: any, res: any) {
        tag(res);
        res.json({ ok: true });
      }
    `);
    expect(statusesOf(branches)).toEqual([200]);
  });

  it("follows a function that hands the response on to another one", () => {
    const branches = branchesOf(`
      function notFound(res: any) {
        res.status(404).json({ error: "missing" });
      }
      function respond(res: any) {
        notFound(res);
      }
      export function handler(req: any, res: any) {
        respond(res);
      }
    `);
    expect(statusesOf(branches)).toEqual([404]);
  });

  it("leaves the response unread on a path that calls back into a function being read", () => {
    const branches = branchesOf(`
      function attempt(res: any, left: number) {
        if (left > 0) {
          again(res, left);
          return;
        }
        res.status(503).json({ error: "busy" });
      }
      function again(res: any, left: number) {
        attempt(res, left - 1);
      }
      export function handler(req: any, res: any) {
        attempt(res, Number(req.query.tries));
      }
    `);
    expect(statusesOf(branches)).toEqual([
      503,
      "attempt(res, Number(req.query.tries))",
    ]);
  });

  it("leaves the response unread past four functions deep, named after the handler's call", () => {
    const branches = branchesOf(`
      function fifth(res: any) { res.status(418).json({}); }
      function fourth(res: any) { fifth(res); }
      function third(res: any) { fourth(res); }
      function second(res: any) { third(res); }
      function first(res: any) { second(res); }
      export function handler(req: any, res: any) {
        first(res);
      }
    `);
    expect(statusesOf(branches)).toEqual(["first(res)"]);
  });

  it("names the unread response after the project function whose library call took the response", () => {
    const branches = branchesOf(`
      import { render } from "some-renderer";
      function page(res: any) {
        render("home", res);
      }
      export function handler(req: any, res: any) {
        page(res);
      }
    `);
    expect(statusesOf(branches)).toEqual(["page(res)"]);
  });

  it("leaves the response unread at a function the handler was given, unless it's the continuation", () => {
    const source = `
      export function handler(req: any, res: any, send: (res: any) => void) {
        send(res);
      }
    `;
    expect(statusesOf(branchesOf(source))).toEqual(["send(res)"]);
    expect(statusesOf(branchesOf(source, { continuation: true }))).toEqual([]);
  });

  it("leaves the response unread when the function hands it to a function it was given", () => {
    const source = `
      function finish(res: any, done: (res: any) => void) {
        done(res);
      }
      export function created(req: any, res: any) {
        finish(res, (r) => r.status(201).json({}));
      }
      export function failed(req: any, res: any) {
        finish(res, (r) => r.status(500).json({}));
      }
    `;
    expect(statusesOf(branchesOf(source, { name: "created" }))).toEqual([
      "finish(res, (r) => r.status(201).json({}))",
    ]);
    expect(statusesOf(branchesOf(source, { name: "failed" }))).toEqual([
      "finish(res, (r) => r.status(500).json({}))",
    ]);
  });

  it("leaves a wrapper's call to the handler it wraps to composition", () => {
    const source = `
      export function wrap(fn: (req: any, res: any) => void) {
        function handler(req: any, res: any) {
          fn(req, res);
        }
        return handler;
      }
    `;
    const wrapped: TerminalPattern = {
      kind: "delegate",
      match: {
        type: "parameterCall",
        parameterPosition: 0,
        ofEnclosingFunction: true,
      },
      extraction: {},
    };
    expect(statusesOf(branchesOf(source, { patterns: [wrapped] }))).toEqual([]);
    expect(statusesOf(branchesOf(source))).toEqual(["fn(req, res)"]);
  });

  it("doesn't run a function called in a catch that returns on the paths past the try", () => {
    const branches = branchesOf(`
      declare function decorate(res: any): void;
      declare const store: { load(id: string): Promise<any> };
      function sendFailure(res: any, error: any) {
        if (error.code === 404) {
          decorate(res);
          return;
        }
        res.status(500).json({ error: error.message });
      }
      export async function handler(req: any, res: any) {
        let item;
        try {
          item = await store.load(req.query.id);
        } catch (error) {
          return sendFailure(res, error);
        }
        if (item.hidden) {
          return;
        }
        res.json(item);
      }
    `);
    expect(statusesWithTests(branches)).toEqual([
      [500, ["catch", "!error.code === 404"]],
      [200, ["!item.hidden"]],
      ["sendFailure(res, error)", ["catch", "error.code === 404"]],
    ]);
  });

  it("lists once the sends in two catches of a function, which read the same in the handler", () => {
    const branches = branchesOf(`
      declare const worker: { prepare(body: any): Promise<any>; translate(value: any): any };
      function respondWithError(res: any, message: string) {
        res.status(500).json({ error: message });
      }
      async function handle(req: any, res: any) {
        let first;
        try {
          first = await worker.prepare(req.body);
        } catch (error) {
          respondWithError(res, String(error));
          return;
        }
        let second;
        try {
          second = worker.translate(first);
        } catch (error) {
          respondWithError(res, String(error));
          return;
        }
        res.json(second);
      }
      export async function handler(req: any, res: any) {
        await handle(req, res);
      }
    `);
    expect(statusesWithTests(branches)).toEqual([
      [500, ["catch"]],
      [200, []],
    ]);
  });

  it("keeps a send in one catch on the path where a function called in another catch didn't run", () => {
    const branches = branchesOf(`
      declare function loadA(): Promise<object>;
      declare function loadB(): Promise<object>;
      function sendFailure(res: any, error: unknown) {
        res.status(500).json({ error: String(error) });
      }
      export async function handler(req: any, res: any) {
        let a: object | null = null;
        try {
          a = await loadA();
        } catch (e) {
          sendFailure(res, e);
        }
        try {
          await loadB();
        } catch (e) {
          res.status(503).json({});
          return;
        }
        if (res.headersSent) {
          return;
        }
        res.json({ a });
      }
    `);
    expect(statusesWithTests(branches)).toEqual([
      [500, ["catch"]],
      [503, ["catch", "!catch"]],
      [200, ["!res.headersSent", "!catch"]],
    ]);
  });

  it("keeps a send in a loop that also hands the response to a function", () => {
    const branches = branchesOf(`
      declare function valid(item: unknown): boolean;
      function sendError(res: any, status: number, message: string) {
        res.status(status).json({ error: message });
      }
      export function handler(req: any, res: any) {
        for (const item of req.body.items) {
          if (!item.id) {
            res.status(400).json({ error: "id" });
            return;
          }
          if (!valid(item)) {
            sendError(res, 422, "bad");
            return;
          }
        }
        res.json({ ok: true });
      }
    `);
    expect(statusesOf(branches)).toEqual([422, 400, 200]);
  });

  it("goes on once past each call to a function that returns two ways the handler can't tell apart", () => {
    const names = "abcdefghijkl".split("");
    const branches = branchesOf(`
      function requireParam(res: any, value: unknown, name: string): string | null {
        if (value === undefined) {
          res.status(400).json({ error: name });
          return null;
        }
        if (typeof value !== "string") {
          return String(value);
        }
        return value;
      }
      export function handler(req: any, res: any) {
        ${names
          .map(
            (name) => `
        const ${name} = requireParam(res, req.query.${name}, "${name}");
        if (${name} === null) {
          return;
        }`,
          )
          .join("")}
        res.json({ ${names.join(", ")} });
      }
    `);
    expect(statusesOf(branches)).toEqual([...names.map(() => 400), 200]);
  });

  it("leaves the response unread at a function that sends on some paths, past the paths a caller takes on", () => {
    const kinds = Array.from({ length: 17 }, (_, at) => `k${at}`);
    const branches = branchesOf(`
      function pick(res: any, kind: string) {
        if (!kind) {
          res.status(400).json({});
          return 0;
        }
        ${kinds.map((kind, at) => `if (kind === "${kind}") { return ${at}; }`).join("\n")}
        return -1;
      }
      export function handler(req: any, res: any) {
        pick(res, req.query.kind);
      }
    `);
    expect(statusesOf(branches)).toEqual(["pick(res, req.query.kind)"]);
  });

  it("reads a function once for the calls in a handler that pass it the same", () => {
    const handler = functionNamed(
      `
      function sendError(res: any, status: number) {
        res.status(status).json({});
      }
      export function handler(req: any, res: any) {
        if (req.query.a) {
          sendError(res, 400);
          return;
        }
        if (req.query.b) {
          sendError(res, 400);
          return;
        }
        sendError(res, 404);
      }
    `,
      "handler",
    );
    const store = new ResolutionStore();
    const passed: string[] = [];
    responseHelperCalls(handler, extractInvocationEffects(handler), new Set(), {
      patterns: EXPRESS,
      statusWrites: STATUS_WRITES,
      resolveCallee: (callee) => store.resolveCallable(callee),
      within: undefined,
      continuations: [],
      readHelper: (_helper, _patterns, _writes, call) => {
        passed.push(
          [...call.substitutions.byParameter.values()]
            .map((v) => v.getText())
            .join(", "),
        );
        return { branches: [], unfollowed: [] };
      },
      siteOf: (invocation) => ({ line: invocation.line }),
    });
    expect(passed).toEqual(["res, 400", "res, 404"]);
  });
});

describe("a response handed to a library suss can't follow", () => {
  it("is unread on a path that ends without a send, named after the call", () => {
    const branches = branchesOf(`
      import { render } from "some-renderer";
      export function handler(req: any, res: any) {
        if (!req.query.id) {
          res.status(400).json({ error: "missing" });
          return;
        }
        render(req.query.id, res);
      }
    `);
    expect(statusesOf(branches)).toEqual([400, "render(req.query.id, res)"]);
  });

  it("is unread at a return after the call", () => {
    const branches = branchesOf(`
      import { render } from "some-renderer";
      export function handler(req: any, res: any) {
        render("home", res);
        return;
      }
    `);
    expect(statusesOf(branches)).toEqual(['render("home", res)']);
  });

  it("writes a call over several lines as its callee", () => {
    const branches = branchesOf(`
      import { render } from "some-renderer";
      export function handler(req: any, res: any) {
        render(
          "home",
          res,
        );
      }
    `);
    expect(statusesOf(branches)).toEqual(["render(...)"]);
  });

  it("isn't added on a path that sends after the call", () => {
    const branches = branchesOf(`
      import { log } from "some-logger";
      export function handler(req: any, res: any) {
        log(req, res);
        res.json({ ok: true });
      }
    `);
    expect(statusesOf(branches)).toEqual([200]);
  });

  it("is added only where a send under a test didn't run", () => {
    const branches = branchesOf(`
      import { log } from "some-logger";
      export function handler(req: any, res: any) {
        log(req, res);
        if (req.query.ok) {
          res.json({ ok: true });
        }
      }
    `);
    expect(statusesOf(branches)).toEqual([200, "log(req, res)"]);
  });

  it("isn't added on a path that calls the continuation", () => {
    const source = `
      import { log } from "some-logger";
      export function handler(req: any, res: any, next: () => void) {
        log(req, res);
        next();
      }
    `;
    expect(statusesOf(branchesOf(source, { continuation: true }))).toEqual([]);
    expect(statusesOf(branchesOf(source))).toEqual(["log(req, res)"]);
  });

  it("isn't added on a path that hands the continuation to a call", () => {
    const branches = branchesOf(
      `
      import { authenticate } from "some-auth";
      export function handler(req: any, res: any, next: () => void) {
        authenticate("local")(req, res, next);
      }
    `,
      { continuation: true },
    );
    expect(statusesOf(branches)).toEqual([]);
  });
});

describe("a stream piped into the response", () => {
  it("sends a body suss didn't read, through pipeline from Node's stream module", () => {
    const branches = branchesOf(`
      import { pipeline } from "stream/promises";
      import { createReadStream } from "fs";
      export async function handler(req: any, res: any) {
        await pipeline(createReadStream("a"), res);
      }
    `);
    expect(statusesOf(branches)).toEqual([200]);
    expect(branches[0]?.terminal.body).toEqual({
      typeText: null,
      shape: { type: "unknown" },
    });
  });

  it("reads pipeline through the name its module was imported as", () => {
    const branches = branchesOf(`
      import * as stream from "node:stream";
      export function handler(req: any, res: any, source: any) {
        stream.pipeline(source, res, () => {});
      }
    `);
    expect(statusesOf(branches)).toEqual([200]);
  });

  it("sends the status written before a pipe", () => {
    const branches = branchesOf(`
      export function handler(req: any, res: any, source: any) {
        res.status(206);
        source.pipe(res);
      }
    `);
    expect(statusesOf(branches)).toEqual([206]);
  });

  it("leaves a pipeline from another package unread", () => {
    const branches = branchesOf(`
      import { pipeline } from "stream-json";
      export function handler(req: any, res: any, source: any) {
        pipeline(source, res);
      }
    `);
    expect(statusesOf(branches)).toEqual(["pipeline(source, res)"]);
  });

  it("reads a project class's own pipe method as a function the response is handed to", () => {
    const branches = branchesOf(`
      class Archive {
        pipe(res: any) {
          res.status(202).json({ queued: true });
        }
      }
      export function handler(req: any, res: any) {
        new Archive().pipe(res);
      }
    `);
    expect(statusesOf(branches)).toEqual([202]);
  });
});

describe("a function that hands the response on to another", () => {
  it("sends what the inner function sends once, and goes on in the handler where neither sends", () => {
    const branches = branchesOf(`
      function sendMissing(res: any) {
        res.status(404).json({ error: "missing" });
      }
      function check(res: any, id: any) {
        if (!id) {
          sendMissing(res);
        }
      }
      export function handler(req: any, res: any) {
        check(res, req.query.id);
        res.json({ ok: true });
      }
    `);
    expect(statusesOf(branches)).toEqual([404, 200]);
    expect(branches.map(({ isDefault }) => isDefault)).toEqual([false, true]);
  });
});

describe("a response handed to a function inside an object", () => {
  it.each([
    ["shorthand", "{ res, code: 1 }"],
    ["a property set to it", "{ res: res, code: 1 }"],
    ["a property after a spread", "{ ...extra, res }"],
  ])(
    "reads the function when the call passes the response as %s",
    (_form, passed) => {
      const branches = branchesOf(`
      const extra = { code: 1 };
      function sendMissing({ res }: any) {
        res.status(404).json({ error: "missing" });
      }
      export function handler(req: any, res: any) {
        sendMissing(${passed});
      }
    `);
      expect(statusesOf(branches)).toEqual([404]);
    },
  );

  it("reads the function under the name the call gives the response", () => {
    const branches = branchesOf(`
      function sendMissing({ out }: any) {
        out.status(404).json({ error: "missing" });
      }
      export function handler(req: any, res: any) {
        sendMissing({ out: res });
      }
    `);
    expect(statusesOf(branches)).toEqual([404]);
  });

  it.each([
    ["renames it", "{ res: out }: any", "out"],
    ["keeps the rest", "{ res, ...rest }: any", "res"],
    ["takes the whole object", "options: any", "options.res"],
  ])(
    "reads the response in a function that %s",
    (_form, parameter, response) => {
      const branches = branchesOf(`
      function sendMissing(${parameter}) {
        ${response}.status(404).json({ error: "missing" });
      }
      export function handler(req: any, res: any) {
        sendMissing({ res, code: 1 });
      }
    `);
      expect(statusesOf(branches)).toEqual([404]);
    },
  );

  it("reads no response where a spread written after the property can replace it", () => {
    const branches = branchesOf(`
      declare const extra: { res?: unknown };
      function sendMissing({ res }: any) {
        res.status(404).json({ error: "missing" });
      }
      export function handler(req: any, res: any) {
        sendMissing({ res, ...extra });
        res.json({ ok: true });
      }
    `);
    expect(statusesOf(branches)).toEqual([200]);
  });
});

describe("a test in the function that the call's arguments settle", () => {
  it.each([
    ["!== undefined", "if (code !== undefined) { res.status(code); }"],
    ["!= null", "if (code != null) { res.status(code); }"],
  ])(
    "leaves out the path past `code %s` that a number can't take",
    (_form, write) => {
      const branches = branchesOf(`
      function sendWith(res: any, code?: number) {
        ${write}
        res.json({});
      }
      export function handler(req: any, res: any) {
        sendWith(res, 204);
      }
    `);
      expect(statusesOf(branches)).toEqual([204]);
    },
  );

  it.each([
    ["=== undefined", "code === undefined"],
    ["== null", "code == null"],
  ])(
    "leaves out the send under `code %s` when the call passes a number",
    (_form, test) => {
      const branches = branchesOf(`
      function sendWith(res: any, code?: number) {
        if (${test}) {
          res.status(500).json({});
          return;
        }
        res.status(code).json({});
      }
      export function handler(req: any, res: any) {
        sendWith(res, 204);
      }
    `);
      expect(statusesOf(branches)).toEqual([204]);
    },
  );

  it("reads an object or an array the call passes as neither undefined nor null", () => {
    const source = `
      function sendBody(res: any, body?: unknown) {
        if (body == null) {
          res.status(400).json({});
          return;
        }
        res.json(body);
      }
      export function record(req: any, res: any) {
        sendBody(res, { ok: true });
      }
      export function list(req: any, res: any) {
        sendBody(res, [1]);
      }
    `;
    expect(statusesOf(branchesOf(source, { name: "record" }))).toEqual([200]);
    expect(statusesOf(branchesOf(source, { name: "list" }))).toEqual([200]);
  });

  it.each([
    ['typeof body === "string"', { ok: true }, [202]],
    ['typeof body === "string"', "ok", [201]],
    ['"string" !== typeof body', { ok: true }, [201]],
  ])("reads `%s` from what the call passes", (test, passed, statuses) => {
    const branches = branchesOf(`
      function sendBody(res: any, body: unknown) {
        if (${test}) {
          res.status(201).json({});
        } else {
          res.status(202).json({});
        }
      }
      export function handler(req: any, res: any) {
        sendBody(res, ${JSON.stringify(passed)});
      }
    `);
    expect(statusesOf(branches)).toEqual(statuses);
  });

  it("reads an object literal as no instance of a class other than Object", () => {
    const source = (className: string) => `
      class Stream {}
      function sendBody(res: any, body: unknown) {
        if (body instanceof ${className}) {
          res.status(206).json({});
          return;
        }
        res.json(body);
      }
      export function handler(req: any, res: any) {
        sendBody(res, { ok: true });
      }
    `;
    expect(statusesOf(branchesOf(source("Stream")))).toEqual([200]);
    expect(statusesOf(branchesOf(source("Object")))).toEqual([206, 200]);
  });

  it("leaves a test on a callback's parameter alone where it has the name of one of the function's own", () => {
    const branches = branchesOf(`
      import { readFile } from "node:fs";
      function readAndSend(res: any, data?: string) {
        if (data !== undefined) {
          res.json(data);
          return;
        }
        readFile("x", "utf8", (err: unknown, data?: string) => {
          if (data === undefined) {
            res.status(500).json({ error: "read" });
            return;
          }
          res.status(201).json(data);
        });
      }
      export function handler(req: any, res: any) {
        readAndSend(res, undefined);
      }
    `);
    expect(statusesOf(branches)).toEqual([500, 201]);
    const onData = branches
      .flatMap(({ conditions }) => conditions)
      .filter(({ sourceText }) => sourceText.includes("data"));
    expect(onData.length).toBeGreaterThan(0);
    expect(onData.map(({ structured }) => structured)).toEqual(
      onData.map(() => null),
    );
  });

  it("goes on once past each call to a function that sends on one path and returns on two", () => {
    const names = Array.from({ length: 12 }, (_, at) => `v${at}`);
    const branches = branchesOf(`
      function parseNumber(res: any, raw: unknown, fallback: number): number | null {
        if (raw === undefined) {
          return fallback;
        }
        const n = Number(raw);
        if (Number.isNaN(n)) {
          res.status(400).json({ error: "not a number" });
          return null;
        }
        return n;
      }
      export function handler(req: any, res: any) {
        ${names.map((name) => `const ${name} = parseNumber(res, req.query.${name}, 1);\nif (${name} === null) { return; }`).join("\n")}
        res.json({ ok: true });
      }
    `);
    expect(statusesOf(branches)).toEqual([...names.map(() => 400), 200]);
  });

  it("lists no send past a function that always sends, after more guarded calls than the split lists", () => {
    const fields = ["a", "b", "c", "d", "e", "f"];
    const branches = branchesOf(`
      function requireField(res: any, value: unknown, name: string): boolean {
        if (value === undefined) {
          res.status(400).json({ error: name });
          return false;
        }
        return true;
      }
      function sendDone(res: any) {
        res.status(201).json({ done: true });
      }
      export function handler(req: any, res: any) {
        ${fields.map((field) => `if (req.query.${field}) { requireField(res, req.query.x, "${field}"); }`).join("\n")}
        sendDone(res);
        if (res.headersSent) { return; }
        res.status(202).json({ never: true });
      }
    `);
    expect(statusesOf(branches)).toContain(201);
    expect(statusesOf(branches)).not.toContain(202);
  });

  it("reads a status a callback passes under its own parameter's name as the callback's", () => {
    const branches = branchesOf(`
      declare function withCode(run: (code: number) => void): void;
      function respond(res: any, code: number) {
        withCode((code: number) => {
          res.status(code).json({ ok: true });
        });
      }
      export function handler(req: any, res: any) {
        respond(res, 201);
      }
    `);
    expect(statusesOf(branches)).toEqual(["code"]);
  });

  it("passes a callback's own parameter on to the next function as the callback's", () => {
    const branches = branchesOf(`
      declare function withCode(run: (code: number) => void): void;
      function send(res: any, code: number) {
        res.status(code).json({ ok: true });
      }
      function respond(res: any, code: number) {
        withCode((code: number) => send(res, code));
      }
      export function handler(req: any, res: any) {
        respond(res, 201);
      }
    `);
    expect(statusesOf(branches)).not.toContain(201);
  });

  it("reads a function again for a call that passes a name written alike but declared elsewhere", () => {
    const branches = branchesOf(`
      function send(res: any, code: number) {
        res.status(code).json({ ok: true });
      }
      export function handler(req: any, res: any) {
        if (req.query.a) {
          const code = 400;
          send(res, code);
          return;
        }
        const code = 404;
        send(res, code);
      }
    `);
    expect(statusesOf(branches)).toEqual([400, 404]);
  });

  it("tests a name the function destructures out of its parameter with what the call passed", () => {
    const branches = branchesOf(`
      function reply(res: any, { strict }: { strict?: boolean }) {
        if (strict === undefined) {
          res.status(400).json({ error: "strict" });
          return;
        }
        res.status(200).json({ ok: true });
      }
      export function handler(req: any, res: any) {
        reply(res, { strict: true });
      }
    `);
    expect(statusesOf(branches)).toEqual([200]);
  });

  it("writes down no type of a send in a function the handler leaves unread", () => {
    const kinds = Array.from({ length: 17 }, (_, at) => `k${at}`);
    const read = withDefinitions(() =>
      structureOf(`
        interface Problem { detail: string }
        declare function problemWith(detail: string): Problem;
        function pick(res: any, kind: string) {
          if (!kind) {
            res.status(400).json(problemWith("kind"));
            return 0;
          }
          ${kinds.map((kind, at) => `if (kind === "${kind}") { return ${at}; }`).join("\n")}
          return -1;
        }
        export function handler(req: any, res: any) {
          pick(res, req.query.kind);
        }
      `),
    );

    expect(statusesOf(read.value.branches)).toEqual([
      "pick(res, req.query.kind)",
    ]);
    expect(read.definitions).toBeNull();
  });

  it("keeps both paths when the call passes a value from the request", () => {
    const branches = branchesOf(`
      function sendWith(res: any, code?: number) {
        if (code !== undefined) {
          res.status(code);
        }
        res.json({});
      }
      export function handler(req: any, res: any) {
        sendWith(res, Number(req.query.code));
      }
    `);
    expect(statusesOf(branches)).toEqual(["Number(req.query.code)", 200]);
  });
});
