import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { isBuiltFile, isBuiltText } from "./builtJavaScript.js";

/** What esbuild's `minify` makes of a route that sends a request, on one line. */
const MINIFIED_ROUTE =
  'var q=require("express"),p=async(t,r)=>{let o=await fetch("/api/orders?status="+t.query.status);if(!o.ok)return r.status(502).json({error:"orders are down"});r.json(await o.json())};function f(t){return t.reduce((r,o)=>r+o.total,0)}var a=(0,c.default)();a.get("/orders",p);';

const minified = (times: number): string => MINIFIED_ROUTE.repeat(times);

const written = (count: number): string =>
  Array.from(
    { length: count },
    (_, i) => `export function total${i}(order) {
  return order.lines.reduce((sum, line) => sum + line.price, 0);
}
`,
  ).join("\n");

const base64 = (length: number): string => "iVBORw0KGgoAAAAN".repeat(length);

describe("a file a build tool wrote", () => {
  const WEBPACK = `/******/ (() => { // webpackBootstrap
/******/ 	var __webpack_modules__ = ({
/***/ "./src/orders.js":
/***/ ((module, exports, __webpack_require__) => {
eval("const total = 1;");
/***/ })
/******/ 	});
/******/ })();
`;

  it.each([
    ["minified on one line", minified(4)],
    ["minified, with a license above it", `/*! MIT */\n${minified(4)}\n`],
    [
      "minified, with a template that kept its lines",
      `${minified(3)}h(\`<div>
  <b>Orders</b>
</div>\`);${minified(6)}`,
    ],
    [
      "minified around a regular expression with a quote in it",
      `${minified(8)}var u=/["']/;${minified(8)}`,
    ],
    ["webpack's development build", WEBPACK],
    ["webpack's build of a library", `/*! ledger */\n${WEBPACK}`],
    [
      "a chunk webpack loads later",
      `"use strict";
(self["webpackChunkshop"] = self["webpackChunkshop"] || []).push([["orders"],{
}]);
`,
    ],
    [
      "a chunk from an older webpack",
      `(window["webpackJsonp"] = window["webpackJsonp"] || []).push([["orders"],{
}]);
`,
    ],
    [
      "browserify's",
      `(function(){function r(e,n,t){function o(i,f){if(!n[i]){if(!e[i]){var c="function"==typeof require&&require;
}}}return r})()({1:[function(require,module,exports){
${written(3)}
},{}]},{},[1]);
`,
    ],
  ])("is told from its text: %s", (_, text) => {
    expect(isBuiltText(text)).toBe(true);
  });

  it("is only looked for in JavaScript that can be opened", () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "suss-built-"));
    const isBuilt = (name: string): boolean => {
      fs.writeFileSync(path.join(folder, name), minified(4));
      return isBuiltFile(path.join(folder, name));
    };
    try {
      expect(["main-BorGl0DA.js", "index.mjs", "a.cjs"].map(isBuilt)).toEqual([
        true,
        true,
        true,
      ]);
      expect(["orders.ts", "Orders.jsx"].map(isBuilt)).toEqual([false, false]);
      expect(isBuiltFile(path.join(folder, "missing.js"))).toBe(false);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe("a file somebody wrote", () => {
  const row = '{"id":17,"name":"Lyon (Part-Dieu)","at":[45.76,4.86]}';

  it.each([
    ["nothing", ""],
    ["short lines", written(200)],
    [
      "a picture in base64",
      `export const logo = "data:image/png;base64,${base64(500)}";
export const showLogo = (page) => page.append(logo);
`,
    ],
    [
      "icons with SVG paths",
      Array.from(
        { length: 20 },
        (_, i) =>
          `export const icon${i} = '<svg viewBox="0 0 24 24"><path transform="rotate(45)" d="${"M12 2C6.48 2 2 6.48 ".repeat(40)}"/></svg>';\n`,
      ).join(""),
    ],
    [
      "one SVG path in a file of functions",
      `const PIN = "${"M12 2C6.48 2 2 6.48 ".repeat(400)}";\n${written(4)}`,
    ],
    ["a JSON literal", `module.exports = [${`${row},`.repeat(400)}];\n`],
    [
      "a table with a row on each line",
      `export const stations = [\n${`  ${row},\n`.repeat(4000)}];\n`,
    ],
    [
      "a generated schema",
      `module.exports.schema = JSON.parse('${`${row},`.repeat(400)}');\n${written(2)}`,
    ],
    ["a generated client", written(4000)],
    [
      "an e-mail with a script in it",
      `export const mail = ${JSON.stringify(`<html><script>${minified(20)}</script></html>`)};\n`,
    ],
    [
      "a vendor's snippet above its own calls",
      `!function(){${minified(4)}}();
analytics.load("key");
export function track(name) {
  return fetch("/api/events", { method: "POST", body: name });
}
`,
    ],
    [
      "one minified helper beside other code",
      `${minified(3)}\n${written(200)}`,
    ],
    [
      "a config that mentions webpack's bootstrap",
      `// Keeps the // webpackBootstrap comment readable.
module.exports = { output: { chunkLoadingGlobal: "webpackChunkshop" } };
`,
    ],
    [
      "a bundle nobody minified",
      `var __defProp = Object.defineProperty;
// src/orders.js
${written(50)}`,
    ],
  ])("stays in: %s", (_, text) => {
    expect(isBuiltText(text)).toBe(false);
  });

  it("stays in when one string has megabytes in it", () => {
    const text = `export const font = "${base64(1_000_000)}";\n`;
    expect(isBuiltText(text)).toBe(false);
  });
});
