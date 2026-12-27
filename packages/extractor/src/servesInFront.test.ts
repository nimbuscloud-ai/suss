/** What a function in front of the routes may do with a request that no route takes. */

import { describe, expect, it } from "vitest";

import { wrapperIndex } from "@suss/behavioral-ir";

import { servesInFront, servesItself } from "./servesInFront.js";

import type { BehavioralSummary, Gap, Output } from "@suss/behavioral-ir";

const GUARD = { file: "proxy.ts", name: "proxy" };
const HANDS_ON: Output = { type: "delegate", to: "next" };
const REWRITES: Output = { type: "delegate", to: "rewrite" };
const THROWS: Output = { type: "throw", exceptionType: "Error", message: null };

const sends = (status: number | null): Output => ({
  type: "response",
  statusCode: status === null ? null : { type: "literal", value: status },
  body: null,
  headers: {},
});

const gap = (type: Gap["type"]): Gap => ({
  type,
  conditions: [],
  consequence: "unknown",
  description: type,
});

interface Read {
  outputs?: Output[];
  gaps?: Gap[];
  inDoubt?: boolean;
}

/** The middleware with these endings, one for each path through it. */
function middleware(
  { file, name }: typeof GUARD,
  { outputs = [], gaps = [], inDoubt = false }: Read,
): BehavioralSummary {
  return {
    kind: "middleware",
    location: { file, range: { start: 1, end: 9 }, exportName: name },
    identity: { name, exportPath: [name], boundaryBinding: null },
    inputs: [],
    transitions: outputs.map((output, at) => ({
      id: `${name}:${at}`,
      conditions: [],
      output,
      effects: [],
      location: { start: 1, end: 9 },
      isDefault: false,
      ...(inDoubt
        ? { confidence: { source: "inferred_static", level: "low" } }
        : {}),
    })),
    gaps,
    confidence: { source: "inferred_static", level: "high" },
  };
}

const given = (read: Read) =>
  servesInFront([GUARD], wrapperIndex([middleware(GUARD, read)]), ["rewrite"]);

const UNREAD = {
  serves: "maybe",
  why: "suss couldn't read everything it does",
};
const REDIRECTS = { serves: "maybe", why: "it redirects some requests" };

describe("whether the function in front of the routes serves a request", () => {
  it.each<[string, Read, unknown]>([
    [
      "refuses some requests and hands the rest on",
      { outputs: [sends(401), THROWS, HANDS_ON] },
      { serves: "no" },
    ],
    [
      "leaves a case to its caller",
      { outputs: [HANDS_ON], gaps: [gap("unhandledCase")] },
      { serves: "no" },
    ],
    ["sends a success", { outputs: [sends(200), HANDS_ON] }, { serves: "yes" }],
    ["rewrites", { outputs: [REWRITES] }, { serves: "yes" }],
    [
      "rewrites, with a part suss couldn't read",
      { outputs: [REWRITES], gaps: [gap("unreadOutcome")] },
      { serves: "yes" },
    ],
    ["redirects", { outputs: [sends(307), HANDS_ON] }, REDIRECTS],
    ["sends a status suss couldn't read", { outputs: [sends(null)] }, UNREAD],
    [
      "has a part suss couldn't read",
      { outputs: [HANDS_ON], gaps: [gap("unfollowedCall")] },
      UNREAD,
    ],
    [
      "has an ending suss is in doubt about",
      { outputs: [sends(401)], inDoubt: true },
      UNREAD,
    ],
  ])("says so for one that %s", (_what, read, answer) => {
    expect(given(read)).toEqual(answer);
  });

  it("takes the functions around it into account", () => {
    const outer = { file: "log.ts", name: "logged" };
    const summaries = wrapperIndex([
      middleware(GUARD, { outputs: [HANDS_ON] }),
      middleware(outer, { outputs: [sends(200), HANDS_ON] }),
    ]);
    expect(servesInFront([outer, GUARD], summaries, [])).toEqual({
      serves: "yes",
    });
    expect(
      servesInFront([{ file: "lib.ts", name: "auth" }, GUARD], summaries, []),
    ).toEqual(UNREAD);
  });
});

describe("whether a middleware serves every request by itself", () => {
  it.each<[string, Read, boolean]>([
    ["sends a success", { outputs: [sends(200)] }, true],
    ["sends a success or refuses", { outputs: [sends(401), sends(200)] }, true],
    ["hands some on", { outputs: [sends(200), HANDS_ON] }, false],
    ["refuses every one", { outputs: [sends(404)] }, false],
    [
      "has a part suss couldn't read",
      { outputs: [sends(200)], gaps: [gap("unfollowedCall")] },
      false,
    ],
  ])("says so for one that %s", (_what, read, answer) => {
    expect(servesItself(middleware(GUARD, read))).toBe(answer);
  });
});
