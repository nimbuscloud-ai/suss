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

function resolversOf(server: string, desk?: string): string[] {
  return namesOf(unitsOf(server, desk));
}

/** Each unit's name, with `?` after a field with no function read, and `...` for a part that went unread. */
function namesOf(units: readonly DiscoveredUnit[]): string[] {
  return units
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
    "a function that returns another function's result": [
      query("{ exhibits: () => 1, ...desk() }"),
      "function open() { return { hours: () => 2 }; } export function desk() { return open(); }",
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
    "a field set after the map is made": [
      `import { desk } from "./desk.js"; const Query: any = { exhibits: () => 1 }; Query.hours = desk; new ApolloServer({ typeDefs: "", resolvers: { Query } });`,
      "export const desk = () => 2;",
    ],
    "Object.assign with another map": [
      query("Object.assign({ exhibits: () => 1 }, desk)"),
      "export const desk = { hours: () => 2 };",
    ],
    "a field set on a type taken out of the map": [
      `import { desk } from "./desk.js"; const resolvers: any = { Query: { exhibits: () => 1 } }; const { Query } = resolvers; Query.hours = desk; new ApolloServer({ typeDefs: "", resolvers });`,
      "export const desk = () => 2;",
    ],
    "a type set after the map is made": [
      `import { desk } from "./desk.js"; const resolvers: any = {}; resolvers.Query = desk; new ApolloServer({ typeDefs: "", resolvers });`,
      "export const desk = { exhibits: () => 1, hours: () => 2 };",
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
  it("lists the field of a library's wrapper around the function", () => {
    expect(
      resolversOf(
        `import { cached } from "lib"; ${query("{ exhibits: () => 1, hours: cached(() => 2) }")}`,
      ),
    ).toEqual(["Query.exhibits", "Query.hours?"]);
  });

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

  const plain = [
    '"open"',
    "`open`",
    "`open at ${9}`",
    "9",
    "-1",
    "true",
    "false",
    "null",
    "[]",
    '"open" as const',
  ];
  for (const value of plain) {
    it(`leaves out a field set to ${value}, written there or behind a name`, () => {
      expect(
        resolversOf(
          `import { desk } from "./desk.js"; new ApolloServer({ typeDefs: "", resolvers: { Query: { exhibits: () => 1, hours: ${value}, slots: desk } } });`,
          `export const desk = ${value};`,
        ),
      ).toEqual(["Query.exhibits"]);
    });
  }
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
    "a parameter spread into the result of a function called twice": [
      query("{ exhibits: () => 1, ...desk({ hours: () => 2 }) }"),
      "export function desk(more: object) { return { ...more }; } export const rest = desk({ slots: () => 3 });",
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

  it("says so for a list that gets another map later", () => {
    expect(
      resolversOf(
        `const maps = [{ Query: { exhibits: () => 1 } }]; maps.push({ Query: { hours: () => 2 } }); new ApolloServer({ typeDefs: "", resolvers: maps });`,
      ),
    ).toEqual(["Query.exhibits", "any type..."]);
  });

  const changedLater: Record<string, string> = {
    "replaced by a copy with more":
      "const resolvers: any = { Query: { exhibits: () => 1 } }; resolvers.Query = { ...resolvers.Query, hours: () => 2 };",
    "set after the map is made, then changed":
      "const resolvers: any = {}; resolvers.Query = { exhibits: () => 1 }; resolvers.Query.hours = () => 2;",
    "set after the map is made, then changed under another name":
      "const resolvers: any = {}; resolvers.Query = { exhibits: () => 1 }; const fields = resolvers.Query; fields.hours = () => 2;",
    "spread into the map, then changed there":
      "const base: any = { Query: { exhibits: () => 1 } }; const resolvers: any = { ...base }; resolvers.Query.hours = () => 2;",
    "copied into the map, then changed there":
      "const resolvers: any = {}; Object.assign(resolvers, { Query: { exhibits: () => 1 } }); resolvers.Query.hours = () => 2;",
  };

  for (const [label, written] of Object.entries(changedLater)) {
    it(`says so for a type ${label}`, () => {
      expect(
        resolversOf(
          `${written} new ApolloServer({ typeDefs: "", resolvers });`,
        ),
      ).toEqual(["Query...", "Query.exhibits"]);
    });
  }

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

describe("a resolver map that another file writes out", () => {
  /** How the server's file gets the map, and how the other file exports it. */
  const ways: Record<string, [server: string, exported: string]> = {
    "imported by name": [
      `import { resolvers } from "./resolvers.js"; new ApolloServer({ typeDefs: "", resolvers });`,
      "export { resolvers };",
    ],
    "imported by default": [
      `import resolvers from "./resolvers.js"; new ApolloServer({ typeDefs: "", resolvers });`,
      "export default resolvers;",
    ],
    "read off the imported module": [
      `import * as file from "./resolvers.js"; new ApolloServer({ typeDefs: "", resolvers: file.all.resolvers });`,
      "export const all = { resolvers };",
    ],
    "taken out of an imported object": [
      `import { all } from "./resolvers.js"; const { resolvers } = all; new ApolloServer({ typeDefs: "", resolvers });`,
      "export const all = { resolvers };",
    ],
    "spread into a map of its own": [
      `import { resolvers } from "./resolvers.js"; new ApolloServer({ typeDefs: "", resolvers: { ...resolvers } });`,
      "export { resolvers };",
    ],
    "taken out of what require gives": [
      `const { resolvers } = require("./resolvers"); new ApolloServer({ typeDefs: "", resolvers });`,
      "module.exports = { resolvers };",
    ],
    "read off what require gives": [
      `const all = require("./resolvers"); new ApolloServer({ typeDefs: "", resolvers: all.resolvers });`,
      "exports.resolvers = resolvers;",
    ],
    "through a function taken out of what require gives": [
      `const { wrap, resolvers } = require("./resolvers"); new ApolloServer({ typeDefs: "", resolvers: wrap(resolvers) });`,
      "function wrap(map) { return map; } module.exports = { wrap, resolvers };",
    ],
    "required whole": [
      `const resolvers = require("./resolvers"); new ApolloServer({ typeDefs: "", resolvers });`,
      "module.exports = resolvers;",
    ],
    "required inside the config": [
      `new ApolloServer({ typeDefs: "", resolvers: require("./resolvers") });`,
      "module.exports = resolvers;",
    ],
    "required and spread into a map of its own": [
      `const { resolvers } = require("./resolvers"); new ApolloServer({ typeDefs: "", resolvers: { ...resolvers } });`,
      "module.exports = { resolvers };",
    ],
  };

  const MAP = "const resolvers = { Query: { exhibits: () => 1 } };";
  /** What the other file writes, and the resolvers a server has from it. */
  const maps: Record<string, [written: string, expected: string[]]> = {
    "that never changes": [MAP, ["Query.exhibits"]],
    "with a field set later": [
      `${MAP} resolvers.Query.hours = () => 2;`,
      ["Query.exhibits", "Query.hours"],
    ],
    "with a field that is null until it's set": [
      "const resolvers = { Query: { exhibits: () => 1, hours: null } }; resolvers.Query.hours = () => 2;",
      ["Query.exhibits", "Query.hours?"],
    ],
    "with a field that is a named null until it's set": [
      "const closed = null; const resolvers = { Query: { exhibits: () => 1, hours: closed } }; resolvers.Query.hours = () => 2;",
      ["Query.exhibits", "Query.hours?"],
    ],
    "with a type set later": [
      `${MAP} resolvers.Mutation = { book: () => 2 };`,
      ["Mutation.book", "Query.exhibits"],
    ],
    "with an object copied into it later": [
      `${MAP} Object.assign(resolvers.Query, { hours: () => 2 });`,
      ["Query.exhibits", "Query.hours"],
    ],
    "that a function of the project adds to": [
      `${MAP} function open(map) { map.Query.hours = () => 2; } open(resolvers);`,
      ["Query.exhibits", "Query.hours"],
    ],
    "that a library may add to": [
      `${MAP} extend(resolvers);`,
      ["Query.exhibits", "any type..."],
    ],
    "with a library's fields copied into it": [
      `${MAP} Object.assign(resolvers.Query, fields);`,
      ["Query...", "Query.exhibits"],
    ],
    "with a library's fields spread into it": [
      "const resolvers = { Query: { exhibits: () => 1, ...fields } };",
      ["Query...", "Query.exhibits"],
    ],
    "with a key worked out as it runs": [
      "const resolvers = { Query: { exhibits: () => 1, [process.env.FIELD]: () => 2 } };",
      ["Query...", "Query.exhibits"],
    ],
    "with a field set later under such a key": [
      `${MAP} resolvers.Query[process.env.FIELD] = () => 2;`,
      ["Query...", "Query.exhibits"],
    ],
  };

  /** The resolvers of a server whose map is in `resolvers.ts`, with one more file that imports the map. */
  function withAnother(name: string, written: string): string[] {
    const project = createTestProject();
    project.createSourceFile("resolvers.ts", `export ${MAP}`);
    project.createSourceFile(
      name,
      `import { resolvers } from "./resolvers.js"; ${written}`,
    );
    const file = project.createSourceFile(
      "server.ts",
      `import { ApolloServer } from "@apollo/server"; import { resolvers } from "./resolvers.js"; new ApolloServer({ typeDefs: "", resolvers });`,
    );
    return namesOf(discoverUnits(file, [PATTERN], new ResolutionStore()));
  }

  it("has the field that a third file sets on it", () => {
    expect(withAnother("hours.ts", "resolvers.Query.hours = () => 2;")).toEqual(
      ["Query.exhibits", "Query.hours"],
    );
  });

  it("has the field that a third file sets through a cast", () => {
    expect(
      withAnother("hours.ts", "(resolvers as any).Query.hours = () => 2;"),
    ).toEqual(["Query.exhibits", "Query.hours"]);
  });

  it("doesn't have a field that only a test sets", () => {
    expect(
      withAnother(
        "resolvers.test.ts",
        "resolvers.Query.hours = () => 2; resolvers.Query.exhibits = () => 3;",
      ),
    ).toEqual(["Query.exhibits"]);
  });

  for (const [way, [server, exported]] of Object.entries(ways)) {
    const isRequired = server.includes("require(");
    const load = (names: string, from: string) =>
      isRequired
        ? `const { ${names} } = require("${from}");`
        : `import { ${names} } from "${from}";`;
    const extension = isRequired ? "js" : "ts";

    for (const [map, [written, expected]] of Object.entries(maps)) {
      it(`${way}, ${map}`, () => {
        const project = createTestProject();
        project.createSourceFile(
          `resolvers.${extension}`,
          `${load("fields, extend", "lib")}\n${written}\n${exported}`,
        );
        const file = project.createSourceFile(
          `server.${extension}`,
          `${load("ApolloServer", "@apollo/server")}\n${server}`,
        );
        expect(
          namesOf(discoverUnits(file, [PATTERN], new ResolutionStore())),
        ).toEqual(expected);
      });
    }
  }
});
