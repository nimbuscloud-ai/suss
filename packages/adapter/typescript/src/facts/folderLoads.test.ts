/**
 * Which files a loop over a folder loads, for each way of listing the
 * folder and of writing the path. Every form here loads the files it is
 * expected to when Node 24, or Vite for `import.meta.glob`, runs it.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Project } from "ts-morph";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { testCompilerOptions } from "@suss/test-project";

import {
  createDependencySink,
  listingOf,
  withDependencySink,
} from "../depTracking.js";
import { runReadsOf, startRunAt } from "../runReads.js";
import { filesLoadedInLoops, folderLoadsIn } from "./folderLoads.js";

import type { FolderLoads } from "./folderLoads.js";

const FILES = {
  "package.json": `{ "name": "shop" }`,
  "src/routes/orders.js": "module.exports = () => {};",
  "src/routes/users.js": "module.exports = () => {};",
  "src/routes/notes.md": "",
  "src/routes/seeds.json": "{}",
  "src/routes/admin/audit.js": "module.exports = () => {};",
  "src/plugins/cors.ts": "export default () => {};",
};

const TOP = ["routes/orders.js", "routes/users.js"];
const EVERY = ["routes/admin/audit.js", ...TOP];

let root: string;

beforeAll(() => {
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-folder-loads-")),
  );
  for (const [name, text] of Object.entries(FILES)) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function projectWith(text: string, name = "app.js"): Project {
  const project = new Project({
    compilerOptions: { ...testCompilerOptions, allowJs: true },
  });
  startRunAt(project, root);
  project.addSourceFilesAtPaths(path.join(root, "src/*/**/*.{js,ts}"));
  project.createSourceFile(path.join(root, "src", name), text);
  return project;
}

function loadsIn(text: string, name = "app.js"): FolderLoads | null {
  const project = projectWith(text, name);
  return folderLoadsIn(
    project.getSourceFileOrThrow(path.join(root, "src", name)),
  );
}

function filesLoaded(text: string, name?: string): string[] {
  const files = [...(loadsIn(text, name)?.byNode.values() ?? [])]
    .flat()
    .map((one) => path.relative(path.join(root, "src"), one.file));
  return [...new Set(files)].sort();
}

const REQUIRES = `
  const fs = require("node:fs");
  const path = require("path");
  const dir = path.join(__dirname, "routes");
`;

const IMPORTS = `
  import fs from "node:fs";
  import { readdir } from "node:fs/promises";
  import path, { join, dirname } from "node:path";
  import { fileURLToPath, pathToFileURL } from "node:url";
  const here = dirname(fileURLToPath(import.meta.url));
`;

describe("the files a loop over a folder loads", () => {
  it.each<[string, string, string[]]>([
    [
      "a for loop",
      "for (const file of fs.readdirSync(dir)) { require(path.join(dir, file))(app); }",
      TOP,
    ],
    [
      "forEach",
      "fs.readdirSync(dir).forEach((file) => { require(`./routes/${file}`)(app); });",
      TOP,
    ],
    [
      "a path that is put together with +",
      `fs.readdirSync(__dirname + "/routes").forEach((file) => require("./routes/" + file)(app));`,
      TOP,
    ],
    [
      "names that lose their ending",
      `fs.readdirSync(dir)
         .map((file) => file.replace(/\\.js$/, ""))
         .forEach((name) => require("./routes/" + name));`,
      TOP,
    ],
    [
      "paths made before the loop",
      `const files = fs.readdirSync(dir).map((file) => path.resolve(dir, file));
       for (const file of files) { app.use(require(file)); }`,
      TOP,
    ],
    [
      "the callback of fs.readdir",
      "fs.readdir(dir, (error, files) => { files.forEach((file) => require(path.join(dir, file))); });",
      TOP,
    ],
    [
      "a list of names that is written out",
      `["orders", "admin/audit"].forEach((name) => require("./routes/" + name)(app));`,
      ["routes/admin/audit.js", "routes/orders.js"],
    ],
    [
      "every file below the folder",
      "for (const file of fs.readdirSync(dir, { recursive: true })) { require(path.join(dir, file)); }",
      EVERY,
    ],
    [
      "a folder that starts at process.cwd()",
      `const routes = path.join(process.cwd(), "src", "routes");
       for (const file of fs.readdirSync(routes)) { require(path.join(routes, file)); }`,
      TOP,
    ],
    [
      "a function that goes into each folder",
      `function load(from) {
         for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
           const at = path.join(from, entry.name);
           if (entry.isDirectory()) { load(at); } else { require(at); }
         }
       }
       load(dir);`,
      EVERY,
    ],
    [
      "a function that asks what each entry is",
      `const load = (from) => {
         fs.readdirSync(from).forEach((name) => {
           const at = path.join(from, name);
           if (fs.statSync(at).isDirectory()) { return load(at); }
           if (fs.statSync(at).isFile()) { require(at); }
         });
       };
       load(dir);`,
      EVERY,
    ],
    [
      "a function that takes the folder, called for two of them",
      `const load = function (from = dir) {
         for (const file of fs.readdirSync(from)) { require(path.join(from, file)); }
       };
       load();
       load(path.join(dir, "admin"));`,
      EVERY,
    ],
    [
      "a function in the function with the loop, which reads a name around both",
      `function start(app) {
         function pathOf(file) { return path.join(dir, file); }
         for (const file of fs.readdirSync(dir)) { app.use(require(pathOf(file))); }
         app.listen(3000);
       }
       start(app);`,
      TOP,
    ],
    [
      "a function that reads several names set in the function with the loop",
      `function start(app) {
         const from = dir;
         const inside = "admin";
         const ending = "";
         for (const file of fs.readdirSync(path.join(dir, "admin"))) { app.use(require(pathOf(file))); }
         function pathOf(file) { return path.join(from, inside, nameOf(file)); }
         function nameOf(file) { return file + ending; }
         app.listen(3000);
       }
       start(app);`,
      ["routes/admin/audit.js"],
    ],
    [
      "a function beside a loop that other statements come after",
      `function pathOf(file) { return path.join(dir, file); }
       for (const file of fs.readdirSync(dir)) { app.use(require(pathOf(file))); }
       app.listen(3000);`,
      TOP,
    ],
  ])("follows %s", (_form, loop, expected) => {
    expect(filesLoaded(REQUIRES + loop)).toEqual(expected);
  });

  it.each<[string, string]>([
    ["continue", `if (file === "users.js") continue;`],
    ["continue in a block", `if (file.startsWith("users")) { continue; }`],
    [
      "two conditions",
      `if (!file.endsWith(".js") || file[0] === "u") continue;`,
    ],
    ["a list of names", `if (["users.js"].includes(file)) { continue; }`],
    ["the place of some text", `if (file.indexOf("users") !== -1) continue;`],
    ["a part of the name", `if (file.split(".")[0] === "users") continue;`],
    ["the last part", `if (file.slice(0, -3) === "users") continue;`],
    [
      "the name without its ending",
      `if (path.parse(file).name === "users") continue;`,
    ],
    [
      "the parts taken by name",
      `const { name } = path.parse(file); if (name === "users") continue;`,
    ],
    ["basename", `if (path.basename(file, ".js") === "users") continue;`],
    [
      "extname",
      `if (path.extname(file) !== ".js" || file === "users.js") continue;`,
    ],
    ["a pattern", "if (!/^o.*\\.js$/.test(file)) continue;"],
    ["match", "if (file.match(/^users/)) continue;"],
  ])("leaves out a file that %s passes over", (_form, condition) => {
    expect(
      filesLoaded(`${REQUIRES}
        for (const file of fs.readdirSync(dir)) { ${condition} require(path.join(dir, file)); }`),
    ).toEqual(["routes/orders.js"]);
  });

  it.each<[string, string]>([
    ["if", `if (file === "orders.js") { require(at); }`],
    ["else", `if (file !== "orders.js") { skip(); } else { require(at); }`],
    ["&&", `file === "orders.js" && require(at);`],
    ["||", `file !== "orders.js" || require(at);`],
    ["a conditional", `const one = file === "orders.js" ? require(at) : null;`],
  ])("takes only the files that %s lets through", (_form, body) => {
    expect(
      filesLoaded(`${REQUIRES}
        for (const file of fs.readdirSync(dir)) { const at = path.join(dir, file); ${body} }`),
    ).toEqual(["routes/orders.js"]);
  });

  it.each<[string, string, string[]]>([
    [
      "filter",
      `fs.readdirSync(dir)
         .filter((file) => file !== "users.js" && file.endsWith(".js"))
         .forEach((file) => require(path.join(dir, file)));`,
      ["routes/orders.js"],
    ],
    [
      "filter and forEach with functions written the old way",
      `fs.readdirSync(dir)
         .filter(function (file) { return file.indexOf(".") !== 0 && file !== "users.js"; })
         .forEach(function (file) { var at = path.join(dir, file); require(at)(app); });`,
      ["routes/orders.js"],
    ],
    [
      "filter with a function that has a name",
      `const isCode = (file) => path.extname(file) === ".js";
       fs.readdirSync(dir).filter(isCode).sort().forEach((file) => require(path.join(dir, file)));`,
      TOP,
    ],
  ])("reads %s", (_form, loop, expected) => {
    expect(filesLoaded(REQUIRES + loop)).toEqual(expected);
  });

  const WITH_TYPES = "fs.readdirSync(folder, { withFileTypes: true })";

  it.each<[string, string, string[]]>([
    [
      "a function that calls itself for each folder",
      `function walk(folder) {
         for (const entry of ${WITH_TYPES}) {
           const at = path.join(folder, entry.name);
           if (entry.isDirectory()) { walk(at); } else { require(at)(app); }
         }
       }
       walk(dir);`,
      EVERY,
    ],
    [
      "two functions that call each other",
      `function walk(folder) {
         for (const entry of ${WITH_TYPES}) { visit(folder, entry); }
       }
       function visit(folder, entry) {
         const at = path.join(folder, entry.name);
         if (entry.isDirectory()) { walk(at); } else { require(at)(app); }
       }
       walk(dir);`,
      EVERY,
    ],
    [
      "callbacks inside each other that call the function around them",
      `const walk = (folder) => {
         ${WITH_TYPES}.forEach((entry) => {
           [path.join(folder, entry.name)].forEach((at) => {
             if (entry.isDirectory()) { walk(at); } else { require(at)(app); }
           });
         });
       };
       walk(dir);`,
      EVERY,
    ],
    [
      "a function called by one that keeps calling itself",
      `function start(attempt) {
         try { load("routes"); } catch { start(attempt + 1); }
       }
       function load(name) {
         fs.readdirSync(path.join(__dirname, name)).forEach((file) => require(path.join(__dirname, name, file))(app));
       }
       start(0);`,
      TOP,
    ],
    [
      "a function that reads the folder from the code around it",
      `function load(app) {
         fs.readdirSync(dir).forEach((file) => require(path.join(dir, file))(app));
       }
       load(app);`,
      TOP,
    ],
    [
      "a function above the constant it reads",
      `function load(app) {
         fs.readdirSync(folder).forEach((file) => require(path.join(folder, file))(app));
       }
       const folder = path.join(__dirname, "routes");
       load(app);`,
      TOP,
    ],
    [
      "a function inside another one",
      `function start(name) {
         const folder = path.join(__dirname, name);
         load();
         function load() {
           fs.readdirSync(folder).forEach((file) => require(path.join(folder, file))(app));
         }
       }
       start("routes");`,
      TOP,
    ],
    [
      "a list that gets another file after the function is written",
      `const files = ["orders"];
       function load() { files.forEach((file) => require("./routes/" + file)(app)); }
       files.push("users");
       load();`,
      TOP,
    ],
    [
      "nothing for a folder that gets a longer name each time",
      `function load(folder) {
         fs.readdirSync(folder).forEach((file) => require(path.join(folder, file))(app));
         if (process.env.MORE) { load(folder + "/more"); }
       }
       load(dir);`,
      [],
    ],
    [
      "nothing for functions that only call each other",
      `function walk(folder) { visit(folder); }
       function visit(folder) {
         walk(folder);
         fs.readdirSync(folder).forEach((file) => require(path.join(folder, file))(app));
       }`,
      [],
    ],
    [
      "nothing for a path that is made from itself",
      "fs.readdirSync(dir).forEach((file) => { var at = path.join(at, file); require(at)(app); });",
      [],
    ],
    [
      "nothing for a folder that is its own default",
      `function load(folder = folder) {
         fs.readdirSync(folder).forEach((file) => require(path.join(folder, file))(app));
       }
       load();`,
      [],
    ],
  ])("reads %s", (_form, loop, expected) => {
    expect(filesLoaded(REQUIRES + loop)).toEqual(expected);
  });

  it.each<[string, string, string[]]>([
    [
      "import() of a relative path",
      `for (const file of fs.readdirSync(path.join(import.meta.dirname, "routes"))) {
         await import(\`./routes/\${file}\`);
       }`,
      TOP,
    ],
    [
      "import() of a file URL",
      `const names = (await readdir(join(here, "routes"))).filter((one) => one.endsWith(".js"));
       await Promise.all(names.map(async (name) => {
         const loaded = await import(pathToFileURL(join(here, "routes", name)).href);
       }));`,
      TOP,
    ],
    [
      "a URL for the folder",
      `const routes = new URL("./routes/", import.meta.url);
       for (const file of await readdir(routes)) { await import(new URL(file, routes)); }`,
      TOP,
    ],
    [
      "then",
      `readdir(join(here, "routes")).then((files) => {
         files.forEach((file) => import("./routes/" + file));
       });`,
      TOP,
    ],
    [
      "a require that createRequire made",
      `import { createRequire } from "node:module";
       const load = createRequire(import.meta.url);
       for (const file of fs.readdirSync(join(here, "routes"))) { load("./routes/" + file); }`,
      TOP,
    ],
    [
      "glob",
      `import { globSync } from "glob";
       for (const file of globSync("src/routes/**/*.js", { absolute: true })) { await import(file); }`,
      EVERY,
    ],
    [
      "a glob library with a folder and two patterns",
      `import fg from "fast-glob";
       for (const file of fg.sync(["routes/**/*.js", "!**/audit.js"], { cwd: here })) {
         await import("./" + file);
       }`,
      TOP,
    ],
    [
      "import.meta.glob",
      `const found = import.meta.glob("./routes/*.js");
       for (const load of Object.values(found)) { await load(); }`,
      TOP,
    ],
    [
      "import.meta.glob by its keys",
      `for (const [at, load] of Object.entries(import.meta.glob(["./routes/**/*.js", "!**/users.js"]))) {
         const loaded = await load();
       }`,
      ["routes/admin/audit.js", "routes/orders.js"],
    ],
  ])("follows %s", (_form, loop, expected) => {
    expect(filesLoaded(IMPORTS + loop)).toEqual(expected);
  });

  it("follows require.context, with the folders below it or without", () => {
    const loop = "context.keys().forEach((key) => { context(key); });";
    expect(
      filesLoaded(
        `const context = require.context("./routes", true, /\\.js$/); ${loop}`,
      ),
    ).toEqual(EVERY);
    expect(
      filesLoaded(
        `const context = require.context("./routes", false, /orders/); ${loop}`,
      ),
    ).toEqual(["routes/orders.js"]);
  });

  it("gives a name of the loop the module that an eager import.meta.glob has", () => {
    const loads = loadsIn(
      `for (const loaded of Object.values(import.meta.glob("./routes/*.js", { eager: true }))) {
         app.use(loaded.default);
       }`,
    );
    const named = [...(loads?.byNode ?? [])].map(([node, files]) => [
      node.getText(),
      files.map((one) => one.gives),
    ]);
    expect(named).toEqual([["loaded", ["namespace", "namespace"]]]);
  });

  it("knows a TypeScript file by the name it has once it's compiled", () => {
    const loop = (ending: string): string =>
      `${IMPORTS}
       const folder = path.join(here, "plugins");
       for (const file of fs.readdirSync(folder).filter((one) => one.endsWith("${ending}"))) {
         await import(path.join(folder, file));
       }`;
    expect(filesLoaded(loop(".ts"), "app.ts")).toEqual(["plugins/cors.ts"]);
    expect(filesLoaded(loop(".js"), "app.ts")).toEqual(["plugins/cors.ts"]);
    expect(filesLoaded(loop(".js"), "app.js")).toEqual([]);
  });

  it.each<[string, string]>([
    [
      "a folder that comes from the environment",
      "for (const file of fs.readdirSync(process.env.ROUTES)) { require(path.join(process.env.ROUTES, file)); }",
    ],
    [
      "a folder that isn't there",
      `for (const file of fs.readdirSync("./plugins")) { require("./plugins/" + file); }`,
    ],
    [
      "a filter that a package has",
      `const isRoute = require("is-route");
       fs.readdirSync(dir).filter(isRoute).forEach((file) => require(path.join(dir, file)));`,
    ],
    [
      "a path that only a caller elsewhere knows",
      "module.exports = (name) => require(name);",
    ],
    [
      "one name that can't be read among others that can",
      `["orders", process.env.EXTRA].forEach((name) => require("./routes/" + name));`,
    ],
    [
      "a require that the file declares itself",
      `function require(name) { return name; }
       for (const file of fs.readdirSync(dir)) { require(path.join(dir, file)); }`,
    ],
  ])("says nothing about %s", (_form, loop) => {
    expect(filesLoaded(REQUIRES + loop)).toEqual([]);
  });

  it("lists nothing for a file whose loads are written out", () => {
    const project = projectWith(
      `const fs = require("fs"); fs.readdirSync(__dirname); require("./routes/orders")(app); import("./routes/users.js");`,
    );
    const file = project.getSourceFileOrThrow(path.join(root, "src/app.js"));
    expect(folderLoadsIn(file)).toBeNull();
    expect([...runReadsOf(project).listings.keys()]).toEqual([]);
  });

  it("doesn't list a folder outside the project", () => {
    const project = projectWith(
      `${REQUIRES}
       const top = path.resolve(__dirname, "../..");
       for (const file of fs.readdirSync(top, { recursive: true })) { require(path.join(top, file)); }`,
    );
    const file = project.getSourceFileOrThrow(path.join(root, "src/app.js"));
    const listing = vi.spyOn(fs, "readdirSync");
    expect(filesLoadedInLoops(file)).toEqual([]);
    expect(listing.mock.calls.map(([folder]) => folder)).not.toContain(
      path.dirname(root),
    );
    listing.mockRestore();
    expect([...runReadsOf(project).listings.keys()]).not.toContain(
      path.join(path.dirname(root), "**"),
    );
  });

  it("counts the folder among what each reader of the loads has read", () => {
    const project = projectWith(
      `${REQUIRES} for (const file of fs.readdirSync(dir)) { require(path.join(dir, file)); }`,
    );
    const file = project.getSourceFileOrThrow(path.join(root, "src/app.js"));
    const listing = path.join(root, "src/routes/*");
    for (const reader of ["the first", "a later one"]) {
      const sink = createDependencySink();
      const loaded = withDependencySink(sink, () => filesLoadedInLoops(file));
      expect(loaded.map((one) => one.getBaseName())).toEqual([
        "orders.js",
        "users.js",
      ]);
      expect([...sink.files].map(listingOf), reader).toContain(listing);
    }
    expect([...runReadsOf(project).listings.keys()]).toContain(listing);
  });
});
