import { describe, expect, it } from "vitest";

import { AskedPlaces, StatementPlaces } from "./statementPlaces.js";

import type { StructuredStatement } from "./structuredStatement.js";

type Statement = StructuredStatement<string>;

const statement = (): Statement => ({ kind: "opaque", exitKind: null });

describe("StatementPlaces", () => {
  it("finds the innermost statement around a node", () => {
    const places = new StatementPlaces<string>();
    const [outer, inner] = [statement(), statement()];
    places.add({ start: 0, end: 50 }, true).statement = outer;
    places.add({ start: 10, end: 20 }, true).statement = inner;
    expect(places.homeOf({ start: 12, end: 14 })?.statement).toBe(inner);
    expect(places.homeOf({ start: 30, end: 31 })?.statement).toBe(outer);
    expect(places.homeOf({ start: 60, end: 61 })).toBeNull();
  });

  it("gets past a statement that ends before the node does", () => {
    const places = new StatementPlaces<string>();
    const [outer, inner] = [statement(), statement()];
    places.add({ start: 0, end: 50 }, true).statement = outer;
    places.add({ start: 10, end: 20 }, true).statement = inner;
    expect(places.homeOf({ start: 25, end: 40 })?.statement).toBe(outer);
  });

  it("says what part of the source the statement is for", () => {
    const places = new StatementPlaces<string>();
    places.add({ start: 5, end: 9 }, true).statement = statement();
    expect(places.homeOf({ start: 6, end: 7 })?.span).toEqual({
      start: 5,
      end: 9,
    });
  });

  it("gives a branch only its test, and the branch itself", () => {
    const places = new StatementPlaces<string>();
    const branch = statement();
    places.add({ start: 0, end: 50 }, false).statement = branch;
    places.add({ start: 4, end: 8 }, true).statement = branch;
    expect(places.homeOf({ start: 5, end: 6 })?.statement).toBe(branch);
    expect(places.homeOf({ start: 0, end: 50 })?.statement).toBe(branch);
    // Somewhere in an arm that the reader made no statement for.
    expect(places.homeOf({ start: 20, end: 22 })).toBeNull();
  });

  it("gives a node with several statements in it the first", () => {
    const places = new StatementPlaces<string>();
    const [first, second] = [statement(), statement()];
    places.add({ start: 12, end: 14 }, true).statement = first;
    places.add({ start: 15, end: 18 }, true).statement = second;
    expect(places.homeOf({ start: 10, end: 20 })?.statement).toBe(first);
  });

  it("takes the one added last of two with the same place", () => {
    const places = new StatementPlaces<string>();
    const [loop, step] = [statement(), statement()];
    places.add({ start: 1, end: 9 }, false).statement = loop;
    places.add({ start: 1, end: 9 }, true).statement = step;
    expect(places.homeOf({ start: 1, end: 9 })?.statement).toBe(step);
  });

  it("leaves out what got no statement, and what was taken back", () => {
    const places = new StatementPlaces<string>();
    const outer = statement();
    places.add({ start: 0, end: 50 }, true).statement = outer;
    places.add({ start: 10, end: 20 }, true);
    const { count } = places;
    places.add({ start: 11, end: 12 }, true).statement = statement();
    places.keepFirst(count);
    expect(places.homeOf({ start: 11, end: 12 })?.statement).toBe(outer);
  });
});

describe("AskedPlaces", () => {
  const asked = new AskedPlaces([
    { start: 40, end: 45 },
    { start: 0, end: 30 },
    { start: 5, end: 8 },
  ]);

  it("says yes for a step in or around one of them", () => {
    expect(asked.touches({ start: 6, end: 7 })).toBe(true);
    expect(asked.touches({ start: 20, end: 25 })).toBe(true);
    expect(asked.touches({ start: 38, end: 60 })).toBe(true);
  });

  it("says no for a step between two of them", () => {
    expect(asked.touches({ start: 30, end: 40 })).toBe(false);
    expect(asked.touches({ start: 45, end: 50 })).toBe(false);
  });
});
