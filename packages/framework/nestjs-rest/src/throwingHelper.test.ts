/**
 * Routes and guards that refuse a request through a function of the app
 * that always throws, with the status in what they pass it.
 */

import { describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { createTestProject } from "@suss/test-project";

import { nestjsRestFramework } from "./index.js";

import type { Transition } from "@suss/behavioral-ir";

const REFUSE = `
  import { HttpException } from "@nestjs/common";
  export interface Refusal { message: string; statusCode: number }
  export function refuse(refusal: Refusal): never {
    const { message, statusCode } = refusal;
    throw new HttpException(message, statusCode);
  }
`;

const NEST = `
  export declare function Controller(path?: string): ClassDecorator;
  export declare function Get(path?: string): MethodDecorator;
  export declare function Injectable(): ClassDecorator;
  export declare function UseGuards(...guards: unknown[]): MethodDecorator & ClassDecorator;
  export declare class HttpException extends Error { constructor(body: unknown, status: number); }
`;

const controller = ({ guard = "", decorators = "", body = "return 1;" }) => `
  import { Controller, Get, Injectable, UseGuards } from "@nestjs/common";
  import { refuse } from "./refuse";
  import { teams } from "./teams";
  ${guard}
  @Controller("teams")
  export class TeamsController {
    @Get() ${decorators} find() { ${body} }
  }
`;

const TEAMS =
  "export declare const teams: { find(id?: string): { name: string } | null };";

/** Another caller of the helper, which passes a status of its own. */
const GONE = `
  import { refuse } from "./refuse";
  export const gone = () => refuse({ message: "gone", statusCode: 410 });
`;

/** Each response of the route, with how many tests its path has. */
async function sentBy(
  written: Parameters<typeof controller>[0],
  otherCaller = GONE,
): Promise<string[]> {
  const project = createTestProject();
  const files = {
    "node_modules/@nestjs/common/index.d.ts": NEST,
    "refuse.ts": REFUSE,
    "gone.ts": otherCaller,
    "teams.ts": TEAMS,
    "teams.controller.ts": controller(written),
  };
  for (const [name, text] of Object.entries(files)) {
    project.createSourceFile(`/app/${name}`, text);
  }
  const summaries = await createTypeScriptAdapter({
    project,
    frameworks: [nestjsRestFramework()],
  }).extractAll();
  const route = summaries.find((one) => one.kind === "handler");
  return (route?.transitions ?? []).map(described).sort();
}

function described({ output, conditions }: Transition): string {
  if (output.type !== "response") {
    return output.type;
  }
  const status = output.statusCode;
  const sent = status?.type === "literal" ? status.value : status?.type;
  return `${sent} after ${conditions.length}`;
}

describe("a route that refuses through a function that always throws", () => {
  const body = `
    const team = teams.find();
    if (!team) { refuse({ message: "no team", statusCode: 404 }); }
    return team;`;

  it("sends its own response only where the call isn't reached", async () => {
    expect(await sentBy({ body })).toEqual([
      "200 after 1",
      "unresolved after 1",
    ]);
  });

  it("sends the status that every call of the function passes", async () => {
    expect(await sentBy({ body }, "export {};")).toEqual([
      "200 after 1",
      "404 after 1",
    ]);
  });

  it("sends a guard's refusal beside its own response", async () => {
    const sent = await sentBy({
      guard: `
        @Injectable()
        export class HasTeam {
          canActivate(): boolean {
            if (!teams.find()) { refuse({ message: "no team", statusCode: 404 }); }
            return true;
          }
        }`,
      decorators: "@UseGuards(HasTeam)",
    });

    expect(sent).toEqual(["200 after 0", "unresolved after 1"]);
  });
});
