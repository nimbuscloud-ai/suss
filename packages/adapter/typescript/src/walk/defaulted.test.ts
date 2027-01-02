import { SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { copesWithMissing } from "./defaulted.js";

const EXIT_CALLS = ["process.exit"];

/** Whether each read written as `env.X` or `env["X"]` in the fixture has a fallback, in source order. */
function defaultedReads(source: string, fileName = "/probe.ts"): boolean[] {
  const file = createTestProject().createSourceFile(
    fileName,
    `declare const env: Record<string, string | undefined>;\ndeclare const ready: boolean;\ndeclare function other(): string;\ndeclare function use(value: unknown): void;\ndeclare const process: { exit(code?: number): never };\n${source}\n`,
  );
  const reads = file
    .getDescendants()
    .filter(
      (node) =>
        (node.getKind() === SyntaxKind.PropertyAccessExpression ||
          node.getKind() === SyntaxKind.ElementAccessExpression) &&
        (node.getText() === "env.X" || node.getText() === 'env["X"]'),
    );
  if (reads.length === 0) {
    throw new Error("the fixture writes no `env.X` read");
  }
  return reads.map((read) => copesWithMissing(read, EXIT_CALLS));
}

/** Whether the first read written as `env.X` in the fixture has a fallback. */
function defaulted(source: string): boolean {
  return defaultedReads(source)[0] as boolean;
}

/** Whether `const { X } = env` in the fixture has a fallback. */
function destructuredDefaulted(source: string): boolean {
  const file = createTestProject().createSourceFile(
    "/probe.ts",
    `declare const env: Record<string, string | undefined>;\ndeclare function use(value: unknown): void;\n${source}\n`,
  );
  const element = file.getDescendantsOfKind(SyntaxKind.BindingElement)[0];
  if (element === undefined) {
    throw new Error("the fixture destructures nothing");
  }
  return copesWithMissing(element, EXIT_CALLS);
}

describe("copesWithMissing", () => {
  it("says yes to `??` and `||`", () => {
    expect(defaulted('const a = env.X ?? "d";')).toBe(true);
    expect(defaulted("const a = env.X || other();")).toBe(true);
  });

  it("says yes in the middle of a chain", () => {
    expect(defaulted("const a = env.X || env.Y || other();")).toBe(true);
  });

  it("says no when the read is the last operand", () => {
    expect(defaulted("const a = other() ?? env.X;")).toBe(false);
  });

  it("says no to a read nothing falls back from", () => {
    expect(defaulted("const a = env.X;")).toBe(false);
    expect(defaulted("const a = env.X + other();")).toBe(false);
  });

  it("reads through parentheses and a cast", () => {
    expect(defaulted('const a = (env.X) ?? "d";')).toBe(true);
    expect(defaulted('const a = (env.X as string) ?? "d";')).toBe(true);
  });

  it("says yes to a fallback after an optional chain off the read, which is undefined when the read is", () => {
    expect(defaulted('const a = env.X?.trim() || "d";')).toBe(true);
    expect(defaulted('const a = env.X?.trim().toLowerCase() ?? "d";')).toBe(
      true,
    );
  });

  it("says no to a fallback after a chain with no `?.` off the read, which throws first", () => {
    expect(defaulted('const a = env.X!.trim() || "d";')).toBe(false);
    expect(defaulted("const a = env.X?.trim();")).toBe(false);
  });
});

describe("copesWithMissing with a number made from the read", () => {
  it.each([
    "const a = Number(env.X) || 5;",
    "const a = (Number(env.X as string)) || other();",
    "const a = parseInt(env.X!, 10) || 5;",
    "const a = parseInt(env.X!) || 5;",
    "const a = parseFloat(env.X!) || 5;",
    "const a = Number.parseInt(env.X!, 16) || 5;",
    "const a = +env.X! || 5;",
    "const a = parseInt(env.X?.trim()!, 10) || 5;",
    "const a = Number(env.Y || env.X) || 5;",
    "const a = (Number(env.X) ?? 5) || 6;",
    "const a = Number(parseInt(env.X!, 10)) || 5;",
    "const a = Number(env.X) || 0;",
    'const a = Number(env.X) || "";',
    "function f() { const raw = env.X; return Number(raw) || 5; }",
  ])("says yes to %s, where `||` takes its right side for NaN", (source) => {
    expect(defaulted(source)).toBe(true);
  });

  it.each([
    ["`??` lets NaN through", "const a = Number(env.X) ?? 5;"],
    ["nothing falls back", "const a = Number(env.X);"],
    ["`BigInt` throws", "const a = BigInt(env.X!) || 5n;"],
    [
      "the base makes digits of letters",
      "const a = parseInt(env.X!, 36) || 5;",
    ],
    ["the base isn't known", "const a = parseInt(env.X!, other()) || 5;"],
    ["the read is the base", 'const a = parseInt("7", env.X) || 5;'],
    [
      "the base makes digits of the letters in NaN",
      "const a = parseInt(Number(env.X) as any, 30) || 5;",
    ],
    ["a minus is no conversion here", "const a = -env.X! || 5;"],
  ])("says no when %s", (_, source) => {
    expect(defaulted(source)).toBe(false);
  });

  it("says no when the project has its own function of the name", () => {
    expect(
      defaulted(
        "export {}; function Number(x?: string) { return x!.length; } const a = Number(env.X) || 5;",
      ),
    ).toBe(false);
    expect(
      defaulted(
        'import { parseInt } from "./own.js"; const a = parseInt(env.X) || 5;',
      ),
    ).toBe(false);
  });

  it("says no when the project's own `Number` has no type", () => {
    expect(
      defaulted(
        "export {}; const Number: any = other(); const a = Number.parseInt(env.X) || 5;",
      ),
    ).toBe(false);
    expect(
      defaulted(
        'import Number from "not-installed"; const a = Number.parseInt(env.X) || 5;',
      ),
    ).toBe(false);
  });

  it("says no when the read throws before the conversion", () => {
    const file = createTestProject().createSourceFile(
      "/probe.ts",
      `function needed(value?: string) { if (!value) { throw new Error("no"); } return value; }
      const a = Number(needed(process.env.X)) || 5;`,
    );
    const read = file
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .find((call) => call.getExpression().getText() === "needed");
    expect(read && copesWithMissing(read, EXIT_CALLS)).toBe(false);
  });
});

describe("copesWithMissing with a presence test", () => {
  it("says yes to a local used only inside the branch its test passes", () => {
    const source = `
      let resolved: string | undefined;
      function init() {
        const version = env.X;
        if (version) {
          resolved = version;
          return;
        }
        other();
      }`;
    expect(defaulted(source)).toBe(true);
  });

  it("says yes to a read that is only tested", () => {
    expect(defaulted("if (env.X) { other(); }")).toBe(true);
    expect(defaulted("while (!env.X) { other(); }")).toBe(true);
    expect(defaulted("const on = env.X === undefined;")).toBe(true);
    expect(defaulted('const on = typeof env.X !== "undefined";')).toBe(true);
    expect(defaulted("env.X && other();")).toBe(true);
  });

  it("says yes to both reads of a ternary that tests the read against undefined", () => {
    expect(
      defaultedReads('const region = env.X !== undefined ? env.X : "d";'),
    ).toEqual([true, true]);
    expect(
      defaultedReads("const region = env.X != null ? env.X : other();"),
    ).toEqual([true, true]);
  });

  it("says yes to a read after an if that returns when the value is missing", () => {
    const source = `
      function cache() {
        if (!env.X) {
          return other();
        }
        use(env.X);
      }`;
    expect(defaultedReads(source)).toEqual([true, true]);
  });

  it("says yes to both sides of an && guard, and no to its right operand alone or a bare optional chain", () => {
    expect(defaultedReads("const a = env.X && use(env.X);")).toEqual([
      true,
      true,
    ]);
    expect(defaultedReads("const a = env.X && env.X.trim();")).toEqual([
      true,
      true,
    ]);
    expect(defaultedReads("const a = ready && env.X && env.X.trim();")).toEqual(
      [true, true],
    );
    expect(
      defaultedReads(
        "function View() { return <div>{env.X && <span>{env.X}</span>}</div>; }",
        "/probe.tsx",
      ),
    ).toEqual([true, true]);
    expect(defaultedReads("const a = ready && env.X;")).toEqual([false]);
    expect(defaultedReads("const a = env.X?.trim();")).toEqual([false]);
    expect(
      defaultedReads(
        'function f() { if (env.X && ready) { return; } throw new Error("missing"); }',
      ),
    ).toEqual([false]);
  });

  it("says yes to a read an in test guards", () => {
    expect(defaulted('if ("X" in env) { use(env.X); }')).toBe(true);
  });

  it("says yes to a local whose missing branch leaves early", () => {
    const source = `
      function region() {
        const value = env.X;
        if (value === undefined) {
          return "d";
        }
        return value.trim();
      }`;
    expect(defaulted(source)).toBe(true);
  });

  it("says yes to a local that falls back where it is used", () => {
    expect(
      defaulted('function f() { const value = env.X; use(value ?? "d"); }'),
    ).toBe(true);
  });

  it("says yes to a destructured local used only inside its test", () => {
    expect(
      destructuredDefaulted(
        "function f() { const { X } = env; if (X) { use(X); } }",
      ),
    ).toBe(true);
    expect(
      destructuredDefaulted("function f() { const { X } = env; use(X); }"),
    ).toBe(false);
  });

  it("says yes to a destructured local with its own default", () => {
    expect(
      destructuredDefaulted(
        'function f() { const { X = "d" } = env; use(X); }',
      ),
    ).toBe(true);
  });

  it("says no to a local used both inside and outside the test", () => {
    const source = `
      function f() {
        const value = env.X;
        if (value) {
          use(value);
        }
        use(value);
      }`;
    expect(defaulted(source)).toBe(false);
  });

  it("says no to a local used in the branch a missing value takes", () => {
    expect(
      defaulted(
        "function f() { const value = env.X; if (value) { other(); } else { use(value); } }",
      ),
    ).toBe(false);
  });

  it("says no when the test is on a different variable", () => {
    const source = `
      function f(flag: string | undefined) {
        const value = env.X;
        if (flag) {
          use(value);
        }
      }`;
    expect(defaulted(source)).toBe(false);
    expect(defaulted("if (env.Y) { use(env.X); }")).toBe(false);
  });

  it("says no when the missing branch falls through into a use", () => {
    const source = `
      function f() {
        if (!env.X) {
          other();
        }
        use(env.X);
      }`;
    expect(defaultedReads(source)).toEqual([true, false]);
  });

  it("says no when the missing branch throws", () => {
    const source = `
      function f() {
        const value = env.X;
        if (!value) {
          throw new Error("X is required");
        }
        use(value);
      }`;
    expect(defaulted(source)).toBe(false);
  });

  it("says no when the present branch leaves and the code after the test throws", () => {
    const arrow = `
      const url = (): string => {
        const value = env.X;
        if (value) return value;
        throw new Error("X is not set");
      };`;
    expect(defaulted(arrow)).toBe(false);
    const direct = `
      function f() {
        if (env.X) {
          return env.X;
        }
        throw new Error("X is not set");
      }`;
    expect(defaultedReads(direct)).toEqual([false, false]);
  });

  it("says no when the branch a missing value takes throws, however the test is written", () => {
    expect(
      defaulted('function f() { if (!env.X) { throw new Error("X"); } }'),
    ).toBe(false);
    expect(
      defaulted(
        'function f() { if (env.X === undefined) throw new Error("X"); }',
      ),
    ).toBe(false);
    expect(
      defaultedReads(
        'function f() { if (env.X) { use(env.X); } else { throw new Error("X"); } }',
      ),
    ).toEqual([false, false]);
    expect(
      defaulted(
        'function f(a: boolean) { if (env.X) { use(env.X); } else if (a) { return; } else { throw new Error("X"); } }',
      ),
    ).toBe(false);
    expect(
      defaultedReads(
        'function f() { switch (typeof env.X) { case "string": use(env.X); break; default: throw new Error("X"); } }',
      ),
    ).toEqual([false, false]);
    expect(
      defaultedReads(
        'function f() { switch (typeof env.X) { case "undefined": case "object": throw new Error("X"); default: use(env.X); } }',
      ),
    ).toEqual([false, false]);
  });

  it("says yes when the code after the test leaves without throwing", () => {
    const source = `
      function f(): string {
        if (env.X) {
          return env.X;
        }
        if (other()) {
          throw new Error("unrelated");
        }
        return "d";
      }`;
    expect(defaultedReads(source)).toEqual([true, true]);
    expect(
      defaulted(
        "function f() { const v = { ...(env.X ? { x: env.X } : {}) }; use(v); }",
      ),
    ).toBe(true);
  });

  it("says no to a strict comparison with null, which lets undefined through", () => {
    expect(
      defaultedReads("const a = env.X !== null ? env.X : other();"),
    ).toEqual([false, false]);
  });

  it("follows a test through &&, ||, a while loop and a bracket read", () => {
    const source = `
      declare const ready: boolean;
      function f() {
        if (env.X && ready) {
          use(env.X);
        }
        while (env.X) {
          use(env.X);
        }
        if ("X" in env) {
          use(env["X"]);
        }
        if (!env.X || !ready) {
          return;
        }
        use(env.X);
      }`;
    expect(defaultedReads(source)).toEqual([
      true,
      true,
      true,
      true,
      true,
      true,
      true,
    ]);
  });

  it("finds nothing about the read in a test on anything else", () => {
    const source = `
      declare const count: number;
      declare const settings: Record<string, string>;
      function f() {
        if (count > 3) {
          use(env.X);
        }
        const value = env.X;
        if ("X" in settings) {
          use(value);
        }
      }`;
    expect(defaultedReads(source)).toEqual([false, false]);
  });

  it.each([
    [
      "a test of the type",
      'if (typeof env.X === "string") { use(env.X); }',
      [true, true],
    ],
    [
      "a comparison with a value",
      'if (env.X === "on") { use(env.X); }',
      [true, true],
    ],
    [
      "a case of a switch",
      'switch (env.X) { case "on": use(env.X); break; default: other(); }',
      [true, true],
    ],
    [
      "an else that leaves",
      "if (env.X) { other(); } else { return; } use(env.X);",
      [true, true],
    ],
    ["Object.hasOwn", 'if (Object.hasOwn(env, "X")) { use(env.X); }', [true]],
  ])("knows the value is there after %s", (_, body, expected) => {
    expect(defaultedReads(`function f() { ${body} }`)).toEqual(expected);
  });

  it("says no to a local at module level, whose uses can be in another file", () => {
    expect(
      defaulted("export const value = env.X; if (value) { use(value); }"),
    ).toBe(false);
  });
});

describe("copesWithMissing with an exit", () => {
  it("says no when a comparison sends a missing value to a failing exit", () => {
    expect(
      defaulted('function f() { if (env.X !== "on") { process.exit(1); } }'),
    ).toBe(false);
    expect(
      defaulted(
        'function f() { if (env.X === "on") { return; } process.exit(1); }',
      ),
    ).toBe(false);
  });

  it("says yes when the exit is a success, or only a present value reaches it", () => {
    expect(
      defaulted('function f() { if (env.X !== "on") { process.exit(0); } }'),
    ).toBe(true);
    expect(
      defaulted('function f() { if (env.X === "old") { process.exit(1); } }'),
    ).toBe(true);
  });
});

describe("copesWithMissing with defaulting assignments", () => {
  it("says yes to ??= and ||= on the read itself", () => {
    expect(defaulted('env.X ??= "d";')).toBe(true);
    expect(defaulted('env.X ||= "d";')).toBe(true);
    expect(defaulted('env["X"] ??= "d";')).toBe(true);
  });

  it("says no when the read is on the right side of ??= or ||=", () => {
    expect(defaulted("let y: string | undefined; y ??= env.X;")).toBe(false);
    expect(defaulted("let y: string | undefined; y ||= env.X;")).toBe(false);
  });

  it("marks a later read in the same function or module defaulted after ??=, ||=, or =", () => {
    expect(
      defaultedReads('function f() { env.X ??= "d"; use(env.X); }'),
    ).toEqual([true, true]);
    expect(
      defaultedReads('function f() { env.X ||= "d"; use(env["X"]); }'),
    ).toEqual([true, true]);
    expect(
      defaultedReads('function f() { env["X"] ??= "d"; use(env.X); }'),
    ).toEqual([true, true]);
    expect(defaultedReads('function f() { env.X = "d"; use(env.X); }')).toEqual(
      [false, true],
    );
    expect(
      defaultedReads('function f() { let v = env.X; v ??= "d"; use(v); }'),
    ).toEqual([true]);
    expect(defaultedReads('env.X ??= "d"; use(env.X);')).toEqual([true, true]);
  });

  it("leaves reads undefaulted when before the assignment, assigned undefined, or in another function", () => {
    expect(
      defaultedReads('function f() { use(env.X); env.X ??= "d"; }'),
    ).toEqual([false, true]);
    expect(defaultedReads("function f() { other(); use(env.X); }")).toEqual([
      false,
    ]);
    expect(
      defaultedReads("function f() { env.X = undefined; use(env.X); }"),
    ).toEqual([false, false]);
    expect(
      defaultedReads('env.X ??= "d"; function f() { use(env.X); }'),
    ).toEqual([true, false]);
  });
});
