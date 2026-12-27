/**
 * The statuses Nest's own pipes send. They come from routes like these in
 * running apps, on NestJS 10.4.22, 11.2.15 and 12.7.6 with class-validator
 * 0.15.1. `ParseDatePipe` ran on 12.7.6, and NestJS 10 doesn't export it.
 */

import { InMemoryFileSystemHost, Project } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { readRefusedInputs, readWrapperMetadata } from "@suss/behavioral-ir";
import { createTestProject } from "@suss/test-project";

import { nestjsRestFramework } from "./index.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const DTOS = `
  import { ApiProperty, PartialType } from "@nestjs/swagger";
  import { Type } from "class-transformer";
  import { Allow, IsOptional, IsString } from "class-validator";
  import { Column } from "typeorm";
  import { BaseDto } from "some-dtos";
  export class CreateCat { @IsString() name!: string; }
  export class CreateKitten extends CreateCat { age!: number; }
  export class UpdateCat extends PartialType(CreateCat) {}
  export class Page<T> { @IsString() cursor!: string; rows!: T[]; }
  export class PlainCat { @ApiProperty() @Type(() => String) name!: string; }
  export class OpenCat { @Allow() name!: string; @IsOptional() age?: number; }
  export class UpdatePlain extends PartialType(PlainCat) {}
  export class CatRow { @Column() name!: string; }
  export class Outside extends BaseDto {}
  export interface CatFilter { name: string }
  export { BuiltCat } from "./built";
`;

const IMPORTS = `
  import * as common from "@nestjs/common";
  import {
    Body, Controller, createParamDecorator, DefaultValuePipe, Get, HttpStatus, MaxFileSizeValidator, NotFoundException,
    Param, ParseArrayPipe, ParseBoolPipe, ParseDatePipe, ParseEnumPipe, ParseFilePipe, ParseFilePipeBuilder,
    ParseFloatPipe, ParseIntPipe, ParseUUIDPipe, Post, Query, UploadedFile, UseFilters, UsePipes, ValidationPipe,
  } from "@nestjs/common";
  import {
    BuiltCat, CatFilter, CatRow, CreateCat, CreateKitten, OpenCat, Outside, Page, PlainCat, UpdateCat, UpdatePlain,
  } from "./dtos";
  import type { CreateCat as CatType } from "./dtos";
  import { given } from "./given";
  enum Colour { Red = "red" }
  const UNPROCESSABLE = { errorHttpStatusCode: HttpStatus.UNPROCESSABLE_ENTITY };
  const TeapotPipe = new ParseIntPipe({ errorHttpStatusCode: 418 });
  const CatId = () => Param("id", new ParseIntPipe({ errorHttpStatusCode: 404 }));
  const IdWith = (status: number) => Param("id", new ParseIntPipe({ errorHttpStatusCode: status }));
  const Cat = createParamDecorator((_, context) => context.switchToHttp().getRequest().body);
  const files = new ParseFilePipeBuilder().addMaxSizeValidator({ maxSize: 1 });
`;

interface App {
  /** The range package.json has for `@nestjs/common`, or null for no package.json. */
  version?: string | null;
  files?: Record<string, string>;
  /** The options in the app's tsconfig. Without them it has no tsconfig. */
  compilerOptions?: NullOptions | undefined;
}

type NullOptions = Partial<
  Record<"strict" | "strictNullChecks", boolean | undefined>
>;

function projectWithTsconfig(compilerOptions: NullOptions): Project {
  const fileSystem = new InMemoryFileSystemHost();
  fileSystem.writeFileSync(
    "/app/tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        types: [],
        module: "nodenext",
        experimentalDecorators: true,
        ...compilerOptions,
      },
    }),
  );
  return new Project({ fileSystem, tsConfigFilePath: "/app/tsconfig.json" });
}

async function routeOf(
  members: string,
  { version = "^11.0.0", files = {}, compilerOptions }: App = {},
): Promise<BehavioralSummary | undefined> {
  const project =
    compilerOptions === undefined
      ? createTestProject()
      : projectWithTsconfig(compilerOptions);
  const app: Record<string, string> = {
    "dtos.ts": DTOS,
    "given.ts": "export declare const given: any;",
    "built.d.ts": "export declare class BuiltCat { name: string; }",
    "cats.controller.ts": `${IMPORTS}
      @Controller("cats") export class CatsController { ${members} }`,
    ...files,
  };
  for (const [name, text] of Object.entries(app)) {
    project.createSourceFile(`/app/${name}`, text);
  }
  if (version !== null) {
    project
      .getFileSystem()
      .writeFileSync(
        "/app/package.json",
        JSON.stringify({ dependencies: { "@nestjs/common": version } }),
      );
  }
  const summaries = await createTypeScriptAdapter({
    project,
    frameworks: [nestjsRestFramework()],
    includeReachable: false,
  }).extractAll();
  return summaries.find((one) => one.kind === "handler");
}

/** What the pipes on the class's one route send, with `maybe` for a status at low confidence. */
async function sentBy(members: string, app?: App): Promise<string[]> {
  const route = await routeOf(members, app);
  return (route?.transitions ?? []).flatMap((transition) => {
    const from = readWrapperMetadata(transition)?.from;
    const { output, confidence } = transition;
    if (from === undefined || output.type !== "response") {
      return [];
    }
    const status =
      output.statusCode?.type === "literal"
        ? String(output.statusCode.value)
        : `(${output.statusCode?.type === "unresolved" ? output.statusCode.sourceText : ""})`;
    const maybe = confidence?.level === "low" ? " maybe" : "";
    return [`${from.name.replace("pipe ", "")} ${status}${maybe}`];
  });
}

describe("the pipes NestJS has for one value", () => {
  it.each([
    ["a class", '@Param("id", ParseIntPipe) id: number', ["ParseIntPipe 400"]],
    [
      "one the code makes",
      '@Param("id", new ParseIntPipe()) id: number',
      ["ParseIntPipe 400"],
    ],
    [
      "one through a namespace import",
      '@Param("id", new common.ParseIntPipe()) id: number',
      ["ParseIntPipe 400"],
    ],
    [
      "a status by its name",
      '@Param("id", new ParseIntPipe({ errorHttpStatusCode: HttpStatus.NOT_ACCEPTABLE })) id: number',
      ["ParseIntPipe 406"],
    ],
    [
      "a status by its number",
      '@Param("id", new ParseIntPipe({ errorHttpStatusCode: 422 })) id: number',
      ["ParseIntPipe 422"],
    ],
    [
      "options in a constant",
      '@Param("id", new ParseIntPipe(UNPROCESSABLE)) id: number',
      ["ParseIntPipe 422"],
    ],
    [
      "options spread into others",
      '@Param("id", new ParseIntPipe({ ...UNPROCESSABLE, optional: true })) id: number',
      ["ParseIntPipe 422"],
    ],
    [
      "a pipe in a constant",
      '@Param("id", TeapotPipe) id: number',
      ["ParseIntPipe 418"],
    ],
    [
      "one a project's decorator lists",
      "@CatId() id: number",
      ["ParseIntPipe 404"],
    ],
    [
      "a status passed to a project's decorator",
      "@IdWith(409) id: number",
      ["ParseIntPipe 409"],
    ],
    [
      "two with a status each",
      '@Param("id", ParseIntPipe) id: number, @Query("page", new ParseIntPipe({ errorHttpStatusCode: 422 })) page: number',
      ["ParseIntPipe 400", "ParseIntPipe 422"],
    ],
    [
      "the same one twice",
      '@Param("id", ParseIntPipe) id: number, @Query("page", ParseIntPipe) page: number',
      ["ParseIntPipe 400"],
    ],
    [
      "one after a default",
      '@Query("page", new DefaultValuePipe(1), ParseIntPipe) page: number',
      ["ParseIntPipe 400"],
    ],
    [
      "nothing for a default",
      '@Query("page", new DefaultValuePipe(1)) page: number',
      [],
    ],
    [
      "each of the others",
      '@Query("a", ParseBoolPipe) a: boolean, @Query("b", ParseFloatPipe) b: number, @Query("c", new ParseUUIDPipe({ version: "4" })) c: string, @Query("d", ParseDatePipe) d: Date',
      [
        "ParseBoolPipe 400",
        "ParseFloatPipe 400",
        "ParseUUIDPipe 400",
        "ParseDatePipe 400",
      ],
    ],
    [
      "a list",
      '@Query("ids", new ParseArrayPipe({ items: Number })) ids: number[]',
      ["ParseArrayPipe 400"],
    ],
    [
      "an enum",
      '@Query("colour", new ParseEnumPipe(Colour)) colour: Colour',
      ["ParseEnumPipe 400"],
    ],
    [
      "an enum with a status",
      '@Query("colour", new ParseEnumPipe(Colour, { errorHttpStatusCode: 409 })) colour: Colour',
      ["ParseEnumPipe 409"],
    ],
  ])("sends what NestJS does for %s", async (_, parameters, expected) => {
    expect(await sentBy(`@Get(":id") go(${parameters}) { return 1; }`)).toEqual(
      expected,
    );
  });

  it.each([
    [
      "options from code it can't read",
      '@Param("id", new ParseIntPipe(given)) id: number',
      ["ParseIntPipe 400 maybe"],
    ],
    [
      "a status it can't read",
      '@Param("id", new ParseIntPipe({ errorHttpStatusCode: given })) id: number',
      ["ParseIntPipe 400 maybe"],
    ],
    [
      "an exception the project makes",
      '@Param("id", new ParseIntPipe({ exceptionFactory: () => new NotFoundException() })) id: number',
      ["ParseIntPipe (exceptionFactory)"],
    ],
  ])("says it can't tell for %s", async (_, parameters, expected) => {
    expect(await sentBy(`@Get(":id") go(${parameters}) { return 1; }`)).toEqual(
      expected,
    );
  });

  it("gives the request as the condition, and the class NestJS throws", async () => {
    const route = await routeOf(
      '@Get(":id") go(@Param("id", new ParseIntPipe({ errorHttpStatusCode: 422 })) id: number) { return 1; }',
    );
    const when = "a value in the request isn't an integer";
    expect(route?.transitions[0].conditions).toMatchObject([
      { type: "opaque", sourceText: when },
    ]);
    const [pipe] = (route && readWrapperMetadata(route)?.applied) ?? [];
    expect(pipe.library).toEqual({
      refuses: [
        {
          when,
          status: 422,
          raised: {
            exceptionType: "@nestjs/common.UnprocessableEntityException",
            exceptionAncestors: [
              "@nestjs/common.HttpException",
              "globalThis.Error",
            ],
            statusFields: { status: 422 },
          },
        },
      ],
    });
    expect(route?.gaps).toEqual([]);
  });
});

describe("the pipes NestJS has for a file", () => {
  it.each([
    ["no options", "new ParseFilePipe()", ["ParseFilePipe 400"]],
    [
      "a status",
      "new ParseFilePipe({ errorHttpStatusCode: 415 })",
      ["ParseFilePipe 415"],
    ],
    [
      "a validator",
      "new ParseFilePipe({ validators: [new MaxFileSizeValidator({ maxSize: 1 })] })",
      ["ParseFilePipe 400", "ParseFilePipe 400"],
    ],
    [
      "a file that may be missing",
      "new ParseFilePipe({ fileIsRequired: false })",
      [],
    ],
    [
      "a builder",
      "new ParseFilePipeBuilder().addMaxSizeValidator({ maxSize: 1 }).build({ ...UNPROCESSABLE })",
      ["ParseFilePipeBuilder 422", "ParseFilePipeBuilder 422"],
    ],
    [
      "a builder in a constant",
      "files.build({ fileIsRequired: false })",
      ["ParseFilePipeBuilder 400"],
    ],
  ])("sends what NestJS does for %s", async (_, pipe, expected) => {
    expect(
      await sentBy(`@Post() go(@UploadedFile(${pipe}) file: object) {}`),
    ).toEqual(expected);
  });
});

describe("NestJS's ValidationPipe", () => {
  const body = (type: string, options = "") =>
    `@Post() go(@Body(new ValidationPipe(${options})) cat: ${type}) {}`;
  const SENT = ["ValidationPipe 400"];

  it.each([
    ["a class with rules", body("CreateCat"), SENT],
    [
      "a status",
      body("CreateCat", "{ errorHttpStatusCode: 422, whitelist: true }"),
      ["ValidationPipe 422"],
    ],
    ["rules it inherits", body("CreateKitten"), SENT],
    ["rules copied from another class", body("UpdateCat"), SENT],
    ["a class with a type argument", body("Page<string>"), SENT],
    [
      "one on the method",
      "@Post() @UsePipes(new ValidationPipe()) go(@Body() cat: CreateCat) {}",
      SENT,
    ],
    [
      "a class on the method",
      "@Post() @UsePipes(ValidationPipe) go(@Body() cat: CreateCat) {}",
      SENT,
    ],
    ["nothing for a class without rules", body("PlainCat"), []],
    ["nothing for a class whose decorators check nothing", body("OpenCat"), []],
    ["nothing for a copy of a class without rules", body("UpdatePlain"), []],
    [
      "a class without rules when no other field is allowed",
      body("PlainCat", "{ whitelist: true, forbidNonWhitelisted: true }"),
      SENT,
    ],
    [
      "nothing for a class without rules when only `forbidNonWhitelisted` is set",
      body("PlainCat", "{ forbidNonWhitelisted: true }"),
      [],
    ],
    [
      "nothing for a class without rules when `whitelist` is off",
      body("PlainCat", "{ whitelist: false, forbidNonWhitelisted: true }"),
      [],
    ],
    [
      "a class without rules when unknown values are forbidden",
      body("PlainCat", "{ forbidUnknownValues: true }"),
      SENT,
    ],
    ["nothing for an interface", body("CatFilter"), []],
    ["nothing for a list", body("CreateCat[]"), []],
    ["nothing for a type that is gone when the code runs", body("CatType"), []],
    [
      "nothing for a project's own parameter decorator",
      "@Post() go(@Cat(new ValidationPipe()) cat: CreateCat) {}",
      [],
    ],
  ])("sends what NestJS does for %s", async (_, members, expected) => {
    expect(await sentBy(members)).toEqual(expected);
  });

  it.each([
    ["a decorator that may check the field", body("CatRow")],
    ["a class it has no source for", body("Outside")],
    ["a class in a declaration file", body("BuiltCat")],
    [
      "a class the options give",
      body("CatFilter", "{ expectedType: CreateCat }"),
    ],
    [
      "a project's own parameter decorator when the options include it",
      "@Post() go(@Cat(new ValidationPipe({ validateCustomDecorators: true })) cat: CreateCat) {}",
    ],
    [
      "a class without rules when `whitelist` isn't readable",
      body("PlainCat", "{ whitelist: given, forbidNonWhitelisted: true }"),
    ],
  ])("says it can't tell for %s", async (_, members) => {
    expect(await sentBy(members)).toEqual(["ValidationPipe 400 maybe"]);
  });

  // With strictNullChecks, TypeScript writes `Object` for `CreateCat | null`,
  // and the pipe checks nothing.
  it.each([
    ["CreateCat | null", { strict: false }, SENT],
    ["CreateCat | undefined", { strictNullChecks: false }, SENT],
    ["CreateCat | null", { strict: true }, []],
    ["CreateCat | undefined", { strictNullChecks: true }, []],
    ["CreateCat | null", { strict: true, strictNullChecks: false }, SENT],
    ["CreateCat | null", {}, ["ValidationPipe 400 maybe"]],
    ["CreateCat | null", undefined, ["ValidationPipe 400 maybe"]],
    ["PlainCat | null", undefined, []],
    ["CreateCat", { strict: true }, SENT],
    ["CreateCat | CreateKitten", { strict: false }, []],
  ])(
    "sends what NestJS does for %s with %j",
    async (type, compilerOptions, expected) => {
      expect(await sentBy(body(type), { compilerOptions })).toEqual(expected);
    },
  );

  it("checks an optional parameter whatever the tsconfig says", async () => {
    const optional =
      "@Post() go(@Body(new ValidationPipe()) cat?: CreateCat) {}";
    expect(
      await sentBy(optional, { compilerOptions: { strict: true } }),
    ).toEqual(SENT);
  });

  it("gives the tsconfig option as the reason it can't tell", async () => {
    const route = await routeOf(body("CreateCat | null"));
    const reasons = route?.transitions.flatMap(
      ({ confidence }) => confidence?.reason ?? [],
    );
    expect(reasons).toEqual([
      "`CreateCat` or nothing is checked only without `strictNullChecks`, and suss couldn't tell whether that is on",
    ]);
  });

  it.each([
    [
      "main.ts",
      `import { NestFactory } from "@nestjs/core";
       import { ValidationPipe } from "@nestjs/common";
       import { CatsController } from "./cats.controller";
       const app = await NestFactory.create({ c: CatsController });
       app.useGlobalPipes(new ValidationPipe({ errorHttpStatusCode: 422 }));`,
      ["ValidationPipe 422"],
    ],
    [
      "app.module.ts",
      `import { Module, ValidationPipe } from "@nestjs/common";
       import { APP_PIPE } from "@nestjs/core";
       @Module({ providers: [{ provide: APP_PIPE, useClass: ValidationPipe }] })
       export class AppModule {}`,
      SENT,
    ],
  ])(
    "counts on every route when %s registers it",
    async (file, text, expected) => {
      const files = { [file]: text };
      expect(
        await sentBy("@Post() go(@Body() cat: CreateCat) {}", { files }),
      ).toEqual(expected);
      expect(
        await sentBy("@Post() go(@Body() cat: PlainCat) {}", { files }),
      ).toEqual([]);
    },
  );
});

describe("the parts of the request a pipe's status is for", () => {
  /** For each status a pipe sends on the route. */
  async function refusedFor(members: string) {
    const route = await routeOf(members);
    return (route?.transitions ?? [])
      .filter((one) => readWrapperMetadata(one)?.from !== undefined)
      .map(readRefusedInputs);
  }

  it.each([
    [
      "a path parameter",
      '@Param("id", ParseIntPipe) id: number',
      ["pathParams"],
    ],
    ["a query", '@Query("page", ParseIntPipe) page: number', ["queryParams"]],
    ["one a project's decorator lists", "@CatId() id: number", ["pathParams"]],
    [
      "a class for the whole path",
      "@Param(new ValidationPipe()) cat: CreateCat",
      ["pathParams"],
    ],
    [
      "the same one on two parts",
      '@Param("id", ParseIntPipe) id: number, @Query("page", ParseIntPipe) page: number',
      ["pathParams", "queryParams"],
    ],
    [
      "a project's own kind of parameter",
      "@Cat(ParseIntPipe) id: number",
      ["unread"],
    ],
  ])("are there for %s", async (_, parameters, parts) => {
    expect(await refusedFor(`@Get(":id") go(${parameters}) {}`)).toEqual([
      parts,
    ]);
  });

  it.each([
    [
      "a class with rules",
      "@Param() id: PlainCat, @Body() cat: CreateCat",
      "",
      ["requestBody"],
    ],
    [
      "two of them",
      "@Query() q: CreateKitten, @Body() cat: CreateCat",
      "",
      ["queryParams", "requestBody"],
    ],
    [
      "one suss couldn't read beside it",
      "@Param() id: CreateCat, @Body() cat: Outside",
      "",
      ["pathParams", "unread"],
    ],
    [
      "one without rules, when an option refuses it too",
      "@Param() id: CreateCat, @Body() cat: PlainCat",
      "{ forbidUnknownValues: true }",
      ["pathParams", "requestBody"],
    ],
    [
      "one without rules, when suss couldn't read that option",
      "@Param() id: CreateCat, @Body() cat: PlainCat",
      "{ forbidUnknownValues: given }",
      ["pathParams", "unread"],
    ],
    [
      "an option that checks other values",
      "@Param() id: CreateCat",
      "{ validateCustomDecorators: true }",
      ["pathParams", "unread"],
    ],
  ])(
    "are there for a pipe on the whole route and %s",
    async (_, parameters, options, parts) => {
      expect(
        await refusedFor(
          `@Post(":id") @UsePipes(new ValidationPipe(${options})) go(${parameters}) {}`,
        ),
      ).toEqual([parts]);
    },
  );
});

describe("a NestJS version the pack doesn't list", () => {
  const PARSED = '@Get(":id") go(@Param("id", ParseIntPipe) id: number) {}';

  it.each([
    ["an older one", "^7.6.0", []],
    ["a newer one", "^13.0.0", []],
    ["a range that admits others", ">=7", ["ParseIntPipe 400"]],
    ["no package.json", null, ["ParseIntPipe 400"]],
  ])("reads %s", async (_, version, expected) => {
    expect(await sentBy(PARSED, { version })).toEqual(expected);
  });

  it("leaves a gap where the version is outside every range", async () => {
    const route = await routeOf(PARSED, { version: "^7.6.0" });
    expect(route?.gaps.map(({ description }) => description)).toEqual([
      expect.stringContaining("The pipe ParseIntPipe runs before this route"),
    ]);
  });
});
