// A call of a name that may be one of several functions, or a member of
// one of several modules. Each form is read in the calling file, inside
// the calling function, and through another file's export.

import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { createTypeScriptAdapter } from "../adapter.js";

import type { PatternPack } from "@suss/extractor";

const entryPack: PatternPack = {
  name: "test-entry",
  protocol: "in-process",
  languages: ["typescript"],
  discovery: [
    { kind: "handler", match: { type: "namedExport", names: ["run"] } },
  ],
  terminals: [
    { kind: "return", match: { type: "returnStatement" }, extraction: {} },
  ],
  inputMapping: { type: "positionalParams", params: [] },
};

type Style = "module.exports" | "export";

const loadModule = (style: Style, value: number): string =>
  style === "export"
    ? `export function load() { return ${value}; }`
    : `function load() { return ${value}; }\nmodule.exports = { load };`;

/** Which file's `load` was reached, or why the call to it was not followed. */
async function whereLoadGoes(
  files: Record<string, string>,
): Promise<string | undefined> {
  const project = createTestProject();
  for (const [path, contents] of Object.entries(files)) {
    project.createSourceFile(path, contents);
  }
  const summaries = await createTypeScriptAdapter({
    project,
    frameworks: [entryPack],
  }).extractAll();
  const gap = summaries
    .flatMap((one) => one.gaps)
    .find((one) => one.type === "unfollowedCall");
  const reached = summaries.filter((one) => one.identity.name !== "run");
  return gap?.description ?? reached.at(-1)?.location.file;
}

const CALL = "export function run() { return load(); }";

const SEVERAL = "more than one possible source";

/** One fallback, and where it is written. */
const PLACES: [string, (lines: string, style: Style) => [string, string][]][] =
  [
    ["in the same file", (lines) => [["/entry.js", `${lines}\n${CALL}`]]],
    [
      "inside the function",
      (lines) => [
        ["/entry.js", `export function run() {\n${lines}\nreturn load();\n}`],
      ],
    ],
    [
      "in another file",
      (lines, style) => [
        style === "export"
          ? ["/compat.js", `${lines}\nexport { load };`]
          : ["/compat.js", `${lines}\nmodule.exports = { load };`],
        ["/entry.js", `const { load } = require("./compat");\n${CALL}`],
      ],
    ],
  ];

const FORMS: [string, string, string][] = [
  ["a member", `const load = require("./first").load;`, "/first.js"],
  [
    "a member read off a name for the module",
    `const m = require("./first");\nconst load = m.load;`,
    "/first.js",
  ],
  [
    "a member taken apart from a name for the module",
    `const m = require("./first");\nconst { load } = m;`,
    "/first.js",
  ],
  [
    "a member with undefined as the fallback",
    `let load = require("./first").load;\nif (!load) { load = undefined; }`,
    "/first.js",
  ],
  [
    "the same member required twice",
    `try { var load = require("./first").load; } catch (e) { var load = require("./first").load; }`,
    "/first.js",
  ],
  [
    "a var in a try and in its catch",
    `try { var load = require("./first").load; } catch (e) { var load = require("./second").load; }`,
    SEVERAL,
  ],
  [
    "a var taken apart in a try and in its catch",
    `try { var { load } = require("./first"); } catch (e) { var { load } = require("./second"); }`,
    SEVERAL,
  ],
  [
    "a package as the fallback",
    `try { var load = require("./first").load; } catch (e) { var load = require("fast").load; }`,
    SEVERAL,
  ],
  [
    "a let replaced under a condition",
    `let load = require("./first").load;\nif (process.env.FAST) { load = require("./second").load; }`,
    SEVERAL,
  ],
  [
    "a let taken apart and replaced under a condition",
    `let { load } = require("./first");\nif (process.env.FAST) { load = require("./second").load; }`,
    SEVERAL,
  ],
  [
    "a function written in the catch",
    `let load;\ntry { load = require("./first").load; } catch (e) { load = function () { return 3; }; }`,
    SEVERAL,
  ],
  [
    "a function replaced under a condition",
    "let load = () => 1;\nif (process.env.FAST) { load = () => 2; }",
    SEVERAL,
  ],
];

describe.each<Style>(["module.exports", "export"])(
  "a call of what a require brings in from a file with %s",
  (style) => {
    describe.each(PLACES)("%s", (_place, filesFor) => {
      it.each(FORMS)("reads %s", async (_form, lines, expected) => {
        const found = await whereLoadGoes({
          "/first.js": loadModule(style, 1),
          "/second.js": loadModule(style, 2),
          ...Object.fromEntries(filesFor(lines, style)),
        });
        expect(found).toContain(expected);
      });
    });
  },
);

describe("a member of a module that may be one of several", () => {
  it.each([
    [
      "in a var written in a try and its catch",
      `try { var m = require("./first"); } catch (e) { var m = require("./second"); }`,
    ],
    [
      "in a let replaced under a condition",
      `let m = require("./first");\nif (process.env.FAST) { m = require("./second"); }`,
    ],
  ])("stops when the module is %s", async (_which, lines) => {
    const found = await whereLoadGoes({
      "/first.js": loadModule("module.exports", 1),
      "/second.js": loadModule("module.exports", 2),
      "/entry.js": `${lines}\nexport function run() { return m.load(); }`,
    });
    expect(found).toContain(SEVERAL);
  });
});

describe("two files that read one name off each other", () => {
  it.each([
    ["taken apart", "const { load } = m;"],
    ["read as a member", "const load = m.load;"],
  ])("stops when it is %s", async (_how, read) => {
    const from = (other: string): string =>
      `const m = require("${other}");\n${read}\nexport { load };`;
    const found = await whereLoadGoes({
      "/a.js": from("./b"),
      "/b.js": from("./a"),
      "/entry.js": `import { load } from "./a";\n${CALL}`,
    });
    expect(found).toContain("couldn't work out");
  });
});

describe("a name that has several values and one answer", () => {
  it("goes to the last one when each is written at the top of the file", async () => {
    const found = await whereLoadGoes({
      "/first.ts": loadModule("export", 1),
      "/second.ts": loadModule("export", 2),
      "/entry.ts": `
        import { load as first } from "./first";
        import { load as second } from "./second";
        let load = first;
        load = second;
        ${CALL}
      `,
    });
    expect(found).toBe("/second.ts");
  });

  it("goes to the function a later write wraps", async () => {
    const found = await whereLoadGoes({
      "/entry.ts": `
        let load = () => 1;
        if (process.env.TRACE) { load = trace(load); }
        ${CALL}
      `,
    });
    expect(found).toBe("/entry.ts");
  });

  it("stops when an exported setter can replace it, whoever calls the setter", async () => {
    const found = await whereLoadGoes({
      "/entry.ts": `
        function realLoad() { return 1; }
        let load = realLoad;
        export function setLoad(other: () => number) { load = other; }
        ${CALL}
      `,
      "/entry.test.ts": `
        import { setLoad } from "./entry";
        setLoad(() => 2);
      `,
    });
    expect(found).toContain(SEVERAL);
  });

  it("keeps two vars of one name in two functions apart", async () => {
    const found = await whereLoadGoes({
      "/first.js": loadModule("module.exports", 1),
      "/second.js": loadModule("module.exports", 2),
      "/entry.js": `
        function other({ load }) { var load = require("./second").load; }
        export function run() {
          var load = require("./first").load;
          return load();
        }
      `,
    });
    expect(found).toBe("/first.js");
  });
});

describe("a TypeScript file that reads a module as one name", () => {
  it.each([
    ["calls its member", "return first.load();"],
    [
      "reads its member into a name",
      "const load = first.load;\nreturn load();",
    ],
  ])("follows import x = require when it %s", async (_which, body) => {
    const found = await whereLoadGoes({
      "/first.ts": loadModule("export", 1),
      "/entry.ts": `import first = require("./first");\nexport function run() { ${body} }`,
    });
    expect(found).toBe("/first.ts");
  });
});
