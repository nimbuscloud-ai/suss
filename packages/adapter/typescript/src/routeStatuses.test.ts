/**
 * The status each response of a decorated route has: the one a decorator
 * sets, the one in what a redirecting handler returns, and the one an
 * error is made with.
 */

import { describe, expect, it } from "vitest";

import { ACME_PACK, acmeProject } from "./__fixtures__/acmeWeb.js";
import { createTypeScriptAdapter } from "./adapter.js";

const OWN = `
  import { both, Gates, Redirects, Sends } from "@acme/web";
  import { settings } from "./settings";
  export const Moved = (to: string) => both(Redirects(to, 308), Gates());
  export const Quiet = () => Sends(204);
  export const Either = (loud: boolean) => (loud ? Sends(200) : Sends(204));
  export const Configured = () => Sends(settings.created);
`;

/** What each response of a one-method controller sends: a status, or the text of one suss can't settle. */
async function statusesOf(member: string): Promise<(number | string)[]> {
  const { project } = acmeProject(
    `import { Controller, Get, Missing, Post, Redirects, Refused, Sends, Status } from "@acme/web";
     import { Configured, Either, Moved, Quiet } from "./own";
     import { links } from "./links";
     import { settings } from "./settings";
     const TEAPOT = 418;
     @Controller("pages")
     export class Pages { ${member} }`,
    {
      files: {
        "/app/own.ts": OWN,
        "/app/settings.ts":
          "export const settings = { created: Number(process.env.CREATED) };",
        "/app/links.ts":
          "export declare const links: { find(id: string): { to: string; status?: number } };",
      },
    },
  );
  const summaries = await createTypeScriptAdapter({
    project,
    frameworks: [ACME_PACK],
    includeReachable: false,
  }).extractAll();
  const route = summaries.find((one) => one.kind === "handler");
  return (route?.transitions ?? []).map(({ output }) => {
    const status = output.type === "response" ? output.statusCode : null;
    if (status?.type === "literal") {
      return Number(status.value);
    }
    return status?.type === "unresolved" ? status.sourceText : "none";
  });
}

describe("the status a route's decorator sets", () => {
  it.each([
    ["is the method's own without one", "@Post() add() { return 1; }", [201]],
    ["is a number", "@Post() @Sends(204) add() { return 1; }", [204]],
    ["is a constant", "@Post() @Sends(TEAPOT) add() { return 1; }", [418]],
    [
      "is one of the library's constants",
      "@Post() @Sends(Status.GONE) add() { return 1; }",
      [410],
    ],
    [
      "stays as written when it doesn't settle",
      "@Post() @Sends(settings.created) add() { return 1; }",
      ["settings.created"],
    ],
    [
      "comes through a project's own decorator",
      "@Post() @Quiet() add() { return 1; }",
      [204],
    ],
    [
      "stays as written when the project's own can't settle it",
      "@Post() @Configured() add() { return 1; }",
      ["settings.created"],
    ],
    [
      "is unread when the project's own picks one of two",
      "@Post() @Either(settings.loud) add() { return 1; }",
      ["@Either(settings.loud)"],
    ],
  ])("%s", async (_what, member, expected) => {
    expect(await statusesOf(member)).toEqual(expected);
  });
});

describe("the status of a route that redirects", () => {
  it.each([
    ["the decorator's", '@Get() @Redirects("/docs", 301) go() {}', [301]],
    [
      "the framework's when it gives none",
      '@Get() @Redirects("/docs") go() {}',
      [302],
    ],
    [
      "the redirect's over another decorator's",
      '@Get() @Sends(204) @Redirects("/docs", 301) go() {}',
      [301],
    ],
    [
      "the one a project's own decorator gives",
      '@Get() @Moved("/docs") go() {}',
      [308],
    ],
    [
      "the one in what the handler returns",
      '@Get() @Redirects("/docs") go() { return { to: "/v5", status: 301 }; }',
      [301],
    ],
    [
      "the decorator's for an object without one",
      '@Get() @Redirects("/docs", 301) go() { return { to: "/v5" }; }',
      [301],
    ],
    [
      "the decorator's for a string",
      '@Get() @Redirects("/docs", 301) go() { return "/v5"; }',
      [301],
    ],
    [
      "the one in what an arrow function returns",
      '@Get() @Redirects("/docs") go = () => ({ to: "/v5", status: 307 });',
      [307],
    ],
    [
      "each arm's own when the handler returns a choice",
      '@Get() @Redirects("/docs") go(old: boolean) { return old ? { to: "/v5", status: 301 } : undefined; }',
      [301, 302],
    ],
    [
      "an unread one for an object suss can't read",
      '@Get() @Redirects("/docs", 301) go(id: string) { return links.find(id); }',
      ["links.find(id).status"],
    ],
    [
      "an unread one for a field that doesn't settle",
      '@Get() @Redirects("/docs", 301) go(code: number) { return { to: "/v5", status: code }; }',
      ["status"],
    ],
  ])("is %s", async (_what, member, expected) => {
    expect(await statusesOf(member)).toEqual(expected);
  });
});

describe("the status of a thrown error", () => {
  it.each([
    ["its class's", "throw new Missing();", [404]],
    ["the one it's made with", 'throw new Refused("no", 403);', [403]],
    ["a constant", 'throw new Refused("no", TEAPOT);', [418]],
    [
      "one of the library's constants",
      'throw new Refused("no", Status.GONE);',
      [410],
    ],
    ["its class's when it's made without one", "throw new Refused(1);", [500]],
    [
      "unread when it doesn't settle",
      'throw new Refused("no", settings.created);',
      ["settings.created"],
    ],
  ])("is %s", async (_what, body, expected) => {
    expect(await statusesOf(`@Get() read() { ${body} }`)).toEqual(expected);
  });
});
