import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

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
import { extractCopy, removeRunDirectory, runDirectory } from "./suss.js";

import type { Reading } from "./passedApp.js";
import type { RouteRow, Status } from "./rows.js";

function route(path: string, statuses: Status[], method = "GET"): RouteRow {
  return { kind: "route", method, path, statuses };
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
    expect(gradeForm(sent, { routes: [orders], unread: [null] })).toEqual(
      grade,
    );
    expect(gradeForm(sent, { routes: [orders], unread: ["/notes"] })).toEqual(
      grade,
    );
  });

  it("is silent when no entry covers the route that's left out", () => {
    expect(gradeForm(sent, { routes: [orders], unread: ["/n"] })).toEqual({
      verdict: "silent",
      detail: "GET /notes is missing",
    });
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
    const unread = { routes: [orders], unread: [null] };
    const unreadStatus = {
      routes: [orders, route("/notes", ["unread"])],
      unread: [],
    };
    expect(gradeForm(sent, unread, "route").verdict).toBe("right");
    expect(gradeForm(sent, unread, "status").verdict).toBe("in doubt");
    expect(gradeForm(sent, unreadStatus, "status").verdict).toBe("right");
    expect(gradeForm(sent, unreadStatus, "route").verdict).toBe("in doubt");
  });
});

describe.each(PASSED_APP_FRAMEWORKS)("an app passed on, in %s", (framework) => {
  const forms = formsOf(framework);
  const config = readConfig(framework);
  const recorded = readRecorded()[framework];
  const bugs = readBugs(framework);
  let out = "";
  let copy = "";
  let readingOf: (form: string) => Reading;

  beforeAll(() => {
    const root = path.join(os.tmpdir(), "suss-conformance");
    out = runDirectory(root, `passed-app-${framework}`);
    copy = runDirectory(root, `passed-app-${framework}-forms`);
    copyForms(framework, copy);
    readingOf = readingsOf(extractCopy(copy, config, out));
  });

  afterAll(() => {
    removeRunDirectory(out);
    removeRunDirectory(copy);
  });

  it("has recorded every form, on the version it asks for", () => {
    expect(
      Object.keys(recorded.sent).sort(),
      "Run `npm run -w @suss/conformance passed-app:record`.",
    ).toEqual(forms);
    for (const name of config.packages) {
      expect(recorded.packages[name]).toBe(
        INSTALLERS[config.install].pinned(frameworkDir(framework), name),
      );
    }
  });

  it("lists each form once at most in bugs.json, and no other name", () => {
    const listed = bugs.flatMap((bug) => bug.forms);
    expect(listed.filter((form) => !forms.includes(form))).toEqual([]);
    expect(listed).toEqual([...new Set(listed)]);
  });

  it.each(forms)("reads %s the way it runs, or as bugs.json says", (form) => {
    expect(
      gradeForm(
        recorded.sent[form] ?? {},
        readingOf(form),
        config.mayBeUnread?.[form],
      ),
      `suss reads ${framework}/${form} in another way than recorded.json and bugs.json say. When it's right now, take the form out of bugs.json.`,
    ).toEqual(knownGrade(bugs, form));
  });
});
