import { describe, expect, it } from "vitest";

import {
  allOf,
  anyOf,
  constructedFrom,
  declaredBy,
  global,
  handedBy,
  handedIn,
  imported,
  inherits,
  namesCalled,
  readOff,
  returnedBy,
  spelled,
  typed,
} from "./ops.js";

import type { ReceiverOrigin } from "./ops.js";

const DECK = constructedFrom({ from: ["tapedeck"], named: ["Deck"] });
const SIDE = returnedBy("side", DECK);

describe("the names a call may go by when it returns a value from an origin", () => {
  it.each<[string, ReceiverOrigin, readonly string[]]>([
    ["the exports a construction names", DECK, ["Deck"]],
    ["the method that returns it", SIDE, ["side"]],
    ["those of any one origin", anyOf(DECK, SIDE), ["Deck", "side"]],
    ["those of every origin", allOf(DECK, SIDE), ["Deck", "side"]],
  ])("are %s", (_what, origin, names) => {
    expect(namesCalled(origin)).toEqual(names);
  });

  it.each<[string, ReceiverOrigin]>([
    ["a construction of any export", constructedFrom("tapedeck")],
    ["a module that declares the method", declaredBy("tapedeck")],
    ["a declared type", typed({ from: ["tapedeck"], named: ["Deck"] })],
    ["a class's ancestry", inherits({ from: ["tapedeck"], named: ["Deck"] })],
    ["a callback's parameter", handedBy("record", DECK, { parameter: 0 })],
    ["an import", imported({ from: ["tapedeck"], named: ["deck"] })],
    ["an object the runtime has", global("console")],
    ["a name as it's written", spelled("deck")],
    ["an object the platform hands in", readOff(handedIn("env"))],
  ])("are unstated for %s", (_what, origin) => {
    expect(namesCalled(origin)).toEqual([]);
  });
});
