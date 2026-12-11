import { describe, expect, it } from "vitest";

import { storageBinding } from "@suss/behavioral-ir";

import { controllerActionsPattern } from "./__fixtures__/railsControllerPattern.js";
import { raisedStatusBranches, raisedTerminal } from "./raisedStatuses.js";

import type { CaughtBy, UnreadSubclasses } from "@suss/behavioral-ir";
import type { RbStoragePattern } from "./pack.js";
import type { HandledEffect, HandlerClasses } from "./raisedStatuses.js";

const PATTERN = controllerActionsPattern({
  libraryExceptions: {
    StoreError: { ancestors: ["StandardError"] },
    RecordNotFound: { status: 404, ancestors: ["StoreError", "StandardError"] },
    RecordInvalid: { status: 422, ancestors: ["StoreError", "StandardError"] },
  },
});

/** A handler registered for each of these classes, as the run read them. */
function rescuing(
  names: string[],
  subclassesFrom: UnreadSubclasses | null = null,
): HandlerClasses[] {
  return names.map((name) => ({
    classes: [
      {
        name,
        ancestors: [],
        incomplete: false,
        subclassesFrom,
        unreadFrom: [],
      },
    ],
    someUnread: false,
  }));
}

const STORAGE = [
  {
    raises: [
      { exception: "RecordNotFound", methods: ["find", "find_by!"] },
      { exception: "RecordInvalid", methods: ["save!"] },
      { exception: "LockWaitTimeout", methods: ["lock!"] },
    ],
  } as unknown as RbStoragePattern,
];

function storageCall(
  operation: string,
  caughtBy: CaughtBy[] = [],
): HandledEffect {
  return {
    effect: {
      type: "interaction",
      binding: storageBinding({
        recognition: "store",
        storageSystem: "postgresql",
        scope: "default",
        container: "orders",
      }),
      callee: `Order.${operation}`,
      interaction: {
        class: "storage-access",
        kind: "read",
        fields: [],
        operation,
      },
    },
    caughtBy,
  };
}

const AT = { start: 1, end: 3 };

function statuses(effects: HandledEffect[], rescued: string[] = []): unknown[] {
  return raisedStatusBranches(
    PATTERN,
    STORAGE,
    effects,
    rescuing(rescued),
    AT,
  ).map((branch) => branch.terminal.statusCode);
}

describe("raisedStatusBranches", () => {
  it("responds with the library's status for each exception a model call in the body raises", () => {
    expect(
      statuses([
        storageCall("find_by!"),
        storageCall("save!"),
        storageCall("where"),
      ]),
    ).toEqual([
      { type: "literal", value: 404 },
      { type: "literal", value: 422 },
    ]);
  });

  it("throws instead of responding when the controller rescues that exception or one it inherits from", () => {
    const thrown = (rescued: string[]) =>
      raisedStatusBranches(
        PATTERN,
        STORAGE,
        [storageCall("find")],
        rescuing(rescued),
        AT,
      ).map((branch) => [branch.terminal.kind, branch.terminal.exceptionType]);
    expect(thrown(["RecordNotFound"])).toEqual([["throw", "RecordNotFound"]]);
    expect(thrown(["StoreError"])).toEqual([["throw", "RecordNotFound"]]);
    expect(thrown(["OtherError"])).toEqual([["response", null]]);
  });

  it("gives the throw the ancestry the pack lists, so composition can match the handler", () => {
    const [branch] = raisedStatusBranches(
      PATTERN,
      STORAGE,
      [storageCall("find")],
      rescuing(["StoreError"]),
      AT,
    );
    expect(branch?.terminal.exceptionAncestry).toEqual({
      ancestors: ["StoreError", "StandardError"],
      incomplete: false,
    });
  });

  it("throws an exception the library sends no status for only when the controller rescues it", () => {
    const kinds = (rescued: Parameters<typeof raisedStatusBranches>[3]) =>
      raisedStatusBranches(
        PATTERN,
        STORAGE,
        [storageCall("lock!")],
        rescued,
        AT,
      ).map((branch) => branch.terminal.kind);
    expect(kinds(rescuing(["LockWaitTimeout"]))).toEqual(["throw"]);
    expect(kinds(rescuing(["StandardError"], { from: "anyLibrary" }))).toEqual([
      "throw",
    ]);
    expect(kinds(rescuing(["StoreError"]))).toEqual([]);
    expect(kinds(rescuing([]))).toEqual([]);
  });

  it("throws where a handler whose classes the run could not read may catch it, keeping the library's status for the route", () => {
    const rescued = [{ classes: [], someUnread: true }];
    const terminal = raisedTerminal(
      PATTERN,
      {
        name: "RecordNotFound",
        ancestors: [],
        incomplete: false,
        subclassesFrom: null,
        unreadFrom: [],
      },
      rescued,
      AT,
    );
    expect([terminal.kind, terminal.statusWhenUncaught]).toEqual([
      "throw",
      404,
    ]);
  });

  it("throws from a filter, whose handlers differ by route, with the library's status for the route", () => {
    const branches = raisedStatusBranches(
      PATTERN,
      STORAGE,
      [storageCall("find"), storageCall("lock!")],
      "eachRoute",
      AT,
    );
    expect(
      branches.map((branch) => [
        branch.terminal.kind,
        branch.terminal.exceptionType,
        branch.terminal.statusWhenUncaught,
      ]),
    ).toEqual([
      ["throw", "RecordNotFound", 404],
      ["throw", "LockWaitTimeout", undefined],
    ]);
  });

  it("throws with no class for an exception the source computes", () => {
    const terminal = raisedTerminal(PATTERN, null, rescuing([]), AT);
    expect([terminal.kind, terminal.exceptionType]).toEqual(["throw", null]);
    expect(terminal.exceptionAncestry).toBeUndefined();
  });

  it("says which handlers each call that raises the exception is under", () => {
    const notFound = [{ clauses: [{ catches: ["RecordNotFound"] }] }];
    const branches = raisedStatusBranches(
      PATTERN,
      STORAGE,
      [
        storageCall("find", notFound),
        storageCall("find_by!"),
        storageCall("save!"),
      ],
      rescuing([]),
      AT,
    );
    expect(
      branches.map(({ caughtBy, raised }) => [caughtBy, raised?.exceptionType]),
    ).toEqual([
      [[notFound, []], "RecordNotFound"],
      [undefined, undefined],
    ]);
  });

  it("adds nothing for a body that makes no raising call", () => {
    expect(statuses([storageCall("find_by")])).toEqual([]);
    expect(statuses([])).toEqual([]);
  });
});
