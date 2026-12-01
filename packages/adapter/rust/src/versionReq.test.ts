/**
 * Each row's versions are the ones `cargo metadata` accepted for a path
 * dependency with that requirement (cargo 1.97), tried one at a time.
 */

import { describe, expect, it } from "vitest";

import { requirementAdmits } from "./versionReq.js";

const RELEASES =
  "0.0.0 0.0.3 0.0.4 0.1.0 0.2.0 0.2.3 0.2.9 0.3.0 1.0.0 1.2.0 1.2.3 1.2.9 1.3.0 1.5.0 2.0.0 2.1.0";
const BELOW_1 = "0.0.0 0.0.3 0.0.4 0.1.0 0.2.0 0.2.3 0.2.9 0.3.0";

const RELEASES_ADMITTED: [string, string][] = [
  ["0", BELOW_1],
  ["1", "1.0.0 1.2.0 1.2.3 1.2.9 1.3.0 1.5.0"],
  ["1.2", "1.2.0 1.2.3 1.2.9 1.3.0 1.5.0"],
  ["1.2.3", "1.2.3 1.2.9 1.3.0 1.5.0"],
  ["0.0", "0.0.0 0.0.3 0.0.4"],
  ["0.0.3", "0.0.3"],
  ["0.2", "0.2.0 0.2.3 0.2.9"],
  ["0.2.3", "0.2.3 0.2.9"],
  ["^1.2", "1.2.0 1.2.3 1.2.9 1.3.0 1.5.0"],
  ["^0.2.3", "0.2.3 0.2.9"],
  ["^0", BELOW_1],
  ["^0.0", "0.0.0 0.0.3 0.0.4"],
  ["^ 1.2.3", "1.2.3 1.2.9 1.3.0 1.5.0"],
  ["~1", "1.0.0 1.2.0 1.2.3 1.2.9 1.3.0 1.5.0"],
  ["~1.2", "1.2.0 1.2.3 1.2.9"],
  ["~1.2.3", "1.2.3 1.2.9"],
  ["~0", BELOW_1],
  ["*", RELEASES],
  ["x", RELEASES],
  ["1.*", "1.0.0 1.2.0 1.2.3 1.2.9 1.3.0 1.5.0"],
  ["1.*.*", "1.0.0 1.2.0 1.2.3 1.2.9 1.3.0 1.5.0"],
  ["1.2.X", "1.2.0 1.2.3 1.2.9"],
  ["0.*", BELOW_1],
  [">=1.*", "1.0.0 1.2.0 1.2.3 1.2.9 1.3.0 1.5.0 2.0.0 2.1.0"],
  ["=1.2.3", "1.2.3"],
  ["= 1.2", "1.2.0 1.2.3 1.2.9"],
  ["=1", "1.0.0 1.2.0 1.2.3 1.2.9 1.3.0 1.5.0"],
  ["=1.2.3+build.9", "1.2.3"],
  [">1", "2.0.0 2.1.0"],
  [">1.2", "1.3.0 1.5.0 2.0.0 2.1.0"],
  [">1.2.3", "1.2.9 1.3.0 1.5.0 2.0.0 2.1.0"],
  [">= 1.2", "1.2.0 1.2.3 1.2.9 1.3.0 1.5.0 2.0.0 2.1.0"],
  ["<1", BELOW_1],
  ["<1.2", `${BELOW_1} 1.0.0`],
  ["<=1", `${BELOW_1} 1.0.0 1.2.0 1.2.3 1.2.9 1.3.0 1.5.0`],
  ["<=1.2", `${BELOW_1} 1.0.0 1.2.0 1.2.3 1.2.9`],
  ["<=1.2.3", `${BELOW_1} 1.0.0 1.2.0 1.2.3`],
  [">=1.2, <1.5", "1.2.0 1.2.3 1.2.9 1.3.0"],
  [" >= 1.2 , < 1.5 ", "1.2.0 1.2.3 1.2.9 1.3.0"],
  ["<1.2, ^1.2.2", ""],
  ["^1, ~1.2", "1.2.0 1.2.3 1.2.9"],
];

const PRE_RELEASES =
  "1.2.3-0 1.2.3-2 1.2.3-10 1.2.3-alpha 1.2.3-alpha.1 1.2.3-alpha.2 1.2.3-alpha.10 1.2.3-beta 1.2.3 1.2.4-alpha 2.0.0-alpha 1.2.3+build.5";

const PRE_RELEASES_ADMITTED: [string, string][] = [
  ["*", "1.2.3 1.2.3+build.5"],
  ["1.2.3", "1.2.3 1.2.3+build.5"],
  ["=1.2.3", "1.2.3 1.2.3+build.5"],
  ["=1.2.3-alpha", "1.2.3-alpha"],
  [
    "1.2.3-alpha",
    "1.2.3-alpha 1.2.3-alpha.1 1.2.3-alpha.2 1.2.3-alpha.10 1.2.3-beta 1.2.3 1.2.3+build.5",
  ],
  [
    "1.2.3-alpha.2",
    "1.2.3-alpha.2 1.2.3-alpha.10 1.2.3-beta 1.2.3 1.2.3+build.5",
  ],
  [
    "1.2.3-10",
    "1.2.3-10 1.2.3-alpha 1.2.3-alpha.1 1.2.3-alpha.2 1.2.3-alpha.10 1.2.3-beta 1.2.3 1.2.3+build.5",
  ],
  [
    ">1.2.3-alpha",
    "1.2.3-alpha.1 1.2.3-alpha.2 1.2.3-alpha.10 1.2.3-beta 1.2.3 1.2.3+build.5",
  ],
  [
    "~1.2.3-alpha",
    "1.2.3-alpha 1.2.3-alpha.1 1.2.3-alpha.2 1.2.3-alpha.10 1.2.3-beta 1.2.3 1.2.3+build.5",
  ],
  ["<2.0.0-alpha", "1.2.3 1.2.3+build.5"],
];

const REJECTED = [
  "",
  "latest",
  "v1.2",
  "01.2",
  "1.02",
  "1.",
  ".1",
  "1..2",
  "1.2.3.4",
  "1.*.3",
  "1.2-alpha",
  "*, >=1",
  ">=1.2 <1.5",
  ">=1.2,",
  ",>=1.2",
  "==1.2.3",
  "1 || 2",
];

function admitted(requirement: string, versions: string): string {
  return versions
    .split(" ")
    .filter((version) => requirementAdmits(requirement, version))
    .join(" ");
}

describe("requirementAdmits", () => {
  it.each(RELEASES_ADMITTED)(
    "reads %j as Cargo does",
    (requirement, versions) => {
      expect(admitted(requirement, RELEASES)).toBe(versions);
    },
  );

  it.each(PRE_RELEASES_ADMITTED)(
    "admits the pre-releases Cargo does for %j",
    (requirement, versions) => {
      expect(admitted(requirement, PRE_RELEASES)).toBe(versions);
    },
  );

  it.each(REJECTED)(
    "admits nothing for %j, which Cargo rejects",
    (requirement) => {
      expect(admitted(requirement, RELEASES)).toBe("");
    },
  );

  it("admits nothing that is not a full version", () => {
    expect(admitted("*", "1 1.2 latest 1.2.3.4")).toBe("");
  });
});
