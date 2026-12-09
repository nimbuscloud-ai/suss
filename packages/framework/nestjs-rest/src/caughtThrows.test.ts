import path from "node:path";

import { describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { readWrapperMetadata } from "@suss/behavioral-ir";
import { createDecoratorFixtureProject } from "@suss/test-project";

import { nestjsRestFramework } from "./index.js";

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
  return (view?.transitions ?? []).map((transition) => {
    const { output } = transition;
    const status =
      output.type === "response" && output.statusCode?.type === "literal"
        ? String(output.statusCode.value)
        : output.type;
    return readWrapperMetadata(transition)?.catchUncertain === true
      ? `${status} maybe`
      : status;
  });
}

const sorted = (statuses: string[]) => [...statuses].sort();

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
      'try { if (id === "x") { throw new NotFoundException(); } return id; } catch { return "none"; }',
      ["200", "200"],
    ],
    [
      'try { if (id === "x") { throw new NotFoundException(); } return id; } catch (e) { if (e instanceof ConflictException) { return "none"; } throw e; }',
      ["200", "200", "404", "throw"],
    ],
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
