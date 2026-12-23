import { describe, expect, it } from "vitest";

import { Database } from "@suss/datalog";

import { answerRows, answersIn, answersUnderSite } from "./answerRows.js";

const ROWS = [
  ["key", "b.py:5-9", "mount"],
  ["key", "a.py:120-130", "use"],
  ["key", "a.py:120-130", "get"],
  ["key", "a.py:40-60", "use"],
  ["other", "a.py:1-2", "use"],
];

const IN_ORDER = [
  ["key", "a.py:40-60", "use"],
  ["key", "a.py:120-130", "get"],
  ["key", "a.py:120-130", "use"],
  ["key", "b.py:5-9", "mount"],
];

function databaseOf(rows: readonly string[][]): Database {
  const db = new Database();
  for (const row of rows) {
    db.add("answer", row);
  }
  return db;
}

describe("the rows of an answer", () => {
  it.each([
    ["as they were derived", ROWS],
    ["the other way round", [...ROWS].reverse()],
  ])("come by file and place, then by the next column: %s", (_name, rows) => {
    const db = databaseOf(rows);
    expect(answerRows(db, "answer", "key")).toEqual(IN_ORDER);
    expect(answersIn(db, "answer", "key")).toEqual(
      IN_ORDER.map(([, place]) => place),
    );
  });

  it.each([
    ["as they were derived", ROWS],
    ["the other way round", [...ROWS].reverse()],
  ])("come in that order under one site too: %s", (_name, rows) => {
    const under = rows.map(([key = "", place = "", site = ""]) => [
      key,
      site,
      place,
    ]);
    expect(answersUnderSite(databaseOf(under), "answer", "key", "use")).toEqual(
      ["a.py:40-60", "a.py:120-130"],
    );
  });

  it("stay as they are in the database, which the engine still reads", () => {
    const db = databaseOf(ROWS);
    answerRows(db, "answer", "key");
    expect(db.facts("answer")).toEqual(ROWS);
  });
});
