import { GapFile } from "../indirection/knownGaps.js";

import type { Gaps } from "../indirection/knownGaps.js";

export const CALLER_GAPS = new GapFile<Gaps>(
  new URL("knownGaps.json", import.meta.url),
);
