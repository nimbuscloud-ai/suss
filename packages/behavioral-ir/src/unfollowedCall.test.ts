import { describe, expect, it } from "vitest";

import {
  StopList,
  unfollowedCallGap,
  worthRecording,
} from "./unfollowedCall.js";

import type { UnfollowedReason } from "./unfollowedCall.js";

describe("unfollowed calls", () => {
  it("records the stops that point at code the project owns", () => {
    const recorded: Record<UnfollowedReason, boolean> = {
      noBody: true,
      unsettledValue: true,
      multipleSources: true,
      outsideRun: false,
      noDeclaration: false,
      callerSupplied: false,
      multipleReceivers: true,
      unboundParameter: true,
      definedAtLoadTime: true,
      behindUnreadAncestor: true,
      selfCallInMixin: true,
      unsettledJob: true,
      handedBlock: true,
      unreadHook: true,
      unfollowedHook: true,
      callInHook: true,
      unreadBeforeRoute: true,
      unreadAroundRoute: true,
      unreadOnError: true,
      unreadInsideRoute: true,
      unlistedInPack: true,
      tooManyTypes: true,
      unreadType: true,
      tooManyPassed: true,
      unsettledArgument: true,
    };
    for (const [reason, expected] of Object.entries(recorded)) {
      expect(worthRecording(reason as UnfollowedReason)).toBe(expected);
    }
  });

  it("writes a gap that names the callee and says why the walk stopped", () => {
    const sentences: Record<UnfollowedReason, string> = {
      noBody: "lands on a declaration without a body",
      unsettledValue: "goes through a value suss couldn't work out",
      multipleSources: "more than one possible source",
      outsideRun: "lands in a package whose source isn't in this run",
      noDeclaration: "has no declaration this run could find",
      callerSupplied: "runs the function this unit's caller passed in",
      multipleReceivers: "reads as 3 different values",
      unboundParameter:
        "the callers in this run don't pass it a function by name",
      definedAtLoadTime:
        "lands on a method the project defines with define_method",
      behindUnreadAncestor: "could land in an ancestor this run didn't read",
      selfCallInMixin: "runs whatever the class that mixes it in provides",
      unsettledJob: "couldn't work out which job",
      handedBlock: "decides whether the block runs",
      unreadHook: "may change what this route sends",
      unfollowedHook: "is a hook this route sets",
      callInHook: "is in a hook that runs for this route",
      unreadBeforeRoute: "may respond first",
      unreadAroundRoute: "change what the handler sends",
      unreadOnError: "runs when this route throws",
      unreadInsideRoute: "handler hands the request to",
      unlistedInPack: "may respond in ways its pack doesn't list",
      tooManyTypes: "any of 3 types, and suss follows up to 2",
      unreadType: "a type suss didn't read",
      tooManyPassed: "any of the 3 functions callers pass in",
      unsettledArgument: "passes on a function suss couldn't work out",
    };
    for (const [reason, fragment] of Object.entries(sentences)) {
      const gap = unfollowedCallGap({
        callee: "svc.run",
        reason: reason as UnfollowedReason,
        candidates: 3,
        limit: 2,
      });
      expect(gap).toMatchObject({
        type: "unfollowedCall",
        callee: "svc.run",
        consequence: "unknown",
      });
      expect(gap.description).toMatch(/svc\.run[ ,]/);
      expect(gap.description).toContain(fragment);
    }
  });

  it("says something may run around a route when nothing says it does", () => {
    const reasons = [
      "unreadBeforeRoute",
      "unreadAroundRoute",
      "unreadOnError",
      "unlistedInPack",
    ] as const;
    for (const reason of reasons) {
      const stop = { callee: "requireKey", reason };
      expect(unfollowedCallGap(stop).description).toContain("requireKey runs ");
      expect(
        unfollowedCallGap({ ...stop, mayNotRun: true }).description,
      ).toContain("requireKey may run ");
    }
  });

  it("says what the framework calls something it runs around a route", () => {
    const gap = unfollowedCallGap({
      callee: "RolesGuard",
      reason: "unreadBeforeRoute",
      wrapperKind: "guard",
    });
    expect(gap.description).toContain("The guard RolesGuard runs before");
  });

  it("says several receivers when nobody counted them", () => {
    const gap = unfollowedCallGap({
      callee: "router.use",
      reason: "multipleReceivers",
    });
    expect(gap.description).toContain("several different values");
  });
});

describe("StopList", () => {
  it("keeps one stop per reason and callee, used as a value only while every call is", () => {
    const list = new StopList();
    list.add({ callee: "load", reason: "noBody", usedAsValue: true });
    list.add({ callee: "load", reason: "noBody", usedAsValue: true });
    list.add({ callee: "deny", reason: "noBody", usedAsValue: true });
    list.add({ callee: "deny", reason: "noBody" });
    list.add({ callee: "deny", reason: "noBody", usedAsValue: true });

    expect(list.stops).toEqual([
      { callee: "load", reason: "noBody", usedAsValue: true },
      { callee: "deny", reason: "noBody" },
    ]);
  });
});
