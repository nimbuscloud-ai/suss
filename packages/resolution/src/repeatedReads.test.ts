import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import {
  type Dependencies,
  DependencyLedger,
  noDependencies,
  noteLookup,
  observeDemand,
  RepeatedReads,
} from "./index.js";

/** Two answers, `outer` worked out from `inner`, that each look something up. */
function twoAnswers(db: Database) {
  const reads = new RepeatedReads(db);
  let worked = 0;
  const lookUp = (id: string) =>
    reads.make(id, () => noteLookup(db, id, "found"));
  const inner = reads.keep(() => {
    worked += 1;
    lookUp("inner");
    return 1;
  });
  const outer = reads.keep(() => {
    worked += 1;
    lookUp("outer");
    return inner() + 1;
  });
  return { inner, outer, worked: () => worked };
}

describe("RepeatedReads", () => {
  it("charges everybody who takes an answer with what was read for it", () => {
    const db = new Database();
    const ledger = new DependencyLedger(["app"]);
    observeDemand(db, ledger);
    const readBy = (work: () => unknown): string[] => {
      const charge: Dependencies = noDependencies();
      ledger.charging(charge, work);
      return [...charge.checks.keys()].sort();
    };

    let answers: ReturnType<typeof twoAnswers> | undefined;
    expect(
      readBy(() => {
        answers = twoAnswers(db);
      }),
    ).toEqual(["inner", "outer"]);
    expect(readBy(() => answers?.outer())).toEqual(["inner", "outer"]);
    expect(readBy(() => answers?.inner())).toEqual(["inner"]);
    expect(answers?.outer()).toBe(2);
    expect(answers?.worked()).toBe(2);
  });

  it("only keeps the answer while nobody observes the database", () => {
    const { outer, worked } = twoAnswers(new Database());

    expect([outer(), outer()]).toEqual([2, 2]);
    expect(worked()).toBe(2);
  });

  it("stops noting reads for an answer that couldn't be worked out", () => {
    const db = new Database();
    observeDemand(db, new DependencyLedger(["app"]));
    const reads = new RepeatedReads(db);
    let made = 0;

    expect(() =>
      reads.keep(() => {
        throw new Error("no answer");
      }),
    ).toThrow("no answer");
    const kept = reads.keep(() =>
      reads.make("one", () => {
        made += 1;
        return made;
      }),
    );
    expect(kept()).toBe(1);
    expect(made).toBe(2);
  });
});
