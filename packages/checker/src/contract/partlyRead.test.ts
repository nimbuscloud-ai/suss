import { describe, expect, it } from "vitest";

import { withWrapperMetadata } from "@suss/behavioral-ir";

import { provider, response, transition } from "../__fixtures__/pairs.js";
import {
  reachedThroughUnreadCondition,
  unreadConditionReason,
} from "./partlyRead.js";

const HANDLER = {
  file: "app/controllers/base.rb",
  name: "refuse",
  onThrow: true,
};

describe("reachedThroughUnreadCondition", () => {
  it("counts an error handler's outcome the run could not tell it catches", () => {
    const uncertain = {
      ...transition("t-403", { output: response(403) }),
      metadata: withWrapperMetadata(undefined, {
        from: HANDLER,
        catchUncertain: true,
      }),
    };
    expect(
      reachedThroughUnreadCondition(provider("update", [uncertain]), uncertain),
    ).toBe(true);
  });

  it("counts an outcome a try around the raise may catch, and says so", () => {
    const uncertain = {
      ...transition("t-404", { output: response(404) }),
      metadata: withWrapperMetadata(undefined, { catchUncertain: true }),
    };
    const route = provider("show", [uncertain]);

    expect(reachedThroughUnreadCondition(route, uncertain)).toBe(true);
    expect(unreadConditionReason(route, uncertain)).toBe(
      "a handler written around the code that sends this outcome may catch it first, and suss could not tell whether it does",
    );
  });

  it("counts an error handler's default status sent for an error whose own status suss did not read, and gives the reason", () => {
    const reason =
      "the error handler sends 500 when the error has no status, and suss read no status on the error that reaches it";
    const defaulted = {
      ...transition("t-500", { output: response(500) }),
      metadata: withWrapperMetadata(undefined, { from: HANDLER }),
      confidence: {
        source: "inferred_static" as const,
        level: "low" as const,
        reason,
      },
    };
    const route = provider("update", [defaulted]);

    expect(reachedThroughUnreadCondition(route, defaulted)).toBe(true);
    expect(unreadConditionReason(route, defaulted)).toBe(reason);
  });

  it("leaves an error handler's outcome alone when the run knows it catches the throw", () => {
    const sure = {
      ...transition("t-403", { output: response(403) }),
      metadata: withWrapperMetadata(undefined, { from: HANDLER }),
    };
    expect(
      reachedThroughUnreadCondition(provider("update", [sure]), sure),
    ).toBe(false);
  });
});
