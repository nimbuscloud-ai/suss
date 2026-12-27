import { describe, expect, it } from "vitest";

import { createStrictTestProject, createTestProject } from "@suss/test-project";

import { fetchRequests } from "./__fixtures__/fetchRequests.js";
import { createTypeScriptAdapter } from "./adapter.js";

import type { PatternPack } from "@suss/extractor";

const fetchPack: PatternPack = {
  name: "fetch",
  protocol: "http",
  languages: ["typescript"],
  discovery: [],
  requestRecognizers: fetchRequests(),
  terminals: [
    { kind: "return", match: { type: "returnStatement" }, extraction: {} },
  ],
  inputMapping: { type: "positionalParams", params: [] },
};

/**
 * Each client as `name: METHOD path`, with `?` for a method suss couldn't
 * read, and with `(low)` after it for a summary at low confidence when
 * `confidence` is set. `strict` reads the source as a codebase with
 * strict null checks, and `file` is the file the source is written to.
 */
async function requestsIn(
  source: string,
  others: Readonly<Record<string, string>> = {},
  {
    confidence = false,
    strict = false,
    file = "client.ts",
  }: { confidence?: boolean; strict?: boolean; file?: string } = {},
): Promise<string[]> {
  const project = strict ? createStrictTestProject() : createTestProject();
  project.createSourceFile(file, source);
  for (const [other, text] of Object.entries(others)) {
    project.createSourceFile(other, text);
  }
  const summaries = await createTypeScriptAdapter({
    project,
    frameworks: [fetchPack],
  }).extractAll();
  return summaries
    .filter((summary) => summary.kind === "client")
    .map((summary) => {
      const semantics = summary.identity.boundaryBinding?.semantics;
      const request =
        semantics?.name === "rest"
          ? `${semantics.method ?? "?"} ${semantics.path}`
          : "";
      const low = confidence && summary.confidence.level === "low";
      return `${summary.identity.name}: ${request}${low ? " (low)" : ""}`;
    })
    .sort();
}

describe("the method a request sends", () => {
  it("is the library's default only when the call leaves it out", async () => {
    expect(
      await requestsIn(`
        export async function bare() {
          return fetch("/orders");
        }
        export async function noMethod() {
          return fetch("/orders/plain", { credentials: "include" });
        }
        export async function undefinedOptions() {
          return fetch("/orders/undefined", undefined);
        }
      `),
    ).toEqual([
      "bare: GET /orders",
      "noMethod: GET /orders/plain",
      "undefinedOptions: GET /orders/undefined",
    ]);
  });

  it("is unread for options suss can't read", async () => {
    expect(
      await requestsIn(`
        declare function loadOptions(): RequestInit;
        declare function loadMethod(): string;
        export async function loaded() {
          return fetch("/orders/loaded", loadOptions());
        }
        export async function spreadOnly() {
          return fetch("/orders/spread", { ...loadOptions() });
        }
        export async function unreadField() {
          return fetch("/orders/unread", { method: loadMethod() });
        }
        export async function handedToLibrary() {
          const options: RequestInit = { method: "POST" };
          track(options);
          return fetch("/orders/handed", options);
        }
        declare function track(options: RequestInit): void;
      `),
    ).toEqual([
      "handedToLibrary: ? /orders/handed",
      "loaded: ? /orders/loaded",
      "spreadOnly: ? /orders/spread",
      "unreadField: ? /orders/unread",
    ]);
  });

  it("is unread for a parameter nothing calls, with or without a default", async () => {
    expect(
      await requestsIn(`
        export async function withDefault(method = "POST") {
          return fetch("/orders/default", { method });
        }
        export async function destructured({ method = "PUT" }: { method?: string }) {
          return fetch("/orders/destructured", { method });
        }
        export async function options(init?: RequestInit) {
          return fetch("/orders/options", init);
        }
      `),
    ).toEqual([
      "destructured: ? /orders/destructured",
      "options: ? /orders/options",
      "withDefault: ? /orders/default",
    ]);
  });

  it("is the method each caller of a wrapper passes in its options, or the wrapper's own for a caller that passes none", async () => {
    const requests = await requestsIn(`
      async function call(path: string, init?: RequestInit) {
        return fetch(path, { method: "GET", ...init });
      }
      export async function remove() {
        return call("/items", { method: "DELETE" });
      }
      export async function read() {
        return call("/items");
      }
    `);
    expect(requests).toContain("remove: DELETE /items");
    expect(requests).toContain("read: GET /items");
  });

  it("is unread, and the call kept, when the method is one of several and no branch in the function picks it", async () => {
    expect(
      await requestsIn(`
        declare const flag: boolean;
        const PICKED = flag ? "DELETE" : "PUT";
        export async function typed(method: "GET" | "POST") {
          return fetch("/orders/typed", { method });
        }
        export async function picked() {
          return fetch("/orders/picked", { method: PICKED });
        }
      `),
    ).toEqual(["picked: ? /orders/picked", "typed: ? /orders/typed"]);
  });

  it("keeps the undefined an optional parameter's declared type allows", async () => {
    expect(
      await requestsIn(`
        export async function optional(method?: "DELETE") {
          return fetch("/orders/optional", { method: method ?? "POST" });
        }
      `),
    ).toEqual(["optional: ? /orders/optional"]);
  });

  it("is unread after Object.assign writes into the options", async () => {
    expect(
      await requestsIn(`
        declare function extra(): RequestInit;
        export async function assigned() {
          const options: RequestInit = {};
          Object.assign(options, extra());
          return fetch("/orders/assigned", options);
        }
      `),
    ).toEqual(["assigned: ? /orders/assigned"]);
  });

  it("keeps a field written before a spread suss can't read, at low confidence when the spread's type allows a method", async () => {
    expect(
      await requestsIn(
        `
        declare function loadOptions(): RequestInit;
        declare function loadAnything(): any;
        declare function loadHeaders(): { headers: Record<string, string> };
        export async function before() {
          return fetch("/orders/before", { method: "POST", ...loadOptions() });
        }
        export async function after() {
          return fetch("/orders/after", { ...loadOptions(), method: "POST" });
        }
        export async function overInit(init?: RequestInit) {
          return fetch("/orders/over-init", { method: "GET", ...init });
        }
        export async function overAnything() {
          return fetch("/orders/over-anything", { method: "PUT", ...loadAnything() });
        }
        export async function overHeaders() {
          return fetch("/orders/over-headers", { method: "POST", ...loadHeaders() });
        }
      `,
        {},
        { confidence: true },
      ),
    ).toEqual([
      "after: POST /orders/after",
      "before: POST /orders/before (low)",
      "overAnything: PUT /orders/over-anything (low)",
      "overHeaders: POST /orders/over-headers",
      "overInit: GET /orders/over-init (low)",
    ]);
  });

  it("says why it is less sure of a method a later spread may replace", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "client.ts",
      `
        declare function loadOptions(): RequestInit;
        export async function before() {
          return fetch("/orders/before", { method: "POST", ...loadOptions() });
        }
      `,
    );
    const [summary] = await createTypeScriptAdapter({
      project,
      frameworks: [fetchPack],
    }).extractAll();
    expect(summary?.confidence).toEqual({
      source: "inferred_static",
      level: "low",
      reason:
        "something suss couldn't read is written after the method this call sends and may replace it",
    });
  });

  it("reads a method that only a typed spread could set as left out when its type has none", async () => {
    expect(
      await requestsIn(`
        declare function loadOptions(): RequestInit;
        declare function loadHeaders(): { headers: Record<string, string> };
        export async function typedWithout() {
          return fetch("/orders/without", { ...loadHeaders(), credentials: "include" });
        }
        export async function typedWith() {
          return fetch("/orders/with", { ...loadOptions(), credentials: "include" });
        }
      `),
    ).toEqual([
      "typedWith: ? /orders/with",
      "typedWithout: GET /orders/without",
    ]);
  });

  it("is unread for an accessor", async () => {
    expect(
      await requestsIn(`
        export async function accessor() {
          const options = {
            get method() {
              return "DELETE";
            },
          };
          return fetch("/orders/accessor", options);
        }
      `),
    ).toEqual(["accessor: ? /orders/accessor"]);
  });

  it("is unread for a Request object, which carries its own method", async () => {
    expect(
      await requestsIn(`
        export async function built() {
          const request = new Request("/orders/built", { method: "POST" });
          return fetch(request);
        }
      `),
    ).toEqual(["built: ? null"]);
  });

  it("sends the default for a URL that can't carry a method, whatever made it", async () => {
    expect(
      await requestsIn(`
        declare function signedUrl(key: string): Promise<string>;
        export async function urlObject(path: string, base: string) {
          return fetch(new URL(path, base));
        }
        export async function fromCall(key: string) {
          return fetch(await signedUrl(key));
        }
        export async function throughCaller(url: string) {
          return fetch(url);
        }
        export async function caller(key: string) {
          return throughCaller(await signedUrl(key));
        }
      `),
    ).toEqual([
      "fromCall: GET null",
      "throughCaller: GET null",
      "urlObject: GET null",
    ]);
  });

  it("sends the default when no arm of a condition states a method", async () => {
    expect(
      await requestsIn(`
        declare const fresh: boolean;
        export async function arms() {
          return fetch("/scripts/arms", fresh ? { cache: "no-store" } : {});
        }
      `),
    ).toEqual(["arms: GET /scripts/arms"]);
  });

  it.each([
    {
      language: "TypeScript with strict null checks",
      strict: true,
      file: "client.ts",
    },
    { language: "TypeScript", strict: false, file: "client.ts" },
    {
      language: "JavaScript with strict null checks",
      strict: true,
      file: "client.js",
    },
  ])(
    "keeps the method at full confidence before a spread of an object only a condition adds, in $language",
    async ({ strict, file }) => {
      const typed = file.endsWith(".ts");
      const optional = typed ? ": string | undefined" : "";
      const flagType = typed ? ": boolean" : "";
      expect(
        await requestsIn(
          `
        function authHeader() {
          return { Authorization: "token" };
        }
        export async function whenSet(appId${optional}) {
          return fetch("/branches/activate", {
            method: "PUT",
            ...(appId && { body: appId }),
          });
        }
        export async function whenTrue(flag${flagType}) {
          return fetch("/branches/pull", {
            method: "POST",
            ...(flag && { body: "x" }),
          });
        }
        export async function whenEither(flag${flagType}) {
          return fetch("/branches/either", {
            method: "PATCH",
            ...(flag ? { body: "x" } : {}),
          });
        }
        export async function named(appId${optional}) {
          const requestOptions = {
            method: "DELETE",
            headers: authHeader(),
            ...(appId && { body: JSON.stringify({ appId }) }),
          };
          return fetch("/branches/named", requestOptions);
        }
      `,
          {},
          { confidence: true, strict, file },
        ),
      ).toEqual([
        "named: DELETE /branches/named",
        "whenEither: PATCH /branches/either",
        "whenSet: PUT /branches/activate",
        "whenTrue: POST /branches/pull",
      ]);
    },
  );

  it("reads a method written after the object, by a project function or through an alias", async () => {
    expect(
      await requestsIn(`
        function useDelete(options: RequestInit) {
          options.method = "DELETE";
        }
        export async function filled() {
          const options: RequestInit = {};
          options.method = "DELETE";
          return fetch("/orders/filled", options);
        }
        export async function byProject() {
          const options: RequestInit = { method: "GET" };
          useDelete(options);
          return fetch("/orders/by-project", options);
        }
        export async function byAlias() {
          const options: RequestInit = { method: "GET" };
          const same = options;
          same.method = "DELETE";
          return fetch("/orders/by-alias", options);
        }
        export async function underKey() {
          const options: Record<string, string> = { method: "GET" };
          options["method"] = "DELETE";
          return fetch("/orders/under-key", options);
        }
      `),
    ).toEqual([
      "byAlias: DELETE /orders/by-alias",
      "byProject: DELETE /orders/by-project",
      "filled: DELETE /orders/filled",
      "underKey: DELETE /orders/under-key",
    ]);
  });

  it("is unread when a short circuit writes the options", async () => {
    expect(
      await requestsIn(`
        export async function shortCircuit(removing: boolean) {
          let options: RequestInit = { method: "GET" };
          removing && (options = { method: "DELETE" });
          return fetch("/orders/short-circuit", options);
        }
      `),
    ).toEqual(["shortCircuit: ? /orders/short-circuit"]);
  });

  it("keeps a method the module states once and passes along", async () => {
    expect(
      await requestsIn(
        `
        import { CREATE } from "./shared";
        const SHARED: RequestInit = { method: "POST" };
        const METHODS = { create: "POST" };
        export async function sharedObject() {
          return fetch("/orders/shared", SHARED);
        }
        export async function sharedSpread() {
          return fetch("/orders/shared-spread", { ...SHARED, cache: "no-store" });
        }
        export async function member() {
          return fetch("/orders/member", { method: METHODS.create });
        }
        export async function imported() {
          return fetch("/orders/imported", { method: CREATE });
        }
        export async function frozen() {
          const options = Object.freeze({ method: "POST" });
          return fetch("/orders/frozen", options);
        }
      `,
        { "shared.ts": `export const CREATE = "POST";` },
      ),
    ).toEqual([
      "frozen: POST /orders/frozen",
      "imported: POST /orders/imported",
      "member: POST /orders/member",
      "sharedObject: POST /orders/shared",
      "sharedSpread: POST /orders/shared-spread",
    ]);
  });

  it("keeps the method of options an earlier request in the same function was given", async () => {
    expect(
      await requestsIn(`
        export async function twice() {
          const options = { method: "POST" };
          await fetch("/orders/first", options);
          return fetch("/orders/second", options);
        }
      `),
    ).toEqual(["twice: POST /orders/first", "twice: POST /orders/second"]);
  });

  it("loses it when a call between the two may change the options", async () => {
    expect(
      await requestsIn(`
        declare function audit(options: RequestInit): void;
        export async function audited() {
          const options = { method: "POST" };
          await fetch("/orders/first", options);
          audit(options);
          return fetch("/orders/second", options);
        }
      `),
    ).toEqual(["audited: ? /orders/second", "audited: POST /orders/first"]);
  });

  it.each([
    "Object.keys(options)",
    "Object.getOwnPropertyNames(options)",
    "Object.isFrozen(options)",
    "Object.isSealed(options)",
    "Object.isExtensible(options)",
    "Object.is(options, null)",
    "Array.isArray(options)",
    "Boolean(options)",
    "Number.isInteger(options)",
    "Number.isSafeInteger(options)",
    "Number.isFinite(options)",
    "Number.isNaN(options)",
  ])("keeps options that %s only looks at", async (call) => {
    expect(
      await requestsIn(`
        export async function looked() {
          const options = { method: "POST" };
          ${call};
          return fetch("/orders/looked", options);
        }
      `),
    ).toEqual(["looked: POST /orders/looked"]);
  });

  it("loses options that Number converts, since converting calls their valueOf", async () => {
    expect(
      await requestsIn(`
        export async function converted() {
          const options = { method: "POST" };
          Number(options);
          return fetch("/orders/converted", options);
        }
      `),
    ).toEqual(["converted: ? /orders/converted"]);
  });

  it("splits a method a branch picks", async () => {
    expect(
      await requestsIn(`
        declare const removing: boolean;
        export async function picked() {
          let options: RequestInit = { method: "GET" };
          if (removing) {
            options = { method: "DELETE" };
          }
          return fetch("/orders/picked", options);
        }
        export async function maybe() {
          return fetch("/orders/maybe", { method: removing ? "DELETE" : undefined });
        }
      `),
    ).toEqual([
      "maybe: DELETE /orders/maybe",
      "maybe: GET /orders/maybe",
      "picked: DELETE /orders/picked",
      "picked: GET /orders/picked",
    ]);
  });
});

// Each of these keeps the method the object was written with, where a
// write suss doesn't follow changes it. The fix belongs to the path
// reader's handling of writes it doesn't see, for every value at once.
describe("writes the reader doesn't follow yet", () => {
  it.fails("reads a write in a condition", async () => {
    expect(
      await requestsIn(`
        export async function inCondition() {
          let options: RequestInit = { method: "GET" };
          if ((options = { method: "DELETE" })) {
            return fetch("/orders/in-condition", options);
          }
        }
      `),
    ).toEqual(["inCondition: DELETE /orders/in-condition"]);
  });

  it.fails("reads a field written in a short circuit", async () => {
    expect(
      await requestsIn(`
        export async function fieldShortCircuit(removing: boolean) {
          const options: RequestInit = { method: "GET" };
          removing && (options.method = "DELETE");
          return fetch("/orders/field-short-circuit", options);
        }
      `),
    ).toEqual(["fieldShortCircuit: ? /orders/field-short-circuit"]);
  });

  it.fails("reads a field a destructuring assignment writes", async () => {
    expect(
      await requestsIn(`
        export async function destructuredInto() {
          const options: RequestInit = { method: "GET" };
          ({ method: options.method } = { method: "DELETE" });
          return fetch("/orders/destructured-into", options);
        }
      `),
    ).toEqual(["destructuredInto: DELETE /orders/destructured-into"]);
  });

  it.fails("reads a write another function of the module makes", async () => {
    expect(
      await requestsIn(`
        const WRITTEN: RequestInit = { method: "POST" };
        export function remove() {
          WRITTEN.method = "DELETE";
        }
        export async function outerWritten() {
          return fetch("/orders/outer-written", WRITTEN);
        }
      `),
    ).toEqual(["outerWritten: ? /orders/outer-written"]);
  });
});

describe("wrapper calls the reader doesn't follow yet", () => {
  it.fails(
    "gives a client to a caller that passes a wrapper no options",
    async () => {
      expect(
        await requestsIn(`
        async function api(path: string, init?: RequestInit) {
          return fetch(path, { ...init });
        }
        export async function create() {
          return api("/orders", { method: "POST" });
        }
        export async function list() {
          return api("/orders");
        }
      `),
      ).toContain("list: GET /orders");
    },
  );
});
