import { describe, expect, it } from "vitest";

import { hasMixedCall } from "./calls.js";

const send = (callee: string, channel: string | null) => ({
  callee,
  binding: { channel },
});

describe("hasMixedCall", () => {
  it("finds none when each of two calls goes to a place of its own", () => {
    const calls = [
      send("first.job.delay(id)", "welcome"),
      send("last.job.delay(id)", "receipt"),
    ];
    expect(hasMixedCall(calls)).toBe(false);
  });

  it("finds one when a call goes to its own place and to the other caller's", () => {
    const calls = [
      send("first.job.delay(id)", "welcome"),
      send("first.job.delay(id)", "receipt"),
      send("last.job.delay(id)", "welcome"),
      send("last.job.delay(id)", "receipt"),
    ];
    expect(hasMixedCall(calls)).toBe(true);
  });

  it("finds none when a second entry for a call doesn't say where it goes", () => {
    const calls = [
      send("first.job.delay(id)", "welcome"),
      send("first.job.delay(id)", null),
    ];
    expect(hasMixedCall(calls)).toBe(false);
  });
});
