import { describe, expect, it } from "vitest";

import { catchMatch, getsOut, handedOnBy } from "./caughtOnTheWay.js";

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
