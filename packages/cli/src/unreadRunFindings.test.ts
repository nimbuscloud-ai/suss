import { describe, expect, it } from "vitest";

import { unreadRunFindings } from "./check.js";

import type { UnreadPart } from "@suss/behavioral-ir";

const TSCONFIG_PROBLEM = {
  kind: "tsconfigPartlyRead" as const,
  sides: [],
  file: "/repo/tsconfig.base.json",
  code: 5023,
  message: "Unknown compiler option 'fancyNewOption'.",
};

describe("the run findings the record makes", () => {
  it("makes the four kinds that were run findings before the record, in their order, and nothing for the rest", () => {
    const record: UnreadPart[] = [
      { ...TSCONFIG_PROBLEM, directory: "packages/web" },
      {
        kind: "formatNotRead",
        directory: "packages/web",
        sides: [],
        format: ".vue",
        count: 3,
      },
      {
        kind: "packNeedsConfig",
        directory: "services/ledger",
        sides: [],
        pack: "ledger",
        option: "storageSystem",
        example: '{"storageSystem":"postgresql"}',
      },
      {
        kind: "readFailed",
        directory: "services/api",
        sides: [],
        command: "suss extract --lang python --dir services/api -f gadgets",
        reason: "ran out of its 4096 MB heap",
      },
    ];

    expect(unreadRunFindings(record)).toEqual([
      {
        kind: "readFailed",
        severity: "warning",
        description:
          "`suss extract --lang python --dir services/api -f gadgets` ran out of its 4096 MB heap, so the summaries it would have written are missing from this check.",
        remedy: expect.stringMatching(
          /^Run that command by itself to see the whole error, and fix what it says\. Then run the check again\.\nThis looks like a bug in suss\. Report it with the error above\. Nothing is posted until you submit the form: https:\/\/github\.com\/nimbuscloud-ai\/suss\/issues\/new\?template=crash\.yml/,
        ),
      },
      {
        kind: "packNeedsConfig",
        severity: "warning",
        description:
          'The ledger pack doesn\'t read anything until storageSystem is set, for example {"storageSystem":"postgresql"}, so its boundaries are missing from these summaries.',
        remedy:
          "Write that to a JSON file, pass it as -f ledger=<config.json> to the extract, and run the check again.",
      },
      expect.objectContaining({
        kind: "tsconfigPartlyRead",
        severity: "warning",
      }),
    ]);
  });

  it("reports a tsconfig problem two reads both met once", () => {
    const record: UnreadPart[] = [
      { ...TSCONFIG_PROBLEM, directory: "packages/web" },
      { ...TSCONFIG_PROBLEM, directory: "packages/admin" },
    ];

    expect(unreadRunFindings(record)).toHaveLength(1);
  });
});
