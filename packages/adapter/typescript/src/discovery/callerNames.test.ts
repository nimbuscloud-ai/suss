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

describe("a unit whose function has no name", () => {
  const EFFECT = "function Panel() { useEffect(() => { CALL; }); }";

  it("goes by the client's method, and a call without one is anonymous", () => {
    expect(namesFound("a method on a client", EFFECT)).toEqual(["orders"]);
    expect(namesFound("a request", EFFECT)).toEqual(["anonymous"]);
  });

  it("has no name to put before the operation or the package", () => {
    expect(namesFound("a GraphQL hook", EFFECT)).toEqual(["<anon>"]);
    expect(namesFound("a function from a package", EFFECT)).toEqual(["<anon>"]);
  });
});

describe("a function that calls the project's own request helper", () => {
  const pack: PatternPack = {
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
      frameworks: [pack],
      cacheDir: null,
    }).extractAll();

    expect(
      summaries
        .filter((one) => one.kind === "client" && one.location.file === FILE)
        .map((one) => one.identity.name),
    ).toEqual([name]);
  });
});
