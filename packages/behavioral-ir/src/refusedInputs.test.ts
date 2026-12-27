import { describe, expect, it } from "vitest";

import {
  eitherInputs,
  readRefusedInputs,
  refusedFor,
} from "./refusedInputs.js";

import type { Transition } from "./index.js";

const SENT: Transition = {
  id: "t",
  conditions: [],
  output: { type: "return", value: null },
  effects: [],
  location: { start: 1, end: 1 },
  isDefault: false,
};

describe("the parts of a request a refusal is for", () => {
  it("are read back as they were written, beside what else the transition says", () => {
    const refused = refusedFor({ ...SENT, metadata: { wrappers: {} } }, [
      "pathParams",
      "unread",
    ]);
    expect(refused.metadata).toEqual({
      wrappers: {},
      refusedInputs: ["pathParams", "unread"],
    });
    expect(readRefusedInputs(refused)).toEqual(["pathParams", "unread"]);
  });

  it("are undefined for a transition that says nothing about them", () => {
    expect(refusedFor(SENT, undefined)).toBe(SENT);
    expect(readRefusedInputs(SENT)).toBeUndefined();
    expect(
      readRefusedInputs({ ...SENT, metadata: { refusedInputs: "pathParams" } }),
    ).toBeUndefined();
  });

  it("are those of both refusals, each once, and unknown when one doesn't say", () => {
    expect(eitherInputs(["pathParams"], ["queryParams", "pathParams"])).toEqual(
      ["pathParams", "queryParams"],
    );
    expect(eitherInputs(["pathParams"], undefined)).toBeUndefined();
    expect(eitherInputs(undefined, ["pathParams"])).toBeUndefined();
  });
});
