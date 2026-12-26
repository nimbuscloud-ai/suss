import { describe, expect, it } from "vitest";

import { optionalShape } from "@suss/behavioral-ir";
import { httpRequests, requestRecognizersOf, spelled } from "@suss/recognize";
import { createTestProject } from "@suss/test-project";

import { FETCH_CALL, fetchRequests } from "./__fixtures__/fetchRequests.js";
import { createTypeScriptAdapter } from "./adapter.js";

import type { BehavioralSummary, Predicate } from "@suss/behavioral-ir";
import type { PatternPack } from "@suss/extractor";

const fetchPack: PatternPack = {
  name: "fetch",
  protocol: "http",
  languages: ["typescript"],
  discovery: [],
  requestRecognizers: fetchRequests(),
  terminals: [
    { kind: "return", match: { type: "returnStatement" }, extraction: {} },
    { kind: "throw", match: { type: "throwExpression" }, extraction: {} },
  ],
  inputMapping: { type: "positionalParams", params: [] },
  responseSemantics: [
    {
      name: "ok",
      access: "property",
      semantics: { type: "statusRange", min: 200, max: 299 },
    },
    { name: "status", access: "property", semantics: { type: "statusCode" } },
    { name: "json", access: "method", semantics: { type: "body" } },
  ],
};

/** A made-up client that is read with the same terminals, whose response has its parsed body in `data`. */
const downloadPack: PatternPack = {
  ...fetchPack,
  name: "download",
  requestRecognizers: requestRecognizersOf([
    httpRequests({ client: spelled("download") }).methods({
      download: FETCH_CALL,
    }),
  ]),
  responseSemantics: [
    { name: "status", access: "property", semantics: { type: "statusCode" } },
    { name: "data", access: "property", semantics: { type: "body" } },
  ],
};

async function clientsIn(
  files: Record<string, string>,
  frameworks: PatternPack[] = [fetchPack],
): Promise<Map<string, BehavioralSummary>> {
  const project = createTestProject();
  for (const [name, text] of Object.entries(files)) {
    project.createSourceFile(name, text);
  }
  const adapter = createTypeScriptAdapter({ project, frameworks });
  const summaries = await adapter.extractAll();
  return new Map(
    summaries
      .filter((s) => s.kind === "client")
      .map((s) => [s.identity.name, s]),
  );
}

/**
 * The callers of one `readOrder`, each written as what comes after its
 * name, after checking that every one gets the same summary as in a
 * project where it is the only caller.
 */
async function sameAsAlone(
  helper: string,
  callers: Record<string, string>,
  frameworks?: PatternPack[],
): Promise<Map<string, BehavioralSummary>> {
  const fileOf = (name: string) => ({
    [`${name}.ts`]: `import { readOrder } from "./readOrder";
      export async function ${name}${callers[name]}`,
  });
  const names = Object.keys(callers);
  const together = await clientsIn(
    Object.assign({ "readOrder.ts": helper }, ...names.map(fileOf)),
    frameworks,
  );
  for (const name of names) {
    const alone = await clientsIn(
      { "readOrder.ts": helper, ...fileOf(name) },
      frameworks,
    );
    expect(together.get(name)).toBeDefined();
    expect(together.get(name)).toEqual(alone.get(name));
  }
  return together;
}

/** The fields of the response that any path reads, as text to look for a name in. */
function fieldsRead(summary: BehavioralSummary | undefined): string {
  return JSON.stringify(
    (summary?.transitions ?? []).map((t) => t.expectedInput ?? null),
  );
}

/** Each transition as its output kind and the conditions on it, for comparing two callers. */
function outline(summary: BehavioralSummary | undefined): string[] {
  return (summary?.transitions ?? []).map(
    (t) => `${t.output.type} ${JSON.stringify(t.conditions)}`,
  );
}

function testsFetchStatus(p: Predicate): boolean {
  const text = JSON.stringify(p);
  return text.includes('"name":"fetch"') && text.includes('"status"');
}

/** Whether a truthiness test says its subject is truthy, through any negations around it. */
function testsTruth(p: Predicate): boolean {
  if (p.type === "negation") {
    return !testsTruth(p.operand);
  }
  return p.type === "truthinessCheck" ? !p.negated : true;
}

describe("a client caller that hands its response to a helper", () => {
  const readOrder = `
    export async function readOrder(response: Response) {
      if (!response.ok) {
        throw new Error("request failed");
      }
      const body = (await response.json()) as { data: { id: string } };
      return body.data;
    }
  `;

  it("reads the helper's status test and throw as its own", async () => {
    const clients = await clientsIn({
      "client.ts": `
        ${readOrder}
        export async function getOrder(id: string) {
          const response = await fetch(\`/api/orders/\${id}\`);
          return readOrder(response);
        }
        export async function getOrderInline(id: string) {
          const response = await fetch(\`/api/orders/\${id}\`);
          if (!response.ok) {
            throw new Error("request failed");
          }
          return response.json();
        }
      `,
    });

    const handedOff = clients.get("getOrder");
    const thrown = handedOff?.transitions.find(
      (t) => t.output.type === "throw",
    );
    expect(thrown?.conditions.some(testsFetchStatus)).toBe(true);
    expect(thrown?.isDefault).toBe(false);
    const returned = handedOff?.transitions.find(
      (t) => t.output.type === "return",
    );
    expect(returned?.isDefault).toBe(true);
    expect(returned?.conditions.some(testsFetchStatus)).toBe(true);
    expect(outline(handedOff).map((line) => line.split(" ")[0])).toEqual(
      outline(clients.get("getOrderInline")).map((line) => line.split(" ")[0]),
    );
  });

  it("follows a helper handed the request call itself, as one handed the name it was written into", async () => {
    const clients = await clientsIn({
      "client.ts": `
        ${readOrder}
        export const getOrder = async (id: string) =>
          readOrder(await fetch(\`/api/orders/\${id}\`));
        export async function getOrderNamed(id: string) {
          const response = await fetch(\`/api/orders/\${id}\`);
          return readOrder(response);
        }
      `,
    });

    const thrown = clients
      .get("getOrder")
      ?.transitions.find((t) => t.output.type === "throw");
    expect(thrown?.conditions.some(testsFetchStatus)).toBe(true);
    expect(outline(clients.get("getOrder"))).toEqual(
      outline(clients.get("getOrderNamed")),
    );
  });

  it("follows a helper imported from another file", async () => {
    const clients = await clientsIn({
      "readOrder.ts": readOrder,
      "client.ts": `
        import { readOrder } from "./readOrder";
        export async function getOrder(id: string) {
          const response = await fetch(\`/api/orders/\${id}\`, { method: "GET" });
          return readOrder(response);
        }
      `,
    });

    const thrown = clients
      .get("getOrder")
      ?.transitions.find((t) => t.output.type === "throw");
    expect(thrown?.conditions.some(testsFetchStatus)).toBe(true);
  });

  it("follows a guard called as a statement before the caller goes on", async () => {
    const clients = await clientsIn({
      "client.ts": `
        async function ensureOk(res: Response): Promise<void> {
          if (res.status >= 400) {
            throw new Error("request failed");
          }
        }
        export async function deleteOrder(id: string) {
          const res = await fetch(\`/api/orders/\${id}\`, { method: "DELETE" });
          await ensureOk(res);
          return true;
        }
      `,
    });

    const outcomes = outline(clients.get("deleteOrder"));
    expect(outcomes).toHaveLength(2);
    expect(outcomes.filter((line) => line.startsWith("throw"))).toHaveLength(1);
    expect(outcomes.every((line) => line.includes('"status"'))).toBe(true);
  });

  it("keeps the guard around a guard call, and the path where the guard was false", async () => {
    const ensureOk = `
      async function ensureOk(res: Response): Promise<void> {
        if (res.status >= 400) {
          throw new Error("request failed");
        }
      }
    `;
    const clients = await clientsIn({
      "client.ts": `
        ${ensureOk}
        export async function deleteOrder(id: string, strict: boolean) {
          const res = await fetch(\`/api/orders/\${id}\`, { method: "DELETE" });
          if (strict) {
            await ensureOk(res);
          }
          return true;
        }
        export async function deleteOrderShort(id: string, strict: boolean) {
          const res = await fetch(\`/api/orders/\${id}\`, { method: "DELETE" });
          strict && (await ensureOk(res));
          return true;
        }
      `,
    });

    for (const name of ["deleteOrder", "deleteOrderShort"]) {
      const transitions = clients.get(name)?.transitions ?? [];
      const guarded = (strict: boolean) =>
        transitions.filter((t) =>
          t.conditions.some(
            (c) =>
              JSON.stringify(c).includes('"strict"') &&
              testsTruth(c) === strict,
          ),
        );
      expect(transitions, name).toHaveLength(3);
      expect(
        guarded(true)
          .map((t) => t.output.type)
          .sort(),
        name,
      ).toEqual(["return", "throw"]);
      expect(
        guarded(true).every((t) => t.conditions.some(testsFetchStatus)),
        name,
      ).toBe(true);
      expect(
        guarded(false).map((t) => t.output.type),
        name,
      ).toEqual(["return"]);
      expect(guarded(false)[0]?.conditions.some(testsFetchStatus), name).toBe(
        false,
      );
    }
  });

  it("ends a path at a guard call with what the caller did before the call", async () => {
    const clients = await clientsIn({
      "client.ts": `
        declare function record(value: unknown): void;
        async function ensureOk(res: Response): Promise<void> {
          if (res.status >= 400) {
            throw new Error("request failed");
          }
        }
        export async function deleteOrder(id: string, verbose: boolean) {
          const res = await fetch(\`/api/orders/\${id}\`, { method: "DELETE" });
          await ensureOk(res);
          record(res);
          if (verbose) {
            return "deleted";
          }
          return true;
        }
      `,
    });

    const transitions = clients.get("deleteOrder")?.transitions ?? [];
    const thrown = transitions.filter((t) => t.output.type === "throw");
    expect(thrown).toHaveLength(1);
    expect(JSON.stringify(thrown[0]?.conditions)).not.toContain('"verbose"');
    expect(JSON.stringify(thrown[0]?.effects)).not.toContain('"record"');
    const returned = transitions.filter((t) => t.output.type === "return");
    expect(returned).toHaveLength(2);
    expect(
      returned.every((t) => JSON.stringify(t.effects).includes('"record"')),
    ).toBe(true);
  });

  it("follows a helper handed the parsed body", async () => {
    const clients = await clientsIn({
      "client.ts": `
        function unwrap(payload: { error?: string; data?: string }) {
          if (payload.error) {
            throw new Error(payload.error);
          }
          return payload.data;
        }
        export async function getOrder(id: string) {
          const res = await fetch(\`/api/orders/\${id}\`);
          const payload = await res.json();
          return unwrap(payload);
        }
      `,
    });

    const thrown = clients
      .get("getOrder")
      ?.transitions.find((t) => t.output.type === "throw");
    expect(JSON.stringify(thrown?.conditions)).toContain('"res.json"');
    expect(JSON.stringify(thrown?.conditions)).toContain('"error"');
    const returned = clients
      .get("getOrder")
      ?.transitions.find((t) => t.output.type === "return");
    expect(returned?.expectedInput).toEqual({
      type: "record",
      properties: {
        json: {
          type: "record",
          properties: {
            error: optionalShape({ type: "unknown" }),
            data: { type: "unknown" },
          },
        },
      },
    });
  });

  it("follows a function that .then gets by its name, as one called in a callback written there", async () => {
    const clients = await clientsIn({
      "readOrder.ts": readOrder,
      "client.ts": `
        import { readOrder } from "./readOrder";
        const readArrow = (response: Response) => {
          if (!response.ok) {
            throw new Error("request failed");
          }
          return response.json();
        };
        function failed(error: unknown) {
          console.error(error);
        }
        export function inCallback(id: string) {
          return fetch(\`/api/orders/\${id}\`).then((res) => readOrder(res));
        }
        export function imported(id: string) {
          return fetch(\`/api/orders/\${id}\`).then(readOrder);
        }
        export function arrow(id: string) {
          return fetch(\`/api/orders/\${id}\`).then(readArrow);
        }
        export function besideFailed(id: string) {
          return fetch(\`/api/orders/\${id}\`).then(readOrder, failed);
        }
        export function beforeAnother(id: string) {
          return fetch(\`/api/orders/\${id}\`)
            .then(readOrder)
            .then((order) => order.id);
        }
        export async function awaited(id: string) {
          const order = await fetch(\`/api/orders/\${id}\`).then(readOrder);
          return order;
        }
        export async function onAName(id: string) {
          const response = fetch(\`/api/orders/\${id}\`);
          return response.then(readOrder);
        }
        export function beforeCatch(id: string) {
          return fetch(\`/api/orders/\${id}\`).then(readOrder).catch(failed);
        }
        export class Orders {
          read(response: Response) {
            if (!response.ok) {
              throw new Error("request failed");
            }
            return response.json();
          }
          ofItsClass(id: string) {
            return fetch(\`/api/orders/\${id}\`).then(this.read);
          }
        }
      `,
    });

    const expected = outline(clients.get("inCallback"));
    expect(expected.map((line) => line.split(" ")[0])).toEqual([
      "throw",
      "return",
    ]);
    for (const name of [
      "imported",
      "arrow",
      "besideFailed",
      "beforeAnother",
      "awaited",
      "onAName",
      "beforeCatch",
      "ofItsClass",
    ]) {
      expect([name, outline(clients.get(name))]).toEqual([name, expected]);
    }
  });

  it("leaves the caller alone when the function .then gets has nothing to do with the status", async () => {
    const clients = await clientsIn({
      "client.ts": `
        declare function later(): Promise<Response>;
        function parse(response: Response) {
          return response.json();
        }
        function check(response: Response) {
          if (!response.ok) {
            throw new Error("request failed");
          }
          return response;
        }
        export function parsed(id: string) {
          return fetch(\`/api/orders/\${id}\`).then(parse);
        }
        export async function checksAnother(id: string) {
          const response = await fetch(\`/api/orders/\${id}\`);
          await later().then(check);
          return response.json();
        }
      `,
    });

    expect(outline(clients.get("parsed"))).toEqual(["return []"]);
    expect(outline(clients.get("checksAnother"))).toEqual(["return []"]);
  });

  it("gives callers that share a helper what each of them gets as its only caller", async () => {
    const helper = `
      export interface Order { id: string; total: number }
      export async function readOrder(
        response: Response,
        strict?: boolean,
      ): Promise<unknown> {
        if (response.status === 404 && !strict) {
          return null;
        }
        if (!response.ok) {
          throw new Error("request failed");
        }
        const body = (await response.json()) as { data: Order };
        return body.data;
      }
    `;
    const callers: Record<string, string> = {
      passesTrue: `(id: string) {
        const response = await fetch(\`/api/orders/\${id}\`);
        return readOrder(response, true);
      }`,
      passesItsOwn: `(id: string, strict: boolean) {
        const response = await fetch(\`/api/orders/\${id}\`);
        return readOrder(response, strict);
      }`,
      passesAnotherName: `(id: string, careful: boolean) {
        const response = await fetch(\`/api/orders/\${id}\`);
        return readOrder(response, careful);
      }`,
      namesTheResponseOtherwise: `(id: string) {
        const reply = await fetch(\`/api/orders/\${id}\`);
        console.log(reply.status);
        return readOrder(reply, true);
      }`,
      passesTheCall: `(id: string) {
        return readOrder(await fetch(\`/api/orders/\${id}\`));
      }`,
      givesThenTheName: `(id: string) {
        return fetch(\`/api/orders/\${id}\`).then(readOrder);
      }`,
    };

    const together = await sameAsAlone(helper, callers);

    const tests = (name: string) => JSON.stringify(outline(together.get(name)));
    for (const name of Object.keys(callers)) {
      expect(together.get(name)?.transitions.length).toBeGreaterThan(1);
    }
    expect(tests("passesItsOwn")).toContain("strict");
    expect(tests("passesAnotherName")).toContain("careful");
    expect(tests("passesAnotherName")).not.toContain("strict");
    expect(tests("passesTrue")).not.toContain("strict");
  });

  it("reads a shared helper's fields where each caller's value is in the response", async () => {
    const helper = `
      export function readOrder(value: any) {
        if (value.error) {
          throw new Error("refused");
        }
        return value.items;
      }
    `;

    const together = await sameAsAlone(helper, {
      passesTheResponse: `(id: string) {
        const response = await fetch(\`/api/orders/\${id}\`);
        return readOrder(response);
      }`,
      passesTheBody: `(id: string) {
        const response = await fetch(\`/api/orders/\${id}\`);
        const body = await response.json();
        return readOrder(body);
      }`,
    });

    expect(fieldsRead(together.get("passesTheBody"))).toContain("items");
    expect(fieldsRead(together.get("passesTheResponse"))).not.toContain(
      "items",
    );
  });

  it("goes by each library's own body member in a helper that two of them share", async () => {
    const helper = `
      export function readOrder(reply: any) {
        if (reply.status === 404) {
          throw new Error("missing");
        }
        return reply.data.items;
      }
    `;

    const together = await sameAsAlone(
      helper,
      {
        fetches: `(id: string) {
          return readOrder(await fetch(\`/api/orders/\${id}\`));
        }`,
        downloads: `(id: string) {
          return readOrder(await download(\`/api/orders/\${id}\`));
        }`,
      },
      [fetchPack, downloadPack],
    );

    expect(fieldsRead(together.get("downloads"))).toContain("items");
    expect(fieldsRead(together.get("fetches"))).not.toContain("items");
  });

  it("tells a caller's own body from one it was given, in a helper that both share", async () => {
    const helper = `
      export function readOrder(response: Response, error: unknown) {
        if (error) {
          throw new Error("refused");
        }
        return response.json();
      }
    `;

    const together = await sameAsAlone(helper, {
      passesItsOwnBody: `(id: string) {
        const res = await fetch(\`/api/orders/\${id}\`);
        const body = await res.json();
        return readOrder(res, body.error);
      }`,
      passesAnotherBody: `(id: string, res: Response) {
        const reply = await fetch(\`/api/orders/\${id}\`);
        const body = await res.json();
        return readOrder(reply, body.error);
      }`,
    });

    expect(together.get("passesItsOwnBody")?.transitions).toHaveLength(2);
    expect(together.get("passesAnotherBody")?.transitions).toHaveLength(1);
  });

  it("leaves the caller alone when the helper never tests the response", async () => {
    const clients = await clientsIn({
      "client.ts": `
        declare function record(value: unknown): void;
        function logResponse(response: Response, label: string) {
          if (label.length > 0) {
            record(response);
          }
        }
        export async function getOrder(id: string) {
          const response = await fetch(\`/api/orders/\${id}\`);
          logResponse(response, "order");
          return response;
        }
      `,
    });

    expect(outline(clients.get("getOrder"))).toEqual(["return []"]);
  });

  it("leaves a helper alone when it is handed a field read off the body", async () => {
    const clients = await clientsIn({
      "client.ts": `
        function formatTotal(value: number) {
          if (!Number.isFinite(value)) {
            throw new Error("not a number");
          }
          return value.toFixed(2);
        }
        export async function getTotal(id: string) {
          const res = await fetch(\`/api/orders/\${id}\`);
          const payload = await res.json();
          return formatTotal(payload.total);
        }
      `,
    });

    expect(outline(clients.get("getTotal"))).toHaveLength(1);
  });

  it("gives a caller of a wrapper that throws on every failure the wrapper's throw", async () => {
    const clients = await clientsIn({
      "client.ts": `
        async function request<T>(url: string, init: RequestInit): Promise<T> {
          const response = await fetch(url, init);
          if (!response.ok) {
            throw new Error("request failed");
          }
          return ((await response.json()) as { data: T }).data;
        }
        export async function getOrders(accountId: string) {
          return request<string[]>(\`/api/orders?account=\${accountId}\`, {
            method: "GET",
          });
        }
      `,
    });

    const caller = clients.get("getOrders");
    expect(caller?.metadata?.http).toMatchObject({
      failureDelivery: "exception",
    });
    const thrown = caller?.transitions.find((t) => t.output.type === "throw");
    expect(thrown?.conditions.some(testsFetchStatus)).toBe(true);
  });

  it("leaves failures with a wrapper's caller when the wrapper returns on one", async () => {
    const clients = await clientsIn({
      "client.ts": `
        async function request<T>(url: string): Promise<T | null> {
          const response = await fetch(url, { method: "GET" });
          if (response.status === 404) {
            return null;
          }
          if (!response.ok) {
            throw new Error("request failed");
          }
          return (await response.json()) as T;
        }
        export async function getOrder(id: string) {
          return request<string>(\`/api/orders/\${id}\`);
        }
      `,
    });

    const caller = clients.get("getOrder");
    expect(caller).toBeDefined();
    expect(JSON.stringify(caller?.metadata)).not.toContain("failureDelivery");
    expect(
      caller?.transitions.filter((t) => t.output.type === "return"),
    ).toHaveLength(2);
  });

  it("keeps every status two helpers handed the response test, one after the other", async () => {
    const clients = await clientsIn({
      "client.ts": `
        async function ensureOk(resp: Response): Promise<void> {
          if (resp.status === 401) {
            throw new Error("auth");
          }
          if (resp.status === 404) {
            console.warn("missing");
            return;
          }
          if (resp.status === 409) {
            console.warn("conflict");
            return;
          }
          if (resp.status === 429) {
            console.warn("slow");
            return;
          }
          if (resp.status >= 500) {
            console.warn("server");
            return;
          }
        }
        async function readBody(resp: Response): Promise<unknown> {
          if (resp.status === 204) {
            return null;
          }
          if (resp.status === 202) {
            return "pending";
          }
          if (resp.status === 206) {
            return "partial";
          }
          if (resp.status === 200) {
            return resp.json();
          }
          return undefined;
        }
        export async function getThing(id: string) {
          const resp = await fetch(\`/api/things/\${id}\`);
          await ensureOk(resp);
          return readBody(resp);
        }
      `,
    });

    const getThing = clients.get("getThing");
    expect(outline(getThing)).toHaveLength(26);
    expect(getThing?.confidence.level).toBe("high");
  });

  it("leaves a helper call alone when it is handed something else", async () => {
    const clients = await clientsIn({
      "client.ts": `
        function checkId(id: string) {
          if (id.length === 0) {
            throw new Error("no id");
          }
        }
        export async function getOrder(id: string) {
          const response = await fetch(\`/api/orders/\${id}\`);
          checkId(id);
          return response;
        }
      `,
    });

    expect(outline(clients.get("getOrder"))).toEqual(["return []"]);
  });
});
