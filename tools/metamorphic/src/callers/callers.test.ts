import { describe, expect, it } from "vitest";

import { countsOf, GAPS, gapsAmong } from "../indirection/knownGaps.js";
import { CALLER_GAPS } from "./knownGaps.js";
import { CALLER_LANGUAGES } from "./languages.js";
import { storedCellsOf } from "./storedVerdicts.js";
import { STORED_LANGUAGES, storedColumnName } from "./storedWays.js";
import { cellsOf } from "./verdicts.js";

import type { Gaps } from "../indirection/knownGaps.js";

/**
 * How many gaps `knownGaps.json` has. A fix takes some out of the file,
 * and lowers these with it. They only go up in a change that adds a
 * column or a row.
 */
const COUNTS = { wrong: 57, missing: 73, noted: 189 };

function knownFor(predicate: (column: string) => boolean): Gaps {
  const known = CALLER_GAPS.read();
  const gaps: Gaps = { wrong: {}, missing: {}, noted: {} };
  for (const gap of GAPS) {
    gaps[gap] = Object.fromEntries(
      Object.entries(known[gap]).filter(([column]) => predicate(column)),
    );
  }
  return gaps;
}

describe("two callers of one helper", () => {
  for (const language of CALLER_LANGUAGES) {
    it(`each get their own value in ${language.name}`, async () => {
      const storedCol = `${language.name}, stored callers`;
      expect(
        gapsAmong(await cellsOf(language)),
        "Compared with knownGaps.json. If a gap is gone, take it out of the file.",
      ).toEqual(
        knownFor(
          (column) =>
            column.startsWith(`${language.name}, `) && column !== storedCol,
        ),
      );
    });
  }
});

describe("callers through stored functions", () => {
  for (const language of STORED_LANGUAGES) {
    it(`matches the runtime callers in ${language}`, async () => {
      const column = storedColumnName(language);
      expect(
        gapsAmong(await storedCellsOf(language)),
        "Compared with knownGaps.json. If a gap is gone, take it out of the file.",
      ).toEqual(knownFor((col) => col === column));
    });
  }
});

describe("knownGaps.json", () => {
  it("only gets shorter", () => {
    expect(countsOf(CALLER_GAPS.read())).toEqual(COUNTS);
  });
});
