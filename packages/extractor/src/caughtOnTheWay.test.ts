import { describe, expect, it } from "vitest";

import {
  catchMatch,
  getsOut,
  handedOnBy,
  handlersCatching,
  whyMaybeCaught,
} from "./caughtOnTheWay.js";

import type { CatchClause, CaughtBy } from "@suss/behavioral-ir";
import type { Answer, Arrival, ExceptionRead } from "./caughtOnTheWay.js";

const MISSING: ExceptionRead = {
  exceptionType: "Missing",
  exceptionAncestors: ["NotFound", "Exception"],
};
const UNREAD: ExceptionRead = { exceptionType: null };
const PARTLY_READ: ExceptionRead = {
  exceptionType: "Lost",
  exceptionAncestors: ["Base"],
  ancestryIncomplete: true,
};

describe("catchMatch", () => {
  const cases: Array<[string, CatchClause, ExceptionRead, Answer]> = [
    ["a handler with no list catches anything", {}, MISSING, "yes"],
    [
      "a handler whose classes the run could not read may catch it",
      { mayCatchAny: true },
      MISSING,
      "maybe",
    ],
    [
      "an exception of a class the run could not read may be caught",
      { catches: ["NotFound"] },
      UNREAD,
      "maybe",
    ],
    [
      "a handler that lists an ancestor catches it",
      { catches: ["KeyError", "NotFound"] },
      MISSING,
      "yes",
    ],
    [
      "a handler that lists another class does not",
      { catches: ["KeyError"] },
      MISSING,
      "no",
    ],
    [
      "a handler that lists a class the exception's unread ancestors may include may catch it",
      { catches: ["KeyError"], mayCatchUnreadClasses: true },
      PARTLY_READ,
      "maybe",
    ],
    [
      "a fully read exception is not caught by a class it lacks, even when the handler may list unread ones",
      { catches: ["KeyError"], mayCatchUnreadClasses: true },
      MISSING,
      "no",
    ],
    [
      "a handler with an unread class in its list may catch anything",
      { catches: ["KeyError"], mayCatchAny: true },
      MISSING,
      "maybe",
    ],
  ];

  it.each(cases)("%s", (_name, listed, exception, answer) => {
    expect(catchMatch(listed, exception)).toBe(answer);
  });
});

describe("catchMatch for an error raised again, which may be of a class under its own", () => {
  const raisedAgain = (mayBeSubclass: "read" | "any"): ExceptionRead => ({
    exceptionType: "NotFound",
    exceptionAncestors: ["Exception"],
    mayBeSubclass,
  });
  const cases: Array<[string, CatchClause, ExceptionRead, Answer]> = [
    [
      "a handler that lists the class surely catches it",
      { catches: ["NotFound"] },
      raisedAgain("read"),
      "yes",
    ],
    [
      "a handler that lists a class under it may catch it",
      {
        catches: ["Missing"],
        catchesAncestry: { Missing: { ancestors: ["NotFound", "Exception"] } },
      },
      raisedAgain("read"),
      "maybe",
    ],
    [
      "a handler that lists a class beside it does not",
      {
        catches: ["KeyError"],
        catchesAncestry: { KeyError: { ancestors: ["Exception"] } },
      },
      raisedAgain("any"),
      "no",
    ],
    [
      "a handler for a class with unread parents may catch it when an unread class may be under it",
      {
        catches: ["Gem::Denied"],
        catchesAncestry: {
          "Gem::Denied": { ancestors: ["Exception"], incomplete: true },
        },
      },
      raisedAgain("any"),
      "maybe",
    ],
    [
      "a handler for a class with unread parents does not when no unread class can be under it",
      {
        catches: ["Gem::Denied"],
        catchesAncestry: {
          "Gem::Denied": { ancestors: ["Exception"], incomplete: true },
        },
      },
      raisedAgain("read"),
      "no",
    ],
    [
      "a handler whose classes have no ancestry read may catch it",
      { catches: ["Missing"] },
      raisedAgain("read"),
      "maybe",
    ],
    [
      "a handler for a class under one built exactly does not catch it",
      {
        catches: ["Missing"],
        catchesAncestry: { Missing: { ancestors: ["NotFound", "Exception"] } },
      },
      { exceptionType: "NotFound", exceptionAncestors: ["Exception"] },
      "no",
    ],
  ];

  it.each(cases)("%s", (_name, listed, exception, answer) => {
    expect(catchMatch(listed, exception)).toBe(answer);
  });
});

describe("catchMatch by the library an unread class comes from", () => {
  const fromGem: ExceptionRead = {
    exceptionType: "Gatekeeper::Denied",
    exceptionAncestors: ["Exception"],
    ancestryIncomplete: true,
    unreadFrom: ["Gatekeeper"],
  };
  const listing = (
    name: string,
    entry: NonNullable<CatchClause["catchesAncestry"]>[string],
  ): CatchClause => ({
    catches: [name],
    mayCatchUnreadClasses: true,
    catchesAncestry: { [name]: entry },
  });
  const ofLibrary = (library: string) => ({
    ancestors: ["Exception"],
    subclassesFrom: { from: "library" as const, library },
  });
  const raisedAgain = (
    subclassesFrom: ExceptionRead["subclassesFrom"],
  ): ExceptionRead => ({
    exceptionType: "ActiveRecord::RecordNotFound",
    exceptionAncestors: ["StandardError", "Exception"],
    mayBeSubclass: "any",
    subclassesFrom,
  });
  const unreadOf = (unreadFrom?: string[]) => ({
    ancestors: ["Exception"],
    incomplete: true,
    ...(unreadFrom === undefined ? {} : { unreadFrom }),
  });
  const cases: Array<[string, CatchClause, ExceptionRead, Answer]> = [
    [
      "a handler for one of the language's own classes may catch a raise of a gem's unread class",
      listing("StandardError", {
        ancestors: ["Exception"],
        subclassesFrom: { from: "anyLibrary" },
      }),
      fromGem,
      "maybe",
    ],
    [
      "a handler for another library's class does not",
      listing("ActiveRecord::RecordNotFound", ofLibrary("ActiveRecord")),
      fromGem,
      "no",
    ],
    [
      "a handler for a class of the same library may",
      listing("Gatekeeper::Error", ofLibrary("Gatekeeper")),
      fromGem,
      "maybe",
    ],
    [
      "a handler for a project class does not",
      listing("Halted", { ancestors: ["Exception"] }),
      fromGem,
      "no",
    ],
    [
      "a handler may catch it when the run can't tell the library",
      listing("ActiveRecord::RecordNotFound", ofLibrary("ActiveRecord")),
      { ...fromGem, unreadFrom: undefined },
      "maybe",
    ],
    [
      "a library's class raised again may have a handler for an unread class of its library under it",
      listing("ActiveRecord::SoleRecordExceeded", unreadOf(["ActiveRecord"])),
      raisedAgain({ from: "library", library: "ActiveRecord" }),
      "maybe",
    ],
    [
      "but not one for an unread class of another library",
      listing("Gatekeeper::Denied", unreadOf(["Gatekeeper"])),
      raisedAgain({ from: "library", library: "ActiveRecord" }),
      "no",
    ],
    [
      "one of the language's own classes raised again may have any unread class under it",
      listing("Gatekeeper::Denied", unreadOf(["Gatekeeper"])),
      raisedAgain({ from: "anyLibrary" }),
      "maybe",
    ],
    [
      "a class raised again may have an unread class under it when the run can't tell the libraries",
      listing("Gatekeeper::Denied", unreadOf()),
      raisedAgain({ from: "library", library: "ActiveRecord" }),
      "maybe",
    ],
  ];

  it.each(cases)("%s", (_name, listed, exception, answer) => {
    expect(catchMatch(listed, exception)).toBe(answer);
  });
});

describe("catchMatch for a raise that may be of one of several classes", () => {
  const oneOfThree: ExceptionRead = {
    exceptionType: "HTTPException",
    exceptionAncestors: ["Exception"],
    orClasses: [
      {
        exceptionType: "NotFound",
        exceptionAncestors: ["HTTPException", "Exception"],
      },
      { exceptionType: "LookupError", exceptionAncestors: ["Exception"] },
    ],
  };
  const cases: Array<[string, CatchClause, Answer]> = [
    [
      "a handler that catches every one surely catches it",
      { catches: ["Exception"] },
      "yes",
    ],
    [
      "a handler that catches some of them may catch it",
      { catches: ["NotFound"] },
      "maybe",
    ],
    [
      "a handler for a class outside the first one may catch it",
      { catches: ["LookupError"] },
      "maybe",
    ],
    [
      "a handler that catches none of them does not",
      { catches: ["KeyError"] },
      "no",
    ],
  ];

  it.each(cases)("%s", (_name, listed, answer) => {
    expect(catchMatch(listed, oneOfThree)).toBe(answer);
  });
});

const tryOf = (...clauses: CatchClause[]): CaughtBy => ({ clauses });

describe("getsOut", () => {
  const cases: Array<
    [string, CaughtBy[][] | undefined, Arrival, ExceptionRead, Answer]
  > = [
    [
      "a call with no handlers lets it out",
      undefined,
      "thrown",
      MISSING,
      "yes",
    ],
    [
      "a try that catches its class stops it",
      [[tryOf({ catches: ["NotFound"] })]],
      "thrown",
      MISSING,
      "no",
    ],
    [
      "a try that catches another class lets it out",
      [[tryOf({ catches: ["KeyError"] })]],
      "thrown",
      MISSING,
      "yes",
    ],
    [
      "a handler that raises again on every path lets it out",
      [[tryOf({ catches: ["NotFound"], raisesAgain: true })]],
      "thrown",
      MISSING,
      "yes",
    ],
    [
      "a path that raises again only for its class lets it out",
      [
        [
          tryOf({
            raisesAgain: [
              { tests: [{ catches: ["NotFound"], matches: true }] },
            ],
          }),
        ],
      ],
      "thrown",
      MISSING,
      "yes",
    ],
    [
      "a path that raises again only for another class stops it",
      [
        [
          tryOf({
            raisesAgain: [
              { tests: [{ catches: ["KeyError"], matches: true }] },
            ],
          }),
        ],
      ],
      "thrown",
      MISSING,
      "no",
    ],
    [
      "a path that raises again unless it is its class stops it",
      [
        [
          tryOf({
            raisesAgain: [
              { tests: [{ catches: ["NotFound"], matches: false }] },
            ],
          }),
        ],
      ],
      "thrown",
      MISSING,
      "no",
    ],
    [
      "a path that raises again under another condition may let it out",
      [[tryOf({ raisesAgain: [{ tests: [], conditional: true }] })]],
      "thrown",
      MISSING,
      "maybe",
    ],
    [
      "a try that does not see a thrown error lets it out",
      [[{ clauses: [{}], thrown: "no" }]],
      "thrown",
      MISSING,
      "yes",
    ],
    [
      "a try that may see a rejection may stop it",
      [[{ clauses: [{}], rejected: "may" }]],
      "rejected",
      MISSING,
      "maybe",
    ],
    [
      "a clause that may catch it, before one that surely does, still stops it",
      [[tryOf({ mayCatchAny: true }, { catches: ["NotFound"] })]],
      "thrown",
      MISSING,
      "no",
    ],
    [
      "a clause that may catch it, with nothing after it that does, may let it out",
      [[tryOf({ mayCatchAny: true })]],
      "thrown",
      MISSING,
      "maybe",
    ],
    [
      "an outer try catches what the inner one raises again",
      [
        [
          tryOf({ catches: ["NotFound"], raisesAgain: true }),
          tryOf({ catches: ["Exception"] }),
        ],
      ],
      "thrown",
      MISSING,
      "no",
    ],
    [
      "an outer try sees what the inner one does not catch",
      [[tryOf({ catches: ["KeyError"] }), tryOf({ catches: ["NotFound"] })]],
      "thrown",
      MISSING,
      "no",
    ],
    [
      "a call written in two places gets out when one place has no handler",
      [[tryOf({ catches: ["NotFound"] })], []],
      "thrown",
      MISSING,
      "yes",
    ],
  ];

  it.each(cases)("%s", (_name, caughtBy, arrival, exception, answer) => {
    expect(getsOut(caughtBy, exception, arrival)).toBe(answer);
  });
});

describe("whyMaybeCaught", () => {
  const WHY = "the gem's version wasn't read";
  const mayNotSee: CaughtBy = {
    clauses: [{ catches: ["NotFound"] }],
    thrown: "may",
    reason: WHY,
  };
  const cases: Array<
    [string, CaughtBy[][] | undefined, Arrival, string | undefined]
  > = [
    [
      "a handler that may not see it gives its reason",
      [[mayNotSee]],
      "thrown",
      WHY,
    ],
    [
      "a try inside that surely lets it out passes the question on",
      [[tryOf({ catches: ["KeyError"] }), mayNotSee]],
      "thrown",
      WHY,
    ],
    [
      "a handler before it that may catch it for another reason decides",
      [[tryOf({ mayCatchAny: true }), mayNotSee]],
      "thrown",
      undefined,
    ],
    [
      "a handler that may not see it for a reason it didn't give has none",
      [[{ clauses: [{ catches: ["NotFound"] }], thrown: "may" }]],
      "thrown",
      undefined,
    ],
    [
      "a rejection doesn't take the reason given for a throw",
      [[{ ...mayNotSee, rejected: "may" }]],
      "rejected",
      undefined,
    ],
    ["a call with no handlers has none", undefined, "thrown", undefined],
  ];

  it.each(cases)("%s", (_name, caughtBy, arrival, reason) => {
    expect(whyMaybeCaught(caughtBy, MISSING, arrival)).toBe(reason);
  });
});

describe("handedOnBy", () => {
  const cases: Array<[string, CaughtBy[][] | undefined, boolean]> = [
    ["a call with no handlers hands nothing on", undefined, false],
    [
      "a catch for its class that passes it to next hands it on",
      [[tryOf({ catches: ["NotFound"], handsOn: true })]],
      true,
    ],
    [
      "a catch for its class that does something else keeps it",
      [[tryOf({ catches: ["NotFound"] })]],
      false,
    ],
    [
      "a catch for another class that passes it to next leaves it to the next catch",
      [
        [
          tryOf(
            { catches: ["KeyError"], handsOn: true },
            { catches: ["Exception"] },
          ),
        ],
      ],
      false,
    ],
  ];

  it.each(cases)("%s", (_name, caughtBy, handedOn) => {
    expect(handedOnBy(caughtBy, MISSING)).toBe(handedOn);
  });
});

describe("handlersCatching", () => {
  it("lists each clause that may catch it, up to the first that surely does", () => {
    const clauses = [
      { catches: ["KeyError"] },
      { catches: ["Base"], mayCatchUnreadClasses: true },
      { catches: ["NotFound"] },
      {},
    ];
    expect(handlersCatching(clauses, MISSING)).toEqual({
      handlers: [2],
      surely: true,
    });
    expect(handlersCatching(clauses, UNREAD)).toEqual({
      handlers: [0, 1, 2, 3],
      surely: true,
    });
  });

  it("is not sure when no clause surely catches it", () => {
    expect(
      handlersCatching(
        [{ catches: ["KeyError"] }, { mayCatchAny: true }],
        MISSING,
      ),
    ).toEqual({ handlers: [1], surely: false });
  });
});
