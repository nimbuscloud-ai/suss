import { describe, expect, it } from "vitest";

import { classMemberName, classMemberOf, memberNameFacts } from "./index.js";

describe("the name a class records a member under", () => {
  it("gives the plain name back for a class's own member, and nothing for a plain one", () => {
    expect(classMemberOf(classMemberName("create"))).toBe("create");
    expect(classMemberOf("create")).toBeNull();
  });

  it("states the plain name of a class's own member too", () => {
    const own = classMemberName("create");

    expect(memberNameFacts(own, { overridable: true })).toEqual([
      ["dispatchedName", own],
      ["classSpelling", own, "create"],
    ]);
    expect(memberNameFacts(own, { overridable: false })).toEqual([
      ["classSpelling", own, "create"],
    ]);
  });

  it("states a plain name only when a subclass can write the member again", () => {
    expect(memberNameFacts("save", { overridable: true })).toEqual([
      ["dispatchedName", "save"],
    ]);
    expect(memberNameFacts("save", { overridable: false })).toEqual([]);
  });
});
