import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import { DependencyLedger, noDependencies } from "./dependencyLedger.js";
import { askResolution, observeDemand } from "./program.js";
import { closeGroup } from "./questionGroup.js";
import { sharedInRun } from "./sharedInRun.js";

const ORDERS = "/project/orders.rb";
const BILLING = "/project/billing.rb";

/** A project where `load` in the orders file is bound to a function the billing file defines. */
function boundProject(): Database {
  const db = new Database();
  db.add("func", [`${BILLING}:10-40`]);
  db.add("binds", [`${ORDERS}#load`, `${BILLING}:10-40`]);
  return db;
}

describe("sharedInRun", () => {
  it("does the work once for a key, and again for another key or another run", () => {
    const db = new Database();
    let times = 0;
    const work = () => ({ time: ++times });

    const first = sharedInRun(db, "check", work);

    expect(sharedInRun(db, "check", work)).toBe(first);
    expect(sharedInRun(db, "other", work)).toEqual({ time: 2 });
    expect(sharedInRun(new Database(), "check", work)).toEqual({ time: 3 });
  });

  it("shares a result that is undefined", () => {
    const db = new Database();
    let times = 0;
    const work = () => {
      times++;
    };

    sharedInRun(db, "check", work);
    sharedInRun(db, "check", work);

    expect(times).toBe(1);
  });

  it.each(["before", "after"])(
    "charges every caller with what the work depended on, for a caller %s the group closes",
    (when) => {
      const db = boundProject();
      const ledger = new DependencyLedger([ORDERS, BILLING]);
      observeDemand(db, ledger);
      const [first, second] = [noDependencies(), noDependencies()];
      const load = () =>
        sharedInRun(db, "load", () => askResolution(db, [`${ORDERS}#load`]));

      ledger.charging(first, load);
      if (when === "after") {
        closeGroup(db);
      }

      ledger.charging(second, load);
      closeGroup(db);

      expect(first.values).toContain(`${BILLING}:10-40`);
      expect(second.values).toEqual(first.values);
      expect(second.files).toEqual(first.files);
    },
  );

  it("charges a caller with work that was shared inside other shared work", () => {
    const db = boundProject();
    const ledger = new DependencyLedger([ORDERS, BILLING]);
    observeDemand(db, ledger);
    const inner = () =>
      sharedInRun(db, "inner", () => askResolution(db, [`${ORDERS}#load`]));
    const outer = () => sharedInRun(db, "outer", inner);
    const [first, second] = [noDependencies(), noDependencies()];

    ledger.charging(noDependencies(), inner);
    ledger.charging(first, outer);
    ledger.charging(second, outer);
    closeGroup(db);

    expect(first.values).toContain(`${BILLING}:10-40`);
    expect(second.values).toContain(`${BILLING}:10-40`);
  });
});

describe("chargeAgain", () => {
  it("adds the files, checks and thrown hooks of earlier work to the work that is running", () => {
    const ledger = new DependencyLedger([ORDERS, BILLING]);
    const earlier = noDependencies();
    earlier.files.add(BILLING);
    earlier.checks.set("exports", 42);
    earlier.hookThrew = true;
    const [running, idle] = [noDependencies(), noDependencies()];

    ledger.charging(running, () => ledger.chargeAgain(earlier));

    expect(running.files).toContain(BILLING);
    expect(running.checks.get("exports")).toBe(42);
    expect(running.hookThrew).toBe(true);
    expect(idle).toEqual(noDependencies());
  });
});
