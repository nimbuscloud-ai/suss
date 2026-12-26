import { afterAll, describe, expect, it, vi } from "vitest";

import { reachedUnits } from "@suss/extractor";
import { stateImplementations } from "@suss/resolution";

import {
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";
import { goReachedCode } from "./goReachedCode.js";
import { startingBodies } from "./startingBodies.js";

import type { ReachedUnit } from "@suss/extractor";

afterAll(removePackProjects);

const PROGRAM = `package main

import "errors"

type Store struct{ items map[string]int }

func (s *Store) find(key string) (int, error) {
	found, ok := s.items[key]
	if !ok {
		return 0, errors.New("missing")
	}
	return found, nil
}

func open() *Store { return &Store{items: map[string]int{}} }

func main() {
	store := open()
	count, err := store.find("a")
	if err != nil {
		report(err)
		return
	}
	each(func() { print(count) })
}

func report(err error)  {}
func each(run func())   { run() }
`;

/** The units of the program, and which values were asked about while they were built. */
async function build(
  asksAhead: boolean,
): Promise<{ units: ReachedUnit[]; askedLater: string[] }> {
  const project = await packProject({ "main.go": PROGRAM });
  const { db, facts, read } = project;
  stateImplementations(db);
  const code = goReachedCode({ db, facts, read }, project.files(), {
    packs: [],
  });
  const added = vi.spyOn(db, "add");
  const askAhead = (bodies: readonly string[]) => {
    if (asksAhead) {
      code.askAhead?.(bodies);
    }
    added.mockClear();
  };
  const roots = startingBodies(read.files, db).map((body) => ({
    body,
    units: [],
  }));
  const units = reachedUnits({ ...code, askAhead }, roots);
  const askedLater = added.mock.calls
    .filter(([relation]) => ["wanted", "wantedWritten"].includes(relation))
    .map(([, row]) => String(row[0]));
  return { units, askedLater };
}

describe("asking about the reached functions before they are read", () => {
  it("leaves nothing to ask one at a time, and gives the same units", async () => {
    const ahead = await build(true);
    const alone = await build(false);
    expect(ahead.askedLater).toEqual([]);
    expect(alone.askedLater).not.toEqual([]);
    expect(ahead.units.map(withoutKey)).toEqual(alone.units.map(withoutKey));
    expect(ahead.units.length).toBe(5);
  });
});

/** A unit without the key of its body, which has the project's folder in it. */
function withoutKey({ structure, stops }: ReachedUnit) {
  return { structure, stops };
}
