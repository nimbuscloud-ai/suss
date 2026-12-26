import path from "node:path";

import { describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { CATCH_ENTRY_TEXT, readWrapperMetadata } from "@suss/behavioral-ir";
import { createDecoratorFixtureProject } from "@suss/test-project";

import { nestjsRestFramework } from "./index.js";

import type { Predicate, Transition } from "@suss/behavioral-ir";

const DIR = "/virtual/nest-caught";

const COMMON = `
export const Controller: (...args: unknown[]) => ClassDecorator;
export const Get: (...args: unknown[]) => MethodDecorator;
export const Injectable: () => ClassDecorator;
export declare class HttpException extends Error {
  constructor(...args: unknown[]);
}
export declare class NotFoundException extends HttpException {}
export declare class ConflictException extends HttpException {}
`;

const SERVICE = `
import { Injectable, NotFoundException } from "@nestjs/common";

@Injectable()
export class ItemsService {
  find(id: string): string {
    if (id === "gone") {
      throw new NotFoundException();
    }
    return id;
  }

  async fetch(id: string): Promise<string> {
    if (id === "gone") {
      throw new NotFoundException();
    }
    return id;
  }
}
`;

/** The statuses a route with this body sends, each marked when a handler around it may stop it. */
async function responses(body: string): Promise<string[]> {
  return (await transitionsOf(body)).map(statusOf);
}

/** Each status, as in `responses`, beside the conditions on its path. */
async function outcomes(body: string): Promise<[string, Predicate[]][]> {
  return (await transitionsOf(body)).map((transition) => [
    statusOf(transition),
    transition.conditions,
  ]);
}

function statusOf(transition: Transition): string {
  const { output } = transition;
  const status =
    output.type === "response" && output.statusCode?.type === "literal"
      ? String(output.statusCode.value)
      : output.type;
  return readWrapperMetadata(transition)?.catchUncertain === true
    ? `${status} maybe`
    : status;
}

async function transitionsOf(body: string): Promise<Transition[]> {
  const project = createDecoratorFixtureProject(DIR);
  project.createSourceFile(
    path.join(DIR, "node_modules/@nestjs/common/index.d.ts"),
    COMMON,
  );
  project.createSourceFile(path.join(DIR, "items.service.ts"), SERVICE);
  project.createSourceFile(
    path.join(DIR, "items.controller.ts"),
    `
import { Controller, Get, ConflictException, HttpException, NotFoundException } from "@nestjs/common";
import { ItemsService } from "./items.service";

@Controller("items")
export class ItemsController {
  constructor(private readonly items: ItemsService) {}

  @Get()
  async view(id: string) {
    ${body}
  }
}
`,
  );
  const summaries = await createTypeScriptAdapter({
    project,
    frameworks: [nestjsRestFramework()],
  }).extractAll();
  const view = summaries.find((one) => one.identity.name.endsWith("view"));
  return [...(view?.transitions ?? [])];
}

const sorted = (statuses: string[]) => [...statuses].sort();

describe("a NestJS route with a loop that never ends", () => {
  it.each([
    [
      "sends what its return and its throw send",
      `for (let attempt = 1; ; attempt++) {
         try {
           return { stored: await this.items.count() };
         } catch (error) {
           if (attempt < 3) { continue; }
           throw new ConflictException();
         }
       }`,
      ["200", "409"],
    ],
    [
      "sends the empty response after a break, beside the one of its return",
      `while (true) {
         const count = await this.items.count();
         if (count === 0) { break; }
         if (count > 3) { return { stored: count }; }
       }`,
      ["200", "200"],
    ],
    [
      "sends what is written after the loop when a break gets there",
      `while (true) {
         const count = await this.items.count();
         if (count === 0) { break; }
         if (count > 3) { return { stored: count }; }
       }
       throw new ConflictException();`,
      ["200", "409"],
    ],
    [
      "keeps its one path when nothing ends the loop",
      "while (true) { await this.items.count(); }",
      ["200"],
    ],
  ])("%s", async (_, body, expected) => {
    expect(sorted(await responses(body))).toEqual(expected);
  });
});

describe("what a NestJS route throws under a try", () => {
  it.each([
    ["return this.items.find(id);", ["200", "404"]],
    [
      'try { return this.items.find(id); } catch { return "none"; }',
      ["200", "200"],
    ],
    [
      'try { return this.items.find(id); } catch (e) { if (e instanceof HttpException) { throw e; } return "none"; }',
      ["200", "200", "404", "throw"],
    ],
    [
      'try { return await this.items.fetch(id); } catch { return "none"; }',
      ["200", "200"],
    ],
    [
      'try { return this.items.fetch(id); } catch { return "none"; }',
      ["200", "200", "404"],
    ],
    ['return this.items.fetch(id).catch(() => "none");', ["200"]],
    [
      'let err: unknown; try { this.items.find(id); } catch (e) { err = e; } if (err) { throw err; } return "none";',
      ["200", "200", "404", "throw", "throw"],
    ],
    [
      'let err: unknown = null; for (const one of [id]) { try { this.items.find(one); } catch (e) { err = err ?? e; } } if (err != null) { throw err; } return "none";',
      ["200", "404", "throw"],
    ],
    [
      'let err: unknown = null; for (const one of [id]) { try { this.items.find(one); } catch (e) { err = e; } } if (err !== null) { throw err; } return "none";',
      ["200", "404", "throw"],
    ],
    [
      'let err: unknown; try { this.items.find(id); } catch (e) { err = e; } if (id === "quiet") { return "quiet"; } if (err) { throw err; } return "none";',
      ["200", "200", "200", "200", "404 maybe", "throw", "throw"],
    ],
    [
      'let err: unknown; try { this.items.find(id); } catch (e) { if (id) { err = e; } } if (err) { throw err; } return "none";',
      ["200", "200", "404 maybe", "throw", "throw"],
    ],
    [
      'try { this.items.find(id); } catch (e) { const err = e; throw err; } return "none";',
      ["200", "404", "throw"],
    ],
  ])("reads %j", async (body, expected) => {
    expect(sorted(await responses(body))).toEqual(sorted(expected));
  });
});

describe("what a NestJS route throws under a try of its own", () => {
  const throwing = (handler: string) =>
    `try { if (id === "x") { throw new NotFoundException(); } return id; } catch${handler}`;
  const isX: Predicate = {
    type: "comparison",
    left: { type: "input", inputRef: "id", path: [] },
    op: "eq",
    right: { type: "literal", value: "x" },
  };
  // Every handler also opens on the path where something else in the try
  // body threw, beside the path from each throw that goes into it.
  const caught: Predicate = {
    type: "opaque",
    sourceText: CATCH_ENTRY_TEXT,
    reason: "complexExpression",
  };
  const conflict: Predicate = {
    type: "typeCheck",
    subject: { type: "unresolved", sourceText: "e" },
    expectedType: "ConflictException",
  };

  it.each<[string, [string, Predicate[]][]]>([
    [
      throwing(' { return "none"; }'),
      [
        ["200", [{ type: "negation", operand: isX }]],
        ["200", [caught]],
        ["200", [isX]],
      ],
    ],
    [
      throwing(
        ' (e) { if (e instanceof ConflictException) { return "none"; } throw e; }',
      ),
      [
        ["200", [{ type: "negation", operand: isX }]],
        ["200", [caught, conflict]],
        // A NotFoundException can't pass the test, but the handler's tests
        // aren't read against the class a throw brings in, so this stays.
        ["200", [isX, conflict]],
        ["throw", [caught, { type: "negation", operand: conflict }]],
        ["404", [isX, { type: "negation", operand: conflict }]],
      ],
    ],
  ])("reads %j", async (body, expected) => {
    expect(await outcomes(body)).toEqual(expected);
  });
});
