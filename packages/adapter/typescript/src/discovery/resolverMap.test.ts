/**
 * Which resolvers a server has, however its map is put together, and
 * what the map says when suss couldn't read all of it. A field suss
 * knows by name but not by function is still a unit, and a part it
 * couldn't read at all is a unit with no field, because a client's check
 * takes every field that isn't listed as one the server lacks.
 */

import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { ResolutionStore } from "../facts/store.js";
import { discoverUnits } from "./index.js";

import type { DiscoveryPattern } from "@suss/extractor";
import type { DiscoveredUnit } from "./index.js";

const PATTERN: DiscoveryPattern = {
  kind: "resolver",
  match: {
    type: "resolverMap",
    importModule: "@apollo/server",
    importName: "ApolloServer",
    mapProperty: "resolvers",
  },
};

function unitsOf(server: string, desk = ""): DiscoveredUnit[] {
  const project = createTestProject();
  project.createSourceFile("desk.ts", desk);
  const file = project.createSourceFile(
    "server.ts",
    `import { ApolloServer } from "@apollo/server";\n${server}`,
  );
  return discoverUnits(file, [PATTERN], new ResolutionStore());
}

/** Each unit's name, with `?` after a field with no function read, and `...` for a part that went unread. */
function resolversOf(server: string, desk?: string): string[] {
  return unitsOf(server, desk)
    .map((unit) => {
      if (unit.resolverInfo?.fieldName === "") {
        return `${unit.resolverInfo.typeName ?? "any type"}...`;
      }
      return unit.func === null ? `${unit.name}?` : unit.name;
    })
    .sort();
}

/** A server whose `Query` type is the given expression, with everything `desk.ts` exports in scope. */
function query(expression: string): string {
  return `
    import { desk, Desk, key } from "./desk.js";
    new ApolloServer({ typeDefs: "", resolvers: { Query: ${expression} } });
  `;
}

describe("a resolver map put together from other parts", () => {
  const followed: Record<string, [server: string, desk: string]> = {
    "a function's result spread in": [
      query("{ exhibits: () => 1, ...desk() }"),
      "export function desk() { return { hours: () => 2 }; }",
    ],
    "an arrow function's result spread in": [
      query("{ exhibits: () => 1, ...desk() }"),
      "export const desk = () => ({ hours: () => 2 });",
    ],
    "a function that returns a constant": [
      query("{ exhibits: () => 1, ...desk() }"),
      "const fields = { hours: () => 2 }; export function desk() { return fields; }",
    ],
    "a constant set to a function's result": [
      query("{ exhibits: () => 1, ...desk }"),
      "function open() { return { hours: () => 2 }; } export const desk = open();",
    ],
    "the result of an awaited function": [
      query("{ exhibits: () => 1, ...(await desk()) }"),
      "export async function desk() { return { hours: () => 2 }; }",
    ],
    "a type set to a function's result": [
      query("desk()"),
      "export function desk() { return { exhibits: () => 1, hours: () => 2 }; }",
    ],
    "the whole map from a function": [
      `import { desk } from "./desk.js"; new ApolloServer({ typeDefs: "", resolvers: desk() });`,
      "export function desk() { return { Query: { exhibits: () => 1, hours: () => 2 } }; }",
    ],
    "what a function is given and spreads into its result": [
      query("{ exhibits: () => 1, ...desk({ hours: () => 2 }) }"),
      "export function desk(more: object) { return { ...more }; }",
    ],
    "an instance's property": [
      query("{ exhibits: () => 1, ...new Desk().queries }"),
      "export class Desk { queries = { hours: () => 2 }; }",
    ],
    "an instance's method": [
      `import { Desk } from "./desk.js"; const at = new Desk(); new ApolloServer({ typeDefs: "", resolvers: { Query: { exhibits: () => 1, ...at.queries() } } });`,
      "export class Desk { queries() { return { hours: () => 2 }; } }",
    ],
    "one type of another map": [
      query("{ exhibits: () => 1, ...desk.Query }"),
      "export const desk = { Query: { hours: () => 2 } };",
    ],
    "a key kept in a constant": [
      query("{ exhibits: () => 1, [key]: () => 2 }"),
      `export const key = "hours";`,
    ],
    "a list of maps": [
      `import { desk } from "./desk.js"; new ApolloServer({ typeDefs: "", resolvers: [{ Query: { exhibits: () => 1 } }, desk] });`,
      "export const desk = { Query: { hours: () => 2 } };",
    ],
    "a config kept in a constant": [
      `const config = { typeDefs: "", resolvers: { Query: { exhibits: () => 1, hours: () => 2 } } }; new ApolloServer(config);`,
      "",
    ],
    "a config with a spread": [
      `import { desk } from "./desk.js"; new ApolloServer({ ...desk, introspection: true });`,
      `export const desk = { typeDefs: "", resolvers: { Query: { exhibits: () => 1, hours: () => 2 } } };`,
    ],
  };

  for (const [label, [server, desk]] of Object.entries(followed)) {
    it(`reads ${label}`, () => {
      expect(resolversOf(server, desk)).toEqual([
        "Query.exhibits",
        "Query.hours",
      ]);
    });
  }
});

describe("a resolver suss knows by its field alone", () => {
  const known: Record<string, [server: string, desk: string]> = {
    "a library's wrapper around the function": [
      `import { cached } from "lib"; ${query("{ exhibits: () => 1, hours: cached(() => 2) }")}`,
      "",
    ],
    "a field set after the map is made": [
      `import { desk } from "./desk.js"; const Query: any = { exhibits: () => 1 }; Query.hours = desk; new ApolloServer({ typeDefs: "", resolvers: { Query } });`,
      "export const desk = () => 2;",
    ],
    "Object.assign with another map": [
      query("Object.assign({ exhibits: () => 1 }, desk)"),
      "export const desk = { hours: () => 2 };",
    ],
    "a function that returns another function's result": [
      query("{ exhibits: () => 1, ...desk() }"),
      "function open() { return { hours: () => 2 }; } export function desk() { return open(); }",
    ],
    "a parameter spread into the result of a function called twice": [
      query("{ exhibits: () => 1, ...desk({ hours: () => 2 }) }"),
      "export function desk(more: object) { return { ...more }; } export const rest = desk({ slots: () => 3 });",
    ],
  };

  for (const [label, [server, desk]] of Object.entries(known)) {
    it(`lists the field of ${label}`, () => {
      expect(resolversOf(server, desk)).toEqual([
        "Query.exhibits",
        "Query.hours?",
      ]);
    });
  }

  it("lists a subscription written as an object", () => {
    expect(
      resolversOf(
        `new ApolloServer({ typeDefs: "", resolvers: { Subscription: { opened: { subscribe: () => 1 } } } });`,
      ),
    ).toEqual(["Subscription.opened?"]);
  });

  it("leaves out what a scalar or an enum is set to", () => {
    expect(
      resolversOf(
        `import { DateTime } from "lib"; new ApolloServer({ typeDefs: "", resolvers: { Query: { exhibits: () => 1 }, DateTime, Floor: { GROUND: 0 } } });`,
      ),
    ).toEqual(["Query.exhibits"]);
  });
});

describe("a resolver map suss couldn't read all of", () => {
  const unread: Record<string, [server: string, desk: string]> = {
    "a spread of a library's object": [
      `import { fields } from "lib"; ${query("{ exhibits: () => 1, ...fields }")}`,
      "",
    ],
    "a spread of one of two objects": [
      query("{ exhibits: () => 1, ...(process.env.OPEN ? desk : {}) }"),
      "export const desk = { hours: () => 2 };",
    ],
    "a spread under a condition": [
      query("{ exhibits: () => 1, ...(process.env.OPEN && desk) }"),
      "export const desk = { hours: () => 2 };",
    ],
    "a key worked out as it runs": [
      query("{ exhibits: () => 1, [process.env.FIELD!]: () => 2 }"),
      "",
    ],
  };

  for (const [label, [server, desk]] of Object.entries(unread)) {
    it(`says so for ${label}`, () => {
      expect(resolversOf(server, desk)).toEqual(["Query...", "Query.exhibits"]);
    });
  }

  it("says so for a type built by a call it can't follow", () => {
    expect(
      resolversOf(query("Object.fromEntries(desk)"), "export const desk = [];"),
    ).toEqual(["Query..."]);
  });

  const whole: Record<string, string> = {
    "maps a library merges": `import { mergeResolvers } from "@graphql-tools/merge"; new ApolloServer({ typeDefs: "", resolvers: mergeResolvers([{ Query: { exhibits: () => 1 } }]) });`,
    "a config with no map": `import { makeExecutableSchema } from "@graphql-tools/schema"; new ApolloServer({ schema: makeExecutableSchema({ typeDefs: "", resolvers: {} }) });`,
    "a config passed in":
      "declare const config: any; new ApolloServer(config);",
  };

  for (const [label, server] of Object.entries(whole)) {
    it(`says so for ${label}`, () => {
      expect(resolversOf(server)).toEqual(["any type..."]);
    });
  }

  it("says so for one map of a list", () => {
    expect(
      resolversOf(
        `import { fields } from "lib"; new ApolloServer({ typeDefs: "", resolvers: [{ Query: { exhibits: () => 1 } }, fields] });`,
      ),
    ).toEqual(["Query.exhibits", "any type..."]);
  });

  it("points at the part, and gives the server's schema", () => {
    const [unreadPart] = unitsOf(
      `import { fields } from "lib";
       new ApolloServer({
         typeDefs: "type Query { hours: Int }",
         resolvers: {
           Query: {
             ...fields,
           },
         },
       });`,
    );
    expect(unreadPart?.func).toBeNull();
    expect(unreadPart?.announcedAt?.getText()).toBe("...fields");
    expect(unreadPart?.resolverInfo?.schemaSdl).toBe(
      "type Query { hours: Int }",
    );
    expect(unreadPart?.unreadBinding).toBe(
      "suss couldn't read all the Query resolvers here, so there may be fields it doesn't list",
    );
  });
});
