import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { ResolutionStore } from "../facts/store.js";
import { handedOnBy } from "./handedOn.js";
import { listingOf } from "./libraryWrapperReading.js";

import type { LibraryWrapper } from "@suss/extractor";

const LISTED: readonly LibraryWrapper[] = [
  {
    module: "acme-key",
    name: "default",
    versions: { library: "acme-key", versions: "*" },
    refuses: [{ when: "the request has no key", status: 401 }],
  },
  {
    module: "acme-log",
    name: "default",
    versions: { library: "acme-log", versions: "*" },
    refuses: [],
  },
];

/** What `guard` hands its request to, by name, with a question mark when it may not. */
function handedOn(
  guard: string,
  continuationParam: number | undefined = 2,
): string[] {
  const file = createTestProject().createSourceFile(
    "/app/guard.ts",
    `
      import key from "acme-key";
      import log from "acme-log";
      import other from "acme-other";
      function own(req, res, next) { next(); }
      export ${guard}
    `,
  );
  const found = handedOnBy(
    {
      func: file.getFunctionOrThrow("guard"),
      continuationParam,
      name: "guard",
      role: { what: "middleware", runs: "before" },
    },
    listingOf(LISTED),
    new ResolutionStore(),
  );
  return found.map(({ reference }) => {
    const known = reference.unread === undefined ? "" : " (unread)";
    const maybe = reference.mayNotRun === undefined ? "" : "?";
    return `${reference.name}${known}${maybe}`;
  });
}

describe("handedOnBy", () => {
  it.each([
    [
      "a package's middleware the pack lists",
      "function guard(req, res, next) { key()(req, res, next); }",
      ["middleware key"],
    ],
    [
      "one no pack lists",
      "function guard(req, res, next) { return other()(req, res, next); }",
      ["middleware other (unread)"],
    ],
    [
      "one kept in a constant first",
      "function guard(req, res, next) { const check = other(); check(req, res, next); }",
      ["middleware check (unread)"],
    ],
    [
      "one that only gets it on some paths",
      "function guard(req, res, next) { if (req.open) { return next(); } other()(req, res, next); }",
      ["middleware other (unread)?"],
    ],
    [
      "one in a branch",
      "function guard(req, res, next) { if (req.open) { next(); } else { key()(req, res, next); } }",
      ["middleware key?"],
    ],
    [
      "each of several",
      "function guard(req, res, next) { if (req.token) { key()(req, res, next); } else { other()(req, res, next); } }",
      ["middleware key?", "middleware other (unread)?"],
    ],
  ])("finds %s", (_, guard, expected) => {
    expect(handedOn(guard)).toEqual(expected);
  });

  it.each([
    [
      "one that never responds",
      "function guard(req, res, next) { log()(req, res, next); }",
    ],
    [
      "a function of the project's, which suss reads",
      "function guard(req, res, next) { own(req, res, next); }",
    ],
    [
      "a call that doesn't get what comes next",
      "function guard(req, res, next) { other(req, res); next(); }",
    ],
    [
      "a call that doesn't get the response",
      "function guard(req, res, next) { other(next); }",
    ],
    [
      "what the caller passes in",
      "function guard(req, res, next, check) { check(req, res, next); }",
    ],
  ])("leaves out %s", (_, guard) => {
    expect(handedOn(guard)).toEqual([]);
  });

  it("finds nothing in a function that gets nothing to go on with", () => {
    const guard = "function guard(req, res) { other()(req, res); }";

    expect(handedOn(guard, undefined)).toEqual([]);
    expect(handedOn(guard)).toEqual([]);
  });

  it("reads one that gets the request and the response as one value", () => {
    expect(
      handedOn(
        "function guard(c, next) { const check = key(); return check(c, next); }",
        1,
      ),
    ).toEqual(["middleware key"]);
  });
});
