import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import {
  DependencyLedger,
  hashString,
  noDependencies,
} from "./dependencyLedger.js";
import { hasMemberNamed, memberNamedAgain } from "./members.js";
import { observeDemand } from "./program.js";

describe("hasMemberNamed", () => {
  it("notes what it found, so that a later run can look it up again", () => {
    const db = new Database();
    const ledger = new DependencyLedger([]);
    observeDemand(db, ledger);
    const charge = noDependencies();

    expect(
      ledger.charging(charge, () => hasMemberNamed(db, "__getitem__")),
    ).toBe(false);

    const [[id, found] = ["", 0]] = charge.checks;
    expect(hashString(memberNamedAgain(db, id) ?? "")).toBe(found);
    db.add("holdsProperty", ["Settings", "__getitem__", "readFn"]);
    expect(hashString(memberNamedAgain(db, id) ?? "")).not.toBe(found);
    expect(hasMemberNamed(db, "__getitem__")).toBe(true);
  });

  it("leaves a note of another kind to whoever made it", () => {
    expect(memberNamedAgain(new Database(), "topLevel load")).toBeNull();
  });
});
