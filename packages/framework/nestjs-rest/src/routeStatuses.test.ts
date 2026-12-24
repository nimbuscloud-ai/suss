import { describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { createTestProject } from "@suss/test-project";

import { nestjsRestFramework } from "./index.js";

const COMMON = `
  export declare enum HttpStatus { CREATED = 201, MOVED_PERMANENTLY = 301, FORBIDDEN = 403 }
  export declare function applyDecorators(...decorators: unknown[]): ClassDecorator & MethodDecorator;
  export declare function Controller(path?: string): ClassDecorator;
  export declare function Get(path?: string): MethodDecorator;
  export declare function Post(path?: string): MethodDecorator;
  export declare function HttpCode(status: number): MethodDecorator;
  export declare function Redirect(url?: string, status?: number): MethodDecorator;
  export declare function Res(options?: { passthrough: boolean }): ParameterDecorator;
  export declare class HttpException extends Error { constructor(body: unknown, status: number, options?: object); }
`;

const OWN = `
  import { applyDecorators, Get, HttpCode, Redirect } from "@nestjs/common";
  import { Acme } from "acme-kit";
  import { settings } from "./settings";
  export const Moved = (url: string) => applyDecorators(Redirect(url, 308), Acme());
  export const Quiet = () => HttpCode(204);
  export const Either = (loud: boolean) => (loud ? HttpCode(200) : HttpCode(204));
  export const Configured = () => HttpCode(settings.created);
  export const Gone = 410;
`;

const IMPORTS = `
  import { Controller, Get, HttpCode, HttpException, HttpStatus, Post, Redirect, Res } from "@nestjs/common";
  import type { Response } from "express";
  import { Configured, Either, Gone, Moved, Quiet } from "./own";
  import { settings } from "./settings";
  import { links } from "./links";
`;

/** What each response of a one-method controller sends: a status, or the text of one suss can't settle. */
async function statusesOf(
  member: string,
  { installed = true } = {},
): Promise<(number | string)[]> {
  const project = createTestProject();
  if (installed) {
    project.createSourceFile("/node_modules/@nestjs/common/index.d.ts", COMMON);
  }
  project.createSourceFile(
    "/node_modules/acme-kit/index.d.ts",
    "export declare function Acme(): MethodDecorator;",
  );
  project.createSourceFile(
    "/app/settings.ts",
    "export const settings = { created: Number(process.env.CREATED) };",
  );
  project.createSourceFile(
    "/app/links.ts",
    "export declare const links: { find(id: string): Promise<{ url: string; statusCode?: number }> };",
  );
  project.createSourceFile("/app/own.ts", OWN);
  project.createSourceFile(
    "/app/pages.controller.ts",
    `${IMPORTS}\n@Controller("pages")\nexport class PagesController {\n${member}\n}`,
  );
  const summaries = await createTypeScriptAdapter({
    project,
    frameworks: [nestjsRestFramework()],
    includeReachable: false,
  }).extractAll();
  const route = summaries.find((one) => one.kind === "handler");
  return (route?.transitions ?? []).map(({ output }) => {
    if (output.type !== "response") {
      return output.type;
    }
    const status = output.statusCode;
    if (status?.type === "literal") {
      return Number(status.value);
    }
    return status?.type === "unresolved" ? status.sourceText : "none";
  });
}

describe("the status of a NestJS route that redirects", () => {
  it.each([
    ["the decorator's status", '@Get() @Redirect("/docs", 301) go() {}', [301]],
    ["302 when it gives none", '@Get() @Redirect("/docs") go() {}', [302]],
    ["302 on a POST", '@Post() @Redirect("/docs") go() {}', [302]],
    [
      "a status written as the library's constant",
      '@Get() @Redirect("/docs", HttpStatus.MOVED_PERMANENTLY) go() {}',
      [301],
    ],
    [
      "the redirect's over the one @HttpCode sets, whichever is on top",
      '@Get() @HttpCode(204) @Redirect("/docs", 301) go() {}',
      [301],
    ],
    [
      "the redirect's under @HttpCode",
      '@Get() @Redirect("/docs", 301) @HttpCode(204) go() {}',
      [301],
    ],
    [
      "a status that doesn't settle as it is written",
      '@Get() @Redirect("/docs", settings.created) go() {}',
      ["settings.created"],
    ],
    [
      "the status in the object the handler returns",
      '@Get() @Redirect("/docs", 302) go() { return { url: "/v5", statusCode: 301 }; }',
      [301],
    ],
    [
      "the decorator's for an object with no status in it",
      '@Get() @Redirect("/docs", 301) go() { return { url: "/v5" }; }',
      [301],
    ],
    [
      "each return's own status",
      `@Get() @Redirect("/docs", 302) go(@Res({ passthrough: true }) res: Response) {
        if (res.locals.old) { return { url: "/v5", statusCode: 307 }; }
      }`,
      [307, 302],
    ],
    [
      "each arm's own status when the handler returns a choice",
      '@Get() @Redirect("/docs") go(old: boolean) { return old ? { url: "/v5", statusCode: 301 } : undefined; }',
      [301, 302],
    ],
    [
      "an unread status for an object suss can't read",
      '@Get() @Redirect("/docs", 301) go(id: string) { return links.find(id); }',
      ["links.find(id).statusCode"],
    ],
    [
      "an unread status for a field that doesn't settle",
      '@Get() @Redirect("/docs", 301) go(code: number) { return { url: "/v5", statusCode: code }; }',
      ["statusCode"],
    ],
    [
      "the redirect a project's own decorator makes",
      '@Get() @Moved("/docs") go() {}',
      [308],
    ],
    [
      "the redirect's over one the handler sets on the response",
      '@Get() @Redirect("/docs", 301) go(@Res({ passthrough: true }) res: Response) { res.status(202); }',
      [301],
    ],
  ])("sends %s", async (_what, member, expected) => {
    expect(await statusesOf(member)).toEqual(expected);
  });
});

describe("the status a decorator on a NestJS route sets", () => {
  it.each([
    [
      "stays as written when it doesn't settle",
      "@Post() @HttpCode(settings.created) add() { return 1; }",
      ["settings.created"],
    ],
    [
      "comes through a project's own decorator",
      "@Post() @Quiet() add() { return 1; }",
      [204],
    ],
    [
      "stays as written when the project's own decorator can't settle it",
      "@Post() @Configured() add() { return 1; }",
      ["settings.created"],
    ],
    [
      "is unread when the project's own decorator picks one of two",
      "@Post() @Either(loud) add() { return 1; }",
      ["@Either(loud)"],
    ],
  ])("%s", async (_what, member, expected) => {
    expect(await statusesOf(member)).toEqual(expected);
  });
});

describe("the status of new HttpException(body, status)", () => {
  it.each([
    ['throw new HttpException("no", 403);', [403]],
    ['throw new HttpException("no", HttpStatus.FORBIDDEN);', [403]],
    ["throw new HttpException({ code: 7 }, Gone, { cause: 1 });", [410]],
    ['throw new HttpException("no", settings.created);', ["settings.created"]],
  ])("%s", async (body, expected) => {
    expect(await statusesOf(`@Get() read() { ${body} }`)).toEqual(expected);
  });

  it("reads HttpStatus.FORBIDDEN when @nestjs/common isn't installed", async () => {
    const member =
      '@Get() read() { throw new HttpException("no", HttpStatus.FORBIDDEN); }';
    expect(await statusesOf(member, { installed: false })).toEqual([403]);
  });
});
