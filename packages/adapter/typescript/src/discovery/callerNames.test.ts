/**
 * The name of a unit that a pack finds through a call, against every way a
 * JavaScript file can write the function around that call.
 */

import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { fetchRequests } from "../__fixtures__/fetchRequests.js";
import { createTypeScriptAdapter } from "../adapter.js";
import { ResolutionStore } from "../facts/store.js";
import { discoverUnits } from "./index.js";

import type { PatternPack } from "@suss/extractor";

const FILE = "/src/orders.ts";

const REQUESTS: PatternPack = {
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

/** Each kind of call, with the units a pack finds around it. */
const CALLS: Readonly<
  Record<string, { before: string; call: string; find: Partial<PatternPack> }>
> = {
  "a request": {
    before: "",
    call: 'fetch("/orders")',
    find: { requestRecognizers: fetchRequests() },
  },
  "a method on a client": {
    before:
      'import { initClient } from "./api-client";\nconst api = initClient();',
    call: "api.orders()",
    find: {
      discovery: [
        {
          kind: "client",
          match: {
            type: "clientCall",
            importModule: "./api-client",
            importName: "initClient",
          },
        },
      ],
    },
  },
  "a function from a package": {
    before: 'import { read } from "orders-sdk";',
    call: "read()",
    find: {
      discovery: [
        {
          kind: "caller",
          match: { type: "packageImport", packages: ["orders-sdk"] },
        },
      ],
    },
  },
  "a GraphQL hook": {
    before: 'import { gql, useQuery } from "@apollo/client";',
    call: "useQuery(gql`query Orders { orders { id } }`)",
    find: {
      discovery: [
        {
          kind: "client",
          match: {
            type: "graphqlHookCall",
            importModule: "@apollo/client",
            hooks: [{ hookName: "useQuery", operationType: "query" }],
          },
        },
      ],
    },
  },
  "a GraphQL client": {
    before:
      'import { ApolloClient, gql } from "@apollo/client";\ndeclare const client: ApolloClient<unknown>;',
    call: "client.query({ query: gql`query Orders { orders { id } }` })",
    find: {
      discovery: [
        {
          kind: "client",
          match: {
            type: "graphqlImperativeCall",
            importModule: "@apollo/client",
            importName: "ApolloClient",
            methods: [
              {
                methodName: "query",
                documentKey: "query",
                operationType: "query",
              },
            ],
          },
        },
      ],
    },
  },
};

const SPELLINGS: ReadonlyArray<[string, string]> = [
  ["exports.load = async () => CALL;", "load"],
  ["exports.load = async function run() { return CALL; };", "load"],
  ["module.exports.load = async function () { return CALL; };", "load"],
  ["module.exports = { load: async () => CALL };", "load"],
  ["module.exports = async () => CALL;", "default"],
  ["module.exports = async function load() { return CALL; };", "load"],
  ["export default async () => CALL;", "default"],
  ["export default async function () { return CALL; }", "default"],
  ["export const load = cache(async () => CALL);", "load"],
  ["export class Orders { load = async () => CALL; }", "load"],
  [
    "function make() { return async function load() { return CALL; }; }",
    "load",
  ],
  // The names these already had.
  ["export async function load() { return CALL; }", "load"],
  ["export const load = async () => CALL;", "load"],
  ["export class Orders { async load() { return CALL; } }", "load"],
  ["export const orders = { load: async () => CALL };", "load"],
];

function namesFound(kind: string, spelling: string): string[] {
  const { before, call, find } = CALLS[kind];
  const project = createTestProject();
  const file = project.createSourceFile(
    FILE,
    `${before}\n${spelling.replace("CALL", () => call)}`,
  );
  return discoverUnits(
    file,
    find.discovery ?? [],
    new ResolutionStore(),
    undefined,
    undefined,
    { requestRecognizers: find.requestRecognizers ?? [] },
  ).map((unit) => unit.name.replace(/\.Orders$/, ""));
}

describe.each(Object.keys(CALLS))("a unit found through %s", (kind) => {
  it.each(SPELLINGS)("is named after its function in %s", (spelling, name) => {
    expect(namesFound(kind, spelling)).toEqual([name]);
  });
});

describe.each(Object.keys(CALLS))("a callback with %s in it", (kind) => {
  it.each([
    ["function Panel() { useEffect(() => { CALL; }); }", "Panel.<anon>"],
    ["const table = { load: () => run(() => CALL) };", "table.load.<anon>"],
  ])("goes by the function around it in %s", (spelling, name) => {
    expect(namesFound(kind, spelling)).toEqual([name]);
  });
});

describe("a callback with no name anywhere around it", () => {
  const TEST_CASE =
    "describe('orders', () => { it('has a list', async () => { await CALL; }); });";

  it.each([
    ["a request", "anonymous"],
    ["a method on a client", "anonymous"],
    ["a function from a package", "<anon>"],
    ["a GraphQL hook", "<anon>"],
    ["a GraphQL client", "<anon>"],
  ])("keeps the name that %s has had", (kind, name) => {
    expect(namesFound(kind, TEST_CASE)).toEqual([name]);
  });

  it("keeps its id when a test case is added above it", async () => {
    const idsWith = async (added: string) => {
      const project = createTestProject();
      project.createSourceFile(
        "/src/orders.test.ts",
        `describe("orders", () => {
          ${added}
          it("has a list", async () => { await fetch(process.env.LIST); });
          it("has a shop", async () => { await fetch(process.env.SHOP); });
        });`,
      );
      const summaries = await createTypeScriptAdapter({
        project,
        frameworks: [REQUESTS],
        cacheDir: null,
      }).extractAll();
      return summaries.map((one) => one.identity.id?.split("::").at(-1));
    };

    expect(await idsWith("")).toEqual(["anonymous", "anonymous@2"]);
    expect(await idsWith('it("adds", () => { sum(1, 1); });')).toEqual([
      "anonymous",
      "anonymous@2",
    ]);
  });
});

describe("callbacks with one name, found as clients and reached from a route", () => {
  it("each have an id of their own", async () => {
    const project = createTestProject();
    project.createSourceFile(
      FILE,
      `
        function nothing() {
          const open = () => () => "none";
          const load = open();
          return load();
        }
        function orders() {
          const open = () => () => fetch("/orders");
          const load = open();
          return load();
        }
        function people() {
          const open = () => async () => {
            await fetch("/users");
            return fetch("/teams");
          };
          const load = open();
          return load();
        }
        function anything(url: string) {
          const open = () => () => fetch(url);
          const load = open();
          return load();
        }
        export function run(url: string) {
          return [nothing(), orders(), people(), anything(url)];
        }
      `,
    );
    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [
        {
          ...REQUESTS,
          discovery: [
            { kind: "handler", match: { type: "namedExport", names: ["run"] } },
          ],
        },
      ],
      cacheDir: null,
    }).extractAll();

    expect(
      summaries
        .filter((one) => one.identity.name === "open.<anon>")
        .map((one) => `${one.kind} ${one.identity.id?.split("::").at(-1)}`)
        .sort(),
    ).toEqual([
      "client open.<anon>#GET /orders",
      "client open.<anon>#GET /teams",
      "client open.<anon>#GET /users",
      "client open.<anon>@4",
      "library open.<anon>",
    ]);
  });
});

describe("a function that calls the project's own request helper", () => {
  it.each(SPELLINGS)("is named after itself in %s", async (spelling, name) => {
    const project = createTestProject();
    project.createSourceFile(
      "/src/request.ts",
      "export async function request(path: string) { return (await fetch(path)).json(); }",
    );
    project.createSourceFile(
      FILE,
      `import { request } from "./request";\n${spelling.replace("CALL", 'request("/orders")')}`,
    );
    project.createSourceFile(
      "/src/users.ts",
      'import { request } from "./request";\nexport const users = () => request("/users");',
    );
    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [REQUESTS],
      cacheDir: null,
    }).extractAll();

    expect(
      summaries
        .filter((one) => one.kind === "client" && one.location.file === FILE)
        .map((one) => one.identity.name),
    ).toEqual([name]);
  });
});
