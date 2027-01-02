import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { withImports, writeWithImports } from "./importForms.js";
import { INSTALLERS } from "./installers.js";
import {
  copyForms,
  formsOf,
  frameworkDir,
  gradeForm,
  knownGrade,
  PASSED_APP_FRAMEWORKS,
  readBugs,
  readConfig,
  readingsOf,
  readRecorded,
} from "./passedApp.js";
import {
  extractCopyAsync,
  mapWithConcurrency,
  removeRunDirectory,
  runDirectory,
} from "./suss.js";

import type {
  LoadedWith,
  PassedAppFramework,
  Reading,
  UnreadRequests,
} from "./passedApp.js";
import type { RouteRow, Status } from "./rows.js";

function route(path: string, statuses: Status[], method = "GET"): RouteRow {
  return { kind: "route", method, path, statuses };
}

function unread(
  path: string | null,
  methods: readonly string[] | null = null,
): UnreadRequests {
  return { methods, path };
}

describe("gradeForm", () => {
  const sent = { "GET /notes": [200], "GET /orders": [200] };
  const orders = route("/orders", [200]);

  it("is right when every route is there with its statuses", () => {
    const reading: Reading = {
      routes: [orders, route("/notes", [200], "*")],
      unread: [],
    };
    expect(gradeForm(sent, reading).verdict).toBe("right");
  });

  it("is in doubt when an entry says that something at the route is unread", () => {
    const grade = { verdict: "in doubt", detail: "GET /notes is unread" };
    for (const one of [
      unread(null),
      unread("/notes"),
      unread("/notes/{path*}"),
      unread("/notes", ["GET", "HEAD"]),
    ]) {
      expect(gradeForm(sent, { routes: [orders], unread: [one] })).toEqual(
        grade,
      );
    }
  });

  it("is silent when no entry covers the route that's left out", () => {
    for (const one of [unread("/n"), unread("/notes", ["POST"])]) {
      expect(gradeForm(sent, { routes: [orders], unread: [one] })).toEqual({
        verdict: "silent",
        detail: "GET /notes is missing",
      });
    }
  });

  it("is wrong with a route or a status that the form doesn't have", () => {
    const reading: Reading = {
      routes: [orders, route("/items", [200]), route("/notes", [200, 401])],
      unread: [],
    };
    expect(gradeForm(sent, reading)).toEqual({
      verdict: "wrong",
      detail: "extra GET /items; GET /notes also has 401",
    });
  });

  it("accepts an unread part that nobody can know from the source", () => {
    const unreadRoute = { routes: [orders], unread: [unread(null)] };
    const unreadStatus = {
      routes: [orders, route("/notes", ["unread"])],
      unread: [],
    };
    expect(gradeForm(sent, unreadRoute, "route").verdict).toBe("right");
    expect(gradeForm(sent, unreadRoute, "status").verdict).toBe("in doubt");
    expect(gradeForm(sent, unreadStatus, "status").verdict).toBe("right");
    expect(gradeForm(sent, unreadStatus, "route").verdict).toBe("in doubt");
  });
});

describe("withImports", () => {
  const read = (text: string): string =>
    withImports(text, (module) => module === "./names");

  it.each([
    [
      `  const { mountPages: go } = require("./pages");\n  go(app);\n`,
      `import { mountPages as go } from "./pages.js";\n  go(app);\n`,
    ],
    [
      `const names = require("./names");\nnames.add(app);\n`,
      `import * as names from "./names.js";\nnames.add(app);\n`,
    ],
    [
      `const express = require("express");\nexpress();\n`,
      `import express from "express";\nexpress();\n`,
    ],
    [
      `require("./names").createPages(options)(app);\n`,
      `import { createPages } from "./names.js";\ncreatePages(options)(app);\n`,
    ],
    [
      `require("./pages").createPages(options)(app);\n`,
      `import pagesModule from "./pages.js";\npagesModule.createPages(options)(app);\n`,
    ],
    [
      `require("./pages")(app);\n`,
      `import pages from "./pages.js";\npages(app);\n`,
    ],
    ["module.exports = { init, mountPages };", "export { init, mountPages };"],
    [
      "module.exports = function setup() {};",
      "export default function setup() {};",
    ],
  ])("writes %j as %j", (text, expected) => {
    expect(read(text)).toBe(expected);
  });
});

const PROGRAMS: ReadonlyArray<[PassedAppFramework, LoadedWith?]> = [
  ...PASSED_APP_FRAMEWORKS.map((framework): [PassedAppFramework] => [
    framework,
  ]),
  ["express", "import"],
];

const PASSED_APPS = PROGRAMS.map(([framework, loadedWith]) => ({
  framework,
  loadedWith,
  name: loadedWith === undefined ? framework : `${framework}-${loadedWith}`,
}));
const PASSED_CONCURRENCY = 3;
const passedReadings = new Map<
  string,
  ((form: string) => Reading) | { error: unknown }
>();
const passedDirs: string[] = [];

beforeAll(async () => {
  const root = path.join(os.tmpdir(), "suss-conformance");
  await mapWithConcurrency(
    PASSED_APPS,
    PASSED_CONCURRENCY,
    async ({ framework, loadedWith, name }) => {
      const forms = formsOf(framework);
      const config = readConfig(framework);
      const out = runDirectory(root, `passed-app-${name}`);
      const copy = runDirectory(root, `passed-app-${name}-forms`);
      passedDirs.push(out, copy);
      try {
        copyForms(framework, copy);
        if (loadedWith === "import") {
          for (const form of forms) {
            writeWithImports(path.join(copy, form));
          }
        }
        passedReadings.set(
          name,
          readingsOf(await extractCopyAsync(copy, config, out)),
        );
      } catch (error) {
        passedReadings.set(name, { error });
      }
    },
  );
});

afterAll(() => {
  passedDirs.forEach(removeRunDirectory);
});

describe.each(PASSED_APPS)(
  "an app passed on, in $name",
  ({ framework, loadedWith, name }) => {
    const forms = formsOf(framework);
    const config = readConfig(framework);
    const recorded = readRecorded()[framework];
    const bugs = readBugs(framework, loadedWith);

    it("has recorded every form, on the version it asks for", () => {
      expect(
        Object.keys(recorded.sent).sort(),
        "Run `npm run -w @suss/conformance passed-app:record`.",
      ).toEqual(forms);
      for (const pkg of config.packages) {
        expect(recorded.packages[pkg]).toBe(
          INSTALLERS[config.install].pinned(frameworkDir(framework), pkg),
        );
      }
    });

    it("lists each form once at most in bugs.json, and no other name", () => {
      const listed = bugs.flatMap((bug) => bug.forms);
      expect(listed.filter((form) => !forms.includes(form))).toEqual([]);
      expect(listed).toEqual([...new Set(listed)]);
    });

    it.each(forms)("reads %s the way it runs, or as bugs.json says", (form) => {
      const readingOf = passedReadings.get(name);
      if (readingOf === undefined) {
        throw new Error(`No passed-app run recorded for ${name}.`);
      }
      if (typeof readingOf !== "function") {
        throw readingOf.error;
      }
      expect(
        gradeForm(
          recorded.sent[form] ?? {},
          readingOf(form),
          config.mayBeUnread?.[form],
        ),
        `suss reads ${framework}/${form} in another way than recorded.json and bugs.json say. When it's right now, take the form out of bugs.json.`,
      ).toEqual(knownGrade(bugs, form));
    });
  },
);
