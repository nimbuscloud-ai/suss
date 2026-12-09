/**
 * The parts of one kind in the note an extract wrote beside `output`,
 * for tests that check what a run recorded. Empty when there is no note.
 */

import fs from "node:fs";

import { unreadPartsOfNote } from "@suss/behavioral-ir";

import { incompletenessPathFor } from "../extract.js";

import type { UnreadKind, UnreadPartOf } from "@suss/behavioral-ir";

export function partsBeside<K extends UnreadKind>(
  output: string,
  kind: K,
): Array<UnreadPartOf<K>> {
  const note = incompletenessPathFor(output);
  if (!fs.existsSync(note)) {
    return [];
  }
  return unreadPartsOfNote(JSON.parse(fs.readFileSync(note, "utf8"))).filter(
    (part): part is UnreadPartOf<K> => part.kind === kind,
  );
}
