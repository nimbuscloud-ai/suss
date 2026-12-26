import { SyntaxKind } from "ts-morph";
import { describe, expect, it, vi } from "vitest";

import { createTestProject } from "@suss/test-project";

import { ResolutionStore } from "../facts/store.js";
import { truthsOf } from "./truths.js";

const GIVERS = [{ module: "rxjs", name: "of" }];

/** Two functions a level, where each asks both of the level below. */
function diamondOf(levels: number, bottom: string): string {
  return Array.from({ length: levels }, (_, level) => {
    const below = level + 1;
    const body =
      below === levels ? bottom : `left${below}(user) || !right${below}(user)`;
    return `const left${level} = (user: any): boolean => ${body};
      const right${level} = (user: any): boolean => ${body};`;
  }).join("\n");
}

/** What `lets` returns in a file with this source, in the words of a table. */
function truthsIn(source: string): string {
  const project = createTestProject();
  project.createSourceFile(
    "/app/other.ts",
    `export const open = true;
     export const shut = (): boolean => false;
     export { check } from "some-package";`,
  );
  const file = project.createSourceFile(
    "/app/gate.ts",
    `import { of } from "rxjs";
     import { check, open, shut } from "./other";
     ${source}`,
  );
  const lets = file
    .getDescendantsOfKind(SyntaxKind.FunctionDeclaration)
    .find((one) => one.getName() === "lets");
  if (lets === undefined) {
    throw new Error("the source has no function called lets");
  }
  const resolution = new ResolutionStore();
  const [returned] = resolution.returnedValuesOf(lets);
  const { canBeTrue, canBeFalse, unread } = truthsOf(
    returned,
    lets,
    resolution,
    GIVERS,
  );
  return [
    ...(canBeTrue ? ["true"] : []),
    ...(canBeFalse ? ["false"] : []),
    ...(unread ? ["unread"] : []),
  ].join(" or ");
}

const EITHER = "true or false";

describe("truthsOf", () => {
  it.each([
    ["a constant", "return 0;", "false"],
    ["text", 'return "no";', "true"],
    ["an object", "return { ok: false };", "true"],
    ["a constant from another file", "return open;", "true"],
    ["a function in another file", "return shut();", "false"],
    ["a comparison", "return user.role === 'admin';", EITHER],
    ["a parameter", "return user;", EITHER],
    ["a method of a parameter", "return user.can('read');", EITHER],
    ["a field of what that gives", "return user.roles().admin;", EITHER],
    ["the opposite of true", "return !open;", "false"],
    ["the opposite of a value it can't read", "return !check(user);", EITHER],
    ["a value it can't read", "return check(user);", "unread"],
    ["Boolean of one", "return Boolean(check(user));", EITHER],
    ["Boolean of a constant", "return Boolean(1);", "true"],
    ["a test method", "return check(user).includes('a');", EITHER],
    ["a global test", "return Array.isArray(user);", EITHER],
    ["false and anything", "return shut() && check(user);", "false"],
    ["a test and true", "return !!user && open;", EITHER],
    ["true and a value it can't read", "return open && check(user);", "unread"],
    ["a value or true", "return check(user) || open;", "true"],
    ["one with a default", "return user ?? false;", EITHER],
    ["one of two", "return user ? open : check(user);", "true or unread"],
    ["a promise", "return Promise.resolve(shut());", "false"],
    ["a promise of nothing", "return Promise.resolve();", "false"],
    ["what a library function hands on", "return of(open);", "true"],
    ["one it gets nothing for", "return of();", "unread"],
    ["another operator", "return user + 1;", "unread"],
  ])("reads %s", (_title, body, expected) => {
    expect(truthsIn(`export function lets(user: any) { ${body} }`)).toBe(
      expected,
    );
  });

  it("counts a path that ends without a return as false", () => {
    expect(
      truthsIn(`
        const may = (user: any) => { if (user) { return true; } };
        export function lets(user: any) { return may(user); }`),
    ).toBe(EITHER);
  });

  it("finds nothing in a function that only throws", () => {
    expect(
      truthsIn(`
        const refuse = () => { throw new Error("no"); };
        export function lets() { return refuse(); }`),
    ).toBe("");
  });

  it("reads a function that calls itself once", () => {
    expect(
      truthsIn(`
        const may = (user: any): boolean => user.parent ? may(user.parent) : true;
        export function lets(user: any) { return may(user); }`),
    ).toBe("true");
  });

  it.each([
    ["a flag that has to stay true", "ok = ok && user.can(role);", EITHER],
    ["a flag it turns round", "ok = !ok;", EITHER],
    ["a flag one role can set", "ok = role.on ? false : ok;", EITHER],
    ["a flag it leaves as it is", "ok = ok && open;", "true"],
    ["a flag from a helper", "ok = ok && check(role);", "true or unread"],
  ])("reads what a loop does to %s", (_title, step, expected) => {
    expect(
      truthsIn(`
        export function lets(user: any) {
          let ok = true;
          for (const role of user.roles) { ${step} }
          return ok;
        }`),
    ).toBe(expected);
  });

  it.each([
    ["one test", "if (user.admin) { ok = true; }", EITHER],
    ["a loop", "for (const role of user.roles) { ok = true; }", EITHER],
    ["a callback", "user.roles.forEach(() => { ok = true; });", EITHER],
    ["a case", "switch (user.id) { case 1: ok = true; }", EITHER],
    ["nothing that sets an unset one", "ok &&= true;", "false or unread"],
    ["every branch", "if (user) { ok = true; } else { ok = 1; }", "true"],
    [
      "every branch, by a value it can't read",
      "if (user) { ok = check(1); } else { ok = check(2); }",
      "unread",
    ],
    [
      "one branch, where the other returns",
      "if (user) { ok = check(1); } else { return; }",
      "false or unread",
    ],
    [
      "a try and its catch",
      "try { ok = check(1); } catch { ok = check(2); }",
      "unread",
    ],
    ["a try alone", "try { ok = check(1); } catch {}", "false or unread"],
    [
      "every case",
      "switch (user.id) { case 1: ok = 1; break; default: ok = true; }",
      "true",
    ],
    [
      "a loop with one way out",
      "while (true) { if (user) { ok = true; break; } }",
      "true",
    ],
    ["what fills in an unset one", "ok ||= true;", "true"],
    [
      "one branch, where the other sets it again",
      "ok = true; if (user) { ok = undefined; }",
      EITHER,
    ],
  ])("reads a variable set by %s", (_title, step, expected) => {
    expect(
      truthsIn(`
        const may = (user: any) => { let ok: any; ${step} const said = ok; return said; };
        export function lets(user: any) { return may(user); }`),
    ).toBe(expected);
  });

  it("reads a function that gives the opposite of what it gives itself", () => {
    expect(
      truthsIn(`
        const odd = (user: any): boolean => user.up ? !odd(user.up) : true;
        export function lets(user: any) { return odd(user); }`),
    ).toBe(EITHER);
  });

  it("reads each helper once when several of them ask the same ones", () => {
    const reads = vi.spyOn(ResolutionStore.prototype, "returnedValuesOf");
    const levels = 10;
    const said = truthsIn(
      `${diamondOf(levels, "user.admin")}
       export function lets(user: any) { return left0(user) && right0(user); }`,
    );
    const asked = reads.mock.calls.length;
    reads.mockRestore();

    expect(said).toBe(EITHER);
    // The two functions of each level, and `lets` itself.
    expect(asked).toBe(levels * 2 + 1);
  });

  it("reads a helper again after a recursion cut it short", () => {
    expect(
      truthsIn(`
        const parent = (user: any): boolean => user.up ? child(user.up) : false;
        const child = (user: any): boolean => user.down ? parent(user.down) : true;
        export function lets(user: any) { return parent(user) && !child(user); }`),
    ).toBe(EITHER);
  });

  it("doesn't count what a constructor was given as the caller's", () => {
    const project = createTestProject();
    const file = project.createSourceFile(
      "/app/gate.ts",
      `export class Gate {
        constructor(private readonly options: any) {}
        lets() { return this.options.on; }
      }`,
    );
    const resolution = new ResolutionStore();
    const lets = file.getClassOrThrow("Gate").getMethodOrThrow("lets");
    const [returned] = resolution.returnedValuesOf(lets);
    expect(truthsOf(returned, lets, resolution)).toEqual({
      canBeTrue: false,
      canBeFalse: false,
      unread: true,
    });
  });

  it.each([
    ["one of the function around it", "return open;", "unread"],
    ["a field of that", "return open.now;", "unread"],
    ["a method of that", "return open.now();", "unread"],
    ["that in a helper", "const may = () => open; return may();", "unread"],
    ["that handed to a helper", "return same(open);", "unread"],
    ["that or the caller's", "return open || user;", "true or unread"],
    ["that and the caller's", "return open && user;", "false or unread"],
    [
      "the caller's in a helper",
      "const may = () => user; return may();",
      EITHER,
    ],
    ["the caller's handed on", "return same(user);", EITHER],
    ["the caller's handed on twice", "return twice(user);", EITHER],
    ["a rest of the caller's", "return first(user, user.id);", EITHER],
    ["a rest with one of the others", "return first(user, open);", "unread"],
    ["one after a spread", "return second(...user, user);", "unread"],
    ["what a helper reads off it", "return same(idOf(user));", EITHER],
    ["a field of what a helper reads", "return idOf(user).set;", EITHER],
    [
      "one helper handed each",
      "return same(user) && same(open);",
      "false or unread",
    ],
    [
      "one helper handed each by turns",
      "return swap(user, open);",
      "true or false or unread",
    ],
  ])("reads a parameter: %s", (_title, body, expected) => {
    expect(
      truthsIn(`
        const same = (value: any) => value;
        const twice = (value: any) => same(value);
        const first = (...values: any[]) => values[0];
        const second = (_one: any, other?: any) => other;
        const swap = (one: any, other: any): any => one.id ? one : swap(other, one);
        const idOf = (value: any) => value.id;
        const gate = (open: any) => {
          function lets(user: any) { ${body} }
          return lets;
        };
        export const always = gate(true);`),
    ).toBe(expected);
  });

  it.each([
    ["a name", "({ admin }: any) => admin"],
    ["a field of one", "({ role }: any) => role.admin"],
    ["a method of one", "({ role }: any) => role.can('read')"],
    ["a new name", "({ admin: may }: any) => may"],
    ["a name in a name", "({ role: { admin } }: any) => admin"],
    ["a place in a list", "([first]: any) => first"],
    ["the rest", "({ id, ...others }: any) => others.admin"],
    ["a name with a default", "({ admin = false }: any) => admin"],
    ["a default in a constant", "({ admin = none }: any) => admin"],
    ["a default for all of it", "({ admin }: any = {}) => admin"],
    ["a name handed on", "({ role }: any) => isAdmin(role)"],
  ])("reads a parameter taken apart: %s", (_title, may) => {
    const said = (handed: string) =>
      truthsIn(`
        const none = false;
        const isAdmin = ({ admin }: any) => admin;
        const may = ${may};
        const gate = (open: any) => {
          function lets(user: any) { return may(${handed}); }
          return lets;
        };
        export const always = gate(true);`);

    expect(said("user")).toBe(EITHER);
    expect(said("open")).toBe("unread");
  });

  it("takes a return without a value as false", () => {
    const project = createTestProject();
    const file = project.createSourceFile(
      "/app/gate.ts",
      "export function lets() { return; }",
    );
    expect(
      truthsOf(
        undefined,
        file.getFunctionOrThrow("lets"),
        new ResolutionStore(),
      ),
    ).toEqual({
      canBeTrue: false,
      canBeFalse: true,
      unread: false,
    });
  });
});
