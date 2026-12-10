import { describe, expect, it } from "vitest";

import { RunExceptions } from "./exceptionClasses.js";

import type { Ancestry } from "./ancestry.js";

/** The ancestry the run reads for a project class: its own body and each project class above it, then the first class it didn't define. */
function projectClass(
  names: readonly string[],
  outside: string,
): [string, Ancestry] {
  return [
    names[0] ?? "",
    [
      ...names.map((name) => ({ type: "bodies" as const, name, blocks: [] })),
      { type: "unfollowed", name: outside },
    ],
  ];
}

const exceptions = new RunExceptions(
  new Map([
    projectClass(["PlanExceeded", "QuotaError"], "RuntimeError"),
    projectClass(["QuotaError"], "RuntimeError"),
    projectClass(["UpstreamFailed"], "HttpClient::Error"),
    projectClass(["Api::ArgumentError"], "StandardError"),
  ]),
  {
    "Store::RecordNotFound": {
      status: 404,
      ancestors: ["Store::StoreError", "StandardError", "Exception"],
    },
  },
);

const read = (candidates: string[]) =>
  exceptions.read({ text: candidates.at(-1) ?? "", candidates });

describe("what an exception class inherits from", () => {
  it("lists Ruby's own exception classes up to Exception", () => {
    expect(read(["KeyError"])).toEqual({
      name: "KeyError",
      ancestors: ["IndexError", "StandardError", "Exception"],
      incomplete: false,
      subclassesFrom: { from: "anyLibrary" },
      unreadFrom: [],
    });
  });

  it("takes a library's class and its ancestry from the pack, and lets only that library's classes inherit from it", () => {
    expect(read(["Store::RecordNotFound"])).toMatchObject({
      ancestors: ["Store::StoreError", "StandardError", "Exception"],
      incomplete: false,
      subclassesFrom: { from: "library", library: "Store" },
      unreadFrom: [],
    });
  });

  it("follows a project class to the Ruby class it inherits from", () => {
    expect(read(["PlanExceeded"])).toEqual({
      name: "PlanExceeded",
      ancestors: ["QuotaError", "RuntimeError", "StandardError", "Exception"],
      incomplete: false,
      subclassesFrom: null,
      unreadFrom: [],
    });
  });

  it("marks a project class whose ancestry reaches a class the run did not read", () => {
    expect(read(["UpstreamFailed"])).toEqual({
      name: "UpstreamFailed",
      ancestors: ["HttpClient::Error", "Exception"],
      incomplete: true,
      subclassesFrom: null,
      unreadFrom: ["HttpClient"],
    });
  });

  it("knows only that a class the run did not read is an Exception", () => {
    expect(read(["Api::AccessDenied", "AccessDenied"])).toEqual({
      name: "AccessDenied",
      ancestors: ["Exception"],
      incomplete: true,
      subclassesFrom: { from: "library", library: "AccessDenied" },
      unreadFrom: ["AccessDenied"],
    });
  });

  it("takes the top constant of an unread class's name as the library it comes from", () => {
    expect(
      read(["Api::Gatekeeper::Denied", "Gatekeeper::Denied"]),
    ).toMatchObject({
      subclassesFrom: { from: "library", library: "Gatekeeper" },
      unreadFrom: ["Gatekeeper"],
    });
  });

  it("takes the project's class in the enclosing namespace over Ruby's own of the same name", () => {
    expect(read(["Api::ArgumentError", "ArgumentError"])).toMatchObject({
      name: "Api::ArgumentError",
      ancestors: ["StandardError", "Exception"],
    });
  });
});
