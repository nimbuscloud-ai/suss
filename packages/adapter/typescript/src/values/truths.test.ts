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
  const resolution = new ResolutionStore();
  const [returned] = resolution.returnedValuesOf(
    file.getFunctionOrThrow("lets"),
  );
  const { canBeTrue, canBeFalse, unread } = truthsOf(
    returned,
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
    const [returned] = resolution.returnedValuesOf(
      file.getClassOrThrow("Gate").getMethodOrThrow("lets"),
    );
    expect(truthsOf(returned, resolution)).toEqual({
      canBeTrue: false,
      canBeFalse: false,
      unread: true,
    });
  });

  it("takes a return without a value as false", () => {
    expect(truthsOf(undefined, new ResolutionStore())).toEqual({
      canBeTrue: false,
      canBeFalse: true,
      unread: false,
    });
  });
});
