import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import { loopedReadOf } from "./loopedRead.js";

function dbOf(rows: [string, ...string[]][]): Database {
  const db = new Database();
  for (const [relation, ...values] of rows) {
    db.add(relation, values);
  }
  return db;
}

describe("the element a value inside a loop reads", () => {
  it("is the element itself for the loop's own name", () => {
    const db = dbOf([
      ["binds", "use", "r"],
      ["elementOf", "r", "routes"],
    ]);
    expect(loopedReadOf(db, "use")).toEqual({ over: "routes", path: [] });
  });

  it("is a key of the element for a property read off it", () => {
    const db = dbOf([
      ["readsProperty", "r.route.api", "r.route", "api"],
      ["readsProperty", "r.route", "use", "route"],
      ["binds", "use", "r"],
      ["elementOf", "r", "routes"],
    ]);
    expect(loopedReadOf(db, "r.route.api")).toEqual({
      over: "routes",
      path: ["route", "api"],
    });
  });

  it("is a part of the element when the loop takes it apart", () => {
    const db = dbOf([
      ["readsProperty", "config.router", "use", "router"],
      ["binds", "use", "config"],
      ["elementPartOf", "config", "pairs", "1"],
    ]);
    expect(loopedReadOf(db, "config.router")).toEqual({
      over: "pairs",
      path: ["1", "router"],
    });
  });

  it("is nothing for a value no loop gives, or one bound to itself", () => {
    const db = dbOf([
      ["binds", "a", "b"],
      ["binds", "b", "a"],
    ]);
    expect(loopedReadOf(db, "a")).toBeNull();
    expect(loopedReadOf(db, "elsewhere")).toBeNull();
  });
});
