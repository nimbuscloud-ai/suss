import { Project } from "ts-morph";
import { describe, expect, it } from "vitest";

import { filesImportingThrough, importsPassedOn } from "./passedOn.js";

function passedOn(text: string): string {
  const project = new Project({ useInMemoryFileSystem: true });
  return importsPassedOn(project.createSourceFile("/src/shop.ts", text));
}

const GET = 'import { get } from "./orders";';

describe("importsPassedOn", () => {
  it.each([
    ["a star export", 'export * from "./orders";'],
    ["a named export from a file", 'export { get } from "./orders";'],
    ["an import exported by name", `${GET} export { get };`],
    ["an import exported under another name", `${GET} export { get as load };`],
    [
      "a namespace exported by name",
      'import * as orders from "./orders"; export { orders };',
    ],
    [
      "a default import exported as the default",
      'import get from "./orders"; export default get;',
    ],
    [
      "a required module exported by name",
      'import orders = require("./orders"); export { orders };',
    ],
    [
      "a required module exported where it is required",
      'export import orders = require("./orders");',
    ],
    [
      "a member of a namespace, given a name and exported",
      'import * as orders from "./orders"; import get = orders.get; export { get };',
    ],
    [
      "a member of a member of a namespace, exported where it gets its name",
      'import * as orders from "./orders"; export import get = orders.open.get;',
    ],
    [
      "a member of a namespace, exported from a namespace of the file",
      'import * as orders from "./orders"; export namespace Shop.Orders { export import get = orders.get; }',
    ],
    ["an import in an exported constant", `${GET} export const load = get;`],
    ["an import in an exported object", `${GET} export const all = { get };`],
    ["module.exports", 'module.exports = require("./orders");'],
    ["exports by name", 'exports.get = require("./orders").get;'],
    [
      "a require in a compiler's helper",
      'const orders = __importStar(require("./orders")); module.exports = orders;',
    ],
    [
      "a function that createRequire made",
      'const load = createRequire(import.meta.url); module.exports = load("./orders");',
    ],
    [
      "both export objects at once",
      'exports = module.exports = require("./orders");',
    ],
    [
      "a name for module.exports",
      'const h = module.exports; h.get = require("./orders").get;',
    ],
    [
      "a name in front of module.exports",
      'const h = module.exports = require("./orders");',
    ],
    [
      "an object that's exported after it's filled",
      'const h = {}; h.get = require("./orders").get; module.exports = h;',
    ],
    ["Object.assign", 'Object.assign(module.exports, require("./orders"));'],
    [
      "a required name in module.exports",
      'const { get } = require("./orders"); module.exports = { get };',
    ],
    [
      "a member of a required module",
      'const orders = require("./orders"); const { get } = orders; exports.load = get;',
    ],
    ["a spread", 'module.exports = { ...require("./orders") };'],
    [
      "a branch",
      'if (process.env.FAST) { module.exports = require("./orders"); }',
    ],
    [
      "a conditional",
      'module.exports = process.env.FAST ? require("./orders") : null;',
    ],
  ])("changes when the file behind %s does", (_name, text) => {
    const elsewhere = text.replace("./orders", "./archive");

    expect(passedOn(text)).not.toBe("");
    expect(passedOn(elsewhere)).not.toBe(passedOn(text));
  });

  it.each([
    [
      "a file that only uses its import",
      `${GET} export const one = get(); export default get();`,
    ],
    ["a file that exports its own name", "const get = 1; export { get };"],
    ["an import for its side effects", 'import "./orders"; export default 1;'],
    [
      "a file that only uses a member it gave a name",
      'import * as orders from "./orders"; import get = orders.get; export const one = get();',
    ],
    [
      "a CommonJS file that only uses what it requires",
      'const { get } = require("./orders"); module.exports = { one() { return get(); } };',
    ],
  ])("is empty for %s", (_name, text) => {
    expect(passedOn(text)).toBe("");
  });

  it.each([
    ["export", `${GET} export { get };`],
    [
      "module.exports",
      'const { get } = require("./orders"); module.exports = { get, one };',
    ],
  ])("stays the same when other code beside %s changes", (_name, barrel) => {
    const code = 'import { log } from "./log"; function one() { log(); }';

    expect(passedOn(`${code} ${barrel}`)).toBe(passedOn(barrel));
  });

  it.each([
    [
      "a star export",
      'export * from "./orders";',
      'export * from "./orders"; export function get() {}',
    ],
    [
      "a spread",
      'module.exports = { ...require("./orders") };',
      'module.exports = { ...require("./orders"), get() {} };',
    ],
  ])(
    "changes when the file declares a name that may be behind %s",
    (_name, without, declared) => {
      expect(passedOn(declared)).not.toBe(passedOn(without));
    },
  );
});

describe("filesImportingThrough", () => {
  const imports = [
    ["/route.ts", ["/shop.ts"]],
    ["/app.ts", ["/route.ts"]],
    ["/shop.ts", ["/inner.ts"]],
    ["/inner.ts", ["/orders.ts"]],
  ] as const;
  const barrels = new Set(["/shop.ts", "/inner.ts"]);

  it("finds who imports through a barrel, and stops at a file that passes nothing on", () => {
    const found = filesImportingThrough(["/inner.ts"], {
      imports,
      passesOn: (file) => barrels.has(file),
    });

    expect([...found]).toEqual(["/shop.ts", "/route.ts"]);
  });
});
