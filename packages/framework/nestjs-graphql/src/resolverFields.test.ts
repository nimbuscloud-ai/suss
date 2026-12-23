// biome-ignore-all lint/suspicious/noTemplateCurlyInString: every string with `${...}` here is TypeScript source for the project under test.
import { describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { createTestProject } from "@suss/test-project";

import { nestjsGraphqlFramework } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const NEST = `
  type Options = { name?: string; nullable?: boolean; isAbstract?: boolean };
  type TypeFunction = () => unknown;
  export declare function Resolver(type?: unknown, options?: Options): ClassDecorator;
  export declare function ObjectType(first?: string | { description?: string }): ClassDecorator;
  export declare function InterfaceType(first?: string | { description?: string }): ClassDecorator;
  export declare function Query(first?: string | Options | TypeFunction, options?: Options): MethodDecorator;
  export declare function Mutation(first?: string | Options | TypeFunction, options?: Options): MethodDecorator;
  export declare function Subscription(first?: string | Options | TypeFunction, options?: Options): MethodDecorator;
  export declare function ResolveField(first?: string | Options | TypeFunction, second?: Options | TypeFunction, options?: Options): MethodDecorator;
`;

const IMPORTS = `import { InterfaceType, Mutation, ObjectType, Query, ResolveField, Resolver, Subscription } from "@nestjs/graphql";`;

async function summariesOf(
  files: Record<string, string>,
): Promise<BehavioralSummary[]> {
  const project = createTestProject();
  project.createSourceFile("/node_modules/@nestjs/graphql/index.d.ts", NEST);
  for (const [name, text] of Object.entries(files)) {
    project.createSourceFile(`/app/${name}.ts`, text);
  }
  return createTypeScriptAdapter({
    project,
    frameworks: [nestjsGraphqlFramework()],
    includeReachable: false,
  }).extractAll();
}

/** `Type.field Class.method` for each resolver, with a question mark for a part that wasn't read. */
function fieldsIn(summaries: readonly BehavioralSummary[]): string[] {
  return summaries
    .flatMap(({ identity }) => {
      const field = identity.boundaryBinding?.semantics;
      return field?.name === "graphql-resolver"
        ? [
            `${field.typeName ?? "?"}.${field.fieldName || "?"} ${identity.name}`,
          ]
        : [];
    })
    .sort();
}

describe("the field a resolver's decorator gives", () => {
  it.each<[string, string, string]>([
    ["no argument", "@Query()", "Query.read"],
    ["a type and no name", "@Query(() => [Post])", "Query.read"],
    ["options without a name", "@Query({ nullable: true })", "Query.read"],
    ["a type function kept in a constant", "@Query(posts)", "Query.read"],
    ["a string", '@Query("posts")', "Query.posts"],
    ["a string on a field", '@ResolveField("posts")', "Author.posts"],
    [
      "a string and a type",
      '@ResolveField("posts", () => [Post])',
      "Author.posts",
    ],
    [
      "a string before options without a name",
      '@ResolveField("posts", () => [Post], { nullable: true })',
      "Author.posts",
    ],
    ["options", '@Query(() => [Post], { name: "posts" })', "Query.posts"],
    ["options and nothing else", '@Query({ name: "posts" })', "Query.posts"],
    ["a shorthand name", "@Query(() => [Post], { name })", "Query.newest"],
    ["a constant string", "@Mutation(name)", "Mutation.newest"],
    [
      "an options constant",
      "@Subscription(() => Post, options)",
      "Subscription.newest",
    ],
    [
      "options spread from a constant",
      "@Query(() => [Post], { ...options, nullable: true })",
      "Query.newest",
    ],
    [
      "a name from the environment",
      "@Query(() => [Post], { name: process.env.FIELD })",
      "Query.?",
    ],
    ["options from a package", "@Query(() => [Post], shared)", "Query.?"],
    [
      "options spread from a package",
      "@Query(() => [Post], { ...shared })",
      "Query.?",
    ],
  ])("%s", async (_title, decorator, field) => {
    const summaries = await summariesOf({
      app: `
        ${IMPORTS}
        import { shared } from "somewhere";
        class Post {}
        const name = "newest";
        const options = { name: "newest" };
        const posts = () => [Post];
        @Resolver("Author")
        export class AuthorsResolver { ${decorator} read() { return []; } }`,
    });

    expect(fieldsIn(summaries)).toEqual([`${field} AuthorsResolver.read`]);
    expect(
      summaries[0]?.gaps.some(({ description }) =>
        description.includes("does not come to one string"),
      ),
    ).toBe(field.endsWith("?"));
  });
});

describe("the type a resolver's fields are on", () => {
  it.each<[string, string, string, string]>([
    [
      "a class with no decorator",
      "export class Recipe {}",
      "@Resolver(() => Recipe)",
      "Recipe",
    ],
    [
      "a decorator without a name",
      "@ObjectType() export class Recipe {}",
      "@Resolver(() => Recipe)",
      "Recipe",
    ],
    [
      "a decorator with options only",
      '@ObjectType({ description: "a dish" }) export class Recipe {}',
      "@Resolver(() => Recipe)",
      "Recipe",
    ],
    [
      "a name on an object type",
      '@ObjectType("Dish") export class Recipe {}',
      "@Resolver(() => Recipe)",
      "Dish",
    ],
    [
      "a name on an object type passed as it is",
      '@ObjectType("Dish") export class Recipe {}',
      "@Resolver(Recipe)",
      "Dish",
    ],
    [
      "a name before options",
      '@ObjectType("Dish", { description: "a dish" }) export class Recipe {}',
      "@Resolver((of) => Recipe)",
      "Dish",
    ],
    [
      "a name on an interface type",
      '@InterfaceType("Food") export abstract class Recipe {}',
      "@Resolver(() => Recipe)",
      "Food",
    ],
    [
      "a name kept in a constant",
      'const NAME = "Dish"; @ObjectType(NAME) export class Recipe {}',
      "@Resolver(() => Recipe)",
      "Dish",
    ],
    [
      "a name from the environment",
      "@ObjectType(process.env.NAME) export class Recipe {}",
      "@Resolver(() => Recipe)",
      "?",
    ],
    ["a string", "export class Recipe {}", '@Resolver("Dish")', "Dish"],
    ["a constant string", "export class Recipe {}", "@Resolver(DISH)", "Dish"],
  ])("%s", async (_title, model, decorator, type) => {
    const summaries = await summariesOf({
      recipe: `${IMPORTS}\n${model}`,
      app: `
        ${IMPORTS}
        import { Recipe } from "./recipe";
        const DISH = "Dish";
        ${decorator}
        export class RecipesResolver { @ResolveField() cook() { return null; } }`,
    });

    expect(fieldsIn(summaries)).toEqual([`${type}.cook RecipesResolver.cook`]);
  });

  it("goes by the class's own name when the resolver imports it under another", async () => {
    const summaries = await summariesOf({
      recipe: `${IMPORTS}\n@ObjectType() export class Recipe {}`,
      app: `
        ${IMPORTS}
        import { Recipe as Model } from "./recipe";
        @Resolver(() => Model)
        export class RecipesResolver { @ResolveField() cook() { return null; } }`,
    });

    expect(fieldsIn(summaries)).toEqual(["Recipe.cook RecipesResolver.cook"]);
  });

  it("goes by the name the resolver writes for a class from a package", async () => {
    const summaries = await summariesOf({
      app: `
        ${IMPORTS}
        import { Recipe } from "somewhere";
        @Resolver(() => Recipe)
        export class RecipesResolver { @ResolveField() cook() { return null; } }`,
    });

    expect(fieldsIn(summaries)).toEqual(["Recipe.cook RecipesResolver.cook"]);
  });

  it.each<[string, string, string, string]>([
    [
      "passes the type on",
      "(type: TypeFunction) => applyDecorators(Resolver(type))",
      "@Own(() => Recipe)",
      "Recipe",
    ],
    [
      "passes its second argument on",
      "(tag: string, type: TypeFunction) => applyDecorators(SetMetadata(tag, 1), Resolver(type))",
      '@Own("tag", () => Recipe)',
      "Recipe",
    ],
    [
      "makes the type function itself",
      "(model: unknown) => applyDecorators(Resolver(() => model))",
      "@Own(Recipe)",
      "Recipe",
    ],
    [
      "works the name out",
      "(name: string) => applyDecorators(Resolver(`${name}Type`))",
      '@Own("Recipe")',
      "RecipeType",
    ],
    [
      "picks a call by whether there is a type",
      "(type?: TypeFunction) => applyDecorators(type ? Resolver(type) : Resolver())",
      "@Own(() => Recipe)",
      "Recipe",
    ],
    [
      "has a default type",
      "(type: TypeFunction = () => Recipe) => applyDecorators(Resolver(type))",
      "@Own()",
      "Recipe",
    ],
    [
      "is given no type",
      "(type?: TypeFunction) => applyDecorators(Resolver(type))",
      "@Own()",
      "?",
    ],
    [
      "takes the type in an object",
      "({ type }: { type: TypeFunction }) => applyDecorators(Resolver(type))",
      "@Own({ type: () => Recipe })",
      "?",
    ],
  ])(
    "reads a project's own resolver decorator that %s",
    async (_title, own, applied, type) => {
      const summaries = await summariesOf({
        recipe: `${IMPORTS}\n@ObjectType() export class Recipe {}`,
        own: `
        import { applyDecorators, SetMetadata } from "@nestjs/common";
        import { Resolver } from "@nestjs/graphql";
        import { Recipe } from "./recipe";
        type TypeFunction = () => unknown;
        export const Own = ${own};`,
        app: `
        ${IMPORTS}
        import { Own } from "./own";
        import { Recipe } from "./recipe";
        ${applied}
        export class RecipesResolver { @ResolveField() cook() { return null; } }`,
      });

      expect(fieldsIn(summaries)).toEqual([
        `${type}.cook RecipesResolver.cook`,
      ]);
    },
  );

  it("leaves a decorator of the project's own with the same name alone", async () => {
    const summaries = await summariesOf({
      own: "export const ObjectType = (label: string): ClassDecorator => () => {};",
      app: `
        import { ResolveField, Resolver } from "@nestjs/graphql";
        import { ObjectType } from "./own";
        @ObjectType("a dish") class Recipe {}
        @Resolver(() => Recipe)
        export class RecipesResolver { @ResolveField() cook() { return null; } }`,
    });

    expect(fieldsIn(summaries)).toEqual(["Recipe.cook RecipesResolver.cook"]);
  });
});
