/** The type and the field a decorated resolver implements, with a made-up library's decorators. */

import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { ResolutionStore } from "../facts/store.js";
import { discoverDecoratedMethods } from "./decoratedMethod.js";

const LIBRARY = `
  type Of = () => unknown;
  export declare function Resolver(type?: string | Of | object): ClassDecorator;
  export declare function Type(name?: string | object): ClassDecorator;
  export declare function Query(first?: string | Of, options?: object): MethodDecorator;
  export declare function Field(first?: string | Of, options?: object): MethodDecorator;
  export declare function later(type: Of): object;
`;

/** The type and field of a one-method resolver, with null for a field that isn't read. */
function fieldOf(
  resolver: string,
  method: string,
): [type: string | null | undefined, field: string | null | undefined] {
  const project = createTestProject();
  project.createSourceFile("/node_modules/@acme/graph/index.d.ts", LIBRARY);
  project.createSourceFile(
    "/settings.ts",
    "export const settings = { name: String(process.env.NAME), more: JSON.parse(String(process.env.MORE)) };",
  );
  const file = project.createSourceFile(
    "/cats.ts",
    `import { Field, later, Query, Resolver, Type } from "@acme/graph";
     import { settings } from "./settings";
     const typeOf = () => Cat;
     const NAMED = { name: "cat" };
     class Cat {}
     @Type("Feline") class Named {}
     @Type({ abstract: true }) class Listed {}
     @Type(settings.name) class Unread {}
     const Scoped = (type?: () => unknown) => Resolver(type);
     ${resolver}
     export class Cats { ${method} own() { return 1; } }`,
  );
  const [unit] = discoverDecoratedMethods(
    file,
    {
      type: "decoratedMethod",
      importModule: "@acme/graph",
      classDecorators: ["Resolver"],
      methodDecorators: ["Query", "Field"],
      methodDecoratorTypeMap: { Query: "Query" },
      typeDecorators: ["Type"],
    },
    "resolver",
    new ResolutionStore(),
  );
  const info = unit?.resolverInfo;
  return [
    info?.typeName,
    unit?.unreadBinding === undefined ? info?.fieldName : null,
  ];
}

describe("the type a resolver's class gives", () => {
  it.each([
    ["a string", '@Resolver("Cat")', "Cat"],
    ["a class", "@Resolver(Cat)", "Cat"],
    ["a function that returns a class", "@Resolver(() => Cat)", "Cat"],
    ["a class with its own name in the schema", "@Resolver(Named)", "Feline"],
    ["a class whose decorator only has options", "@Resolver(Listed)", "Listed"],
    ["a project decorator's argument", "@Scoped(() => Cat)", "Cat"],
    ["a project decorator without one", "@Scoped()", null],
    ["nothing", "@Resolver()", null],
    ["a class whose schema name isn't read", "@Resolver(Unread)", null],
    ["another call", "@Resolver(later(() => Cat))", null],
  ])("is read from %s", (_what, resolver, type) => {
    expect(fieldOf(resolver, "@Field()")).toEqual([type, "own"]);
  });
});

describe("the field a resolver's method gives", () => {
  it.each([
    ["the method's own name", "@Query()", "own"],
    ["a string", '@Query("cat")', "cat"],
    ["the options after a type", '@Query(() => Cat, { name: "cat" })', "cat"],
    ["options in a constant", "@Query(() => Cat, NAMED)", "cat"],
    ["options after a type function's name", "@Query(typeOf, NAMED)", "cat"],
    [
      "the method's name for options without one",
      "@Query(() => Cat, { nullable: true })",
      "own",
    ],
    [
      "unread for a name that doesn't settle",
      "@Query(() => Cat, { name: settings.name })",
      null,
    ],
    [
      "unread for options that may have a name",
      "@Query(() => Cat, { ...settings.more })",
      null,
    ],
  ])("is %s", (_what, method, field) => {
    expect(fieldOf("@Resolver(() => Cat)", method)).toEqual(["Query", field]);
  });
});
