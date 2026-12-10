import path from "node:path";

import { describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import expressFramework from "@suss/framework-express";
import nestjsRestFramework from "@suss/framework-nestjs-rest";
import { createDecoratorFixtureProject } from "@suss/test-project";

const DIR = "/virtual/thrown-status-across-packs";

const COMMON = `
export const Controller: (...args: unknown[]) => ClassDecorator;
export const Get: (...args: unknown[]) => MethodDecorator;
export const Param: (...args: unknown[]) => ParameterDecorator;
`;

describe("the status a thrown value's fields set, in a run with more than one framework", () => {
  it("is sent on a route of the framework that sends those fields, and not on a NestJS route", async () => {
    const project = createDecoratorFixtureProject(DIR);
    project.createSourceFile(
      path.join(DIR, "node_modules/@nestjs/common/index.d.ts"),
      COMMON,
    );
    project.createSourceFile(
      path.join(DIR, "app.controller.ts"),
      `
import { Controller, Get, Param } from "@nestjs/common";

class ConflictError extends Error {
  status = 409;
}

export class ItemsService {
  claim(id: string) {
    if (id === "taken") {
      throw new ConflictError("taken");
    }
    return { id };
  }
}

@Controller("items")
export class ItemsController {
  constructor(private readonly items: ItemsService) {}

  @Get(":id")
  claim(@Param("id") id: string) {
    return this.items.claim(id);
  }
}
`,
    );

    const summaries = await createTypeScriptAdapter({
      project,
      frameworks: [nestjsRestFramework(), expressFramework()],
    }).extractAll();
    const route = summaries.find(
      (one) => one.identity.boundaryBinding?.semantics?.name === "rest",
    );

    const statuses = (route?.transitions ?? []).flatMap((transition) =>
      transition.output.type === "response" &&
      transition.output.statusCode?.type === "literal"
        ? [transition.output.statusCode.value]
        : [],
    );
    expect(statuses).toEqual([200]);
  });
});
