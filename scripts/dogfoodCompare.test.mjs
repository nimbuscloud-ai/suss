import assert from "node:assert/strict";
import { test } from "node:test";

import { assembleBaseline } from "./dogfoodBaseline.mjs";
import {
  compareCounts,
  mergeDeclarations,
  parseDeclarations,
  parsePullRequestDeclarations,
} from "./dogfoodCompare.mjs";

const ALPHA = {
  name: "@suss/alpha",
  exports: 10,
  internal: 100,
  consumers: 20,
  unfollowedCalls: 5,
};

const BETA = {
  name: "@suss/beta",
  exports: 4,
  internal: 30,
  consumers: 2,
  unfollowedCalls: 1,
};

const SHARED = { pairs: 50, findingErrors: 0 };

/** The two packages' counts assembled; a `beta` of null leaves it out. */
function counts(alpha, beta = BETA, shared = SHARED) {
  const packages = { "packages/alpha": alpha };
  if (beta !== null) {
    packages["packages/beta"] = beta;
  }
  return assembleBaseline({ packages, shared });
}

function compare(head, messages = []) {
  return compareCounts({
    base: counts(ALPHA),
    head,
    declared: parseDeclarations(messages),
  });
}

const declarationsOf = (result) => result.regressions.map((r) => r.declare);

test("a declaration is a Dogfood line anywhere in a message, and lines for one count add up", () => {
  const declared = parseDeclarations([
    "refactor: inline a helper\n\nDogfood: @suss/alpha internal -3\n",
    "chore: declare the rest\n\nDogfood: @suss/alpha internal -2\nDogfood: unfollowedCalls +1",
    "docs: the word Dogfood: in prose is not a declaration",
    "fix: drop a field\n\nDogfood: @suss/alpha exports gone",
  ]);
  assert.deepEqual(Object.fromEntries(declared), {
    "@suss/alpha internal": { change: -5, gone: false },
    unfollowedCalls: { change: 1, gone: false },
    "@suss/alpha exports": { change: 0, gone: true },
  });
});

test("identical counts pass", () => {
  const result = compare(counts(ALPHA));
  assert.deepEqual(result.regressions, []);
});

test("a floor that rises needs no declaration", () => {
  const result = compare(counts({ ...ALPHA, internal: 140, exports: 12 }));
  assert.deepEqual(result.regressions, []);
});

test("a floor that falls fails once, at the package, with the line that declares it", () => {
  const result = compare(counts({ ...ALPHA, internal: 88 }));
  assert.deepEqual(declarationsOf(result), [
    "Dogfood: @suss/alpha internal -12",
  ]);
  assert.equal(result.regressions[0].detail, "100 → 88");
});

test("a declared drop passes, and a drop past the declaration fails on the rest", () => {
  const head = counts({ ...ALPHA, internal: 88 });
  assert.deepEqual(
    compare(head, ["Dogfood: @suss/alpha internal -12"]).regressions,
    [],
  );
  assert.deepEqual(
    declarationsOf(compare(head, ["Dogfood: @suss/alpha internal -5"])),
    ["Dogfood: @suss/alpha internal -7"],
  );
});

test("a declared rise does not excuse a drop", () => {
  const result = compare(counts({ ...ALPHA, internal: 88 }), [
    "Dogfood: @suss/alpha internal +12",
  ]);
  assert.deepEqual(declarationsOf(result), [
    "Dogfood: @suss/alpha internal -12",
  ]);
});

test("a ceiling fails on a rise, and a declared rise passes", () => {
  const head = counts({ ...ALPHA, unfollowedCalls: 8 }, BETA, {
    ...SHARED,
    findingErrors: 1,
  });
  assert.deepEqual(declarationsOf(compare(head)), [
    "Dogfood: findingErrors +1",
    "Dogfood: @suss/alpha unfollowedCalls +3",
  ]);
  assert.deepEqual(
    compare(head, [
      "Dogfood: findingErrors +1\nDogfood: @suss/alpha unfollowedCalls +3",
    ]).regressions,
    [],
  );
});

test("a ceiling that falls needs no declaration", () => {
  const result = compare(counts({ ...ALPHA, unfollowedCalls: 0 }));
  assert.deepEqual(result.regressions, []);
});

test("internal units that became consumers are not a drop, and the rest of the drop is", () => {
  const moved = compare(counts({ ...ALPHA, internal: 97, consumers: 23 }));
  assert.deepEqual(moved.regressions, []);

  const partly = compare(counts({ ...ALPHA, internal: 95, consumers: 22 }));
  assert.deepEqual(declarationsOf(partly), [
    "Dogfood: @suss/alpha internal -3",
  ]);
});

test("a package that left the workspace fails at the totals", () => {
  const result = compare(counts(ALPHA, null));
  assert.deepEqual(declarationsOf(result), [
    "Dogfood: packages -1",
    "Dogfood: packagesWithExports -1",
    "Dogfood: exports -4",
    "Dogfood: internal -30",
    "Dogfood: consumers -2",
  ]);
});

test("a count the run stopped producing fails unless declared gone", () => {
  const { exports: _dropped, ...withoutExports } = ALPHA;
  const head = counts(withoutExports);
  assert.ok(
    declarationsOf(compare(head)).includes("Dogfood: @suss/alpha exports gone"),
  );
  assert.ok(
    !declarationsOf(
      compare(head, ["Dogfood: @suss/alpha exports gone"]),
    ).includes("Dogfood: @suss/alpha exports gone"),
  );
});

test("a count new since the base is printed and not judged", () => {
  const result = compare(counts({ ...ALPHA, fixtures: 3 }));
  assert.deepEqual(result.regressions, []);
  assert.ok(
    result.packageLines.includes(
      "  @suss/alpha fixtures: 3, new since the base",
    ),
  );
});

/** What a run that was asked for some packages counted. */
function partialCounts(packages, requested = Object.keys(packages)) {
  return assembleBaseline({ packages, shared: {}, requested });
}

test("a package a partial run was asked for and didn't count is lost, unless the base had none", () => {
  const head = partialCounts({ "packages/alpha": ALPHA }, [
    "packages/alpha",
    "packages/beta",
    "packages/gamma",
  ]);
  assert.deepEqual(compare(head).lost, ["packages/beta"]);
  assert.deepEqual(
    compare(partialCounts({ "packages/alpha": ALPHA })).lost,
    [],
  );
});

test("a partial run is compared on the packages it read, without totals", () => {
  const result = compare(partialCounts({ "packages/alpha": ALPHA }));
  assert.deepEqual(result.regressions, []);
  assert.deepEqual(result.totalLines, []);
  assert.ok(result.packageLines.length > 0);
  assert.ok(result.packageLines.every((line) => line.includes("@suss/alpha")));
});

test("a partial run fails on a drop in a package it read", () => {
  const head = partialCounts({
    "packages/alpha": { ...ALPHA, internal: 88, unfollowedCalls: 6 },
  });
  assert.deepEqual(declarationsOf(compare(head)), [
    "Dogfood: @suss/alpha internal -12",
    "Dogfood: @suss/alpha unfollowedCalls +1",
  ]);
  assert.deepEqual(
    compare(head, [
      "Dogfood: @suss/alpha internal -12\nDogfood: @suss/alpha unfollowedCalls +1",
    ]).regressions,
    [],
  );
});

test("a package new since the base is reported in a partial run too", () => {
  const result = compare(
    partialCounts({ "packages/gamma": { ...BETA, name: "@suss/gamma" } }),
  );
  assert.deepEqual(result.packageLines, [
    "  packages/gamma: new since the base, nothing to compare",
  ]);
});

test("a declaration a partial run didn't measure is set apart from a misspelled one", () => {
  const messages = [
    "Dogfood: @suss/alpha internal -3\nDogfood: @suss/beta internal -3\nDogfood: pairs -2\nDogfood: @suss/betta internal -3",
  ];
  const partly = compare(
    partialCounts({ "packages/alpha": { ...ALPHA, internal: 97 } }),
    messages,
  );
  assert.deepEqual(partly.notCompared, ["@suss/beta internal", "pairs"]);
  assert.deepEqual(partly.unmatched, ["@suss/betta internal"]);

  const complete = compare(counts(ALPHA), messages);
  assert.deepEqual(complete.notCompared, []);
  assert.deepEqual(complete.unmatched, ["@suss/betta internal"]);
});

test("a declaration that names no count at the base is reported", () => {
  const result = compare(counts(ALPHA), [
    "Dogfood: @suss/alpah internal -3\nDogfood: @suss/alpha internal -3",
  ]);
  assert.deepEqual(result.unmatched, ["@suss/alpah internal"]);
});

test("declarations from pull request text and commit messages merge by larger allowance without adding up", () => {
  const head = counts({ ...ALPHA, internal: 88, unfollowedCalls: 9 });

  const onlyInText = mergeDeclarations(
    parseDeclarations([]),
    parsePullRequestDeclarations(
      "Summary of changes.\n\nDogfood: @suss/alpha internal -12\nDogfood: @suss/alpha unfollowedCalls +4\n",
    ),
  );
  assert.deepEqual(
    compareCounts({ base: counts(ALPHA), head, declared: onlyInText })
      .regressions,
    [],
  );

  const onlyInCommit = mergeDeclarations(
    parseDeclarations([
      "fix: trim helper\n\nDogfood: @suss/alpha internal -12\nDogfood: @suss/alpha unfollowedCalls +4",
    ]),
    parsePullRequestDeclarations(""),
  );
  assert.deepEqual(
    compareCounts({ base: counts(ALPHA), head, declared: onlyInCommit })
      .regressions,
    [],
  );

  // Same line in both places must not double the allowance (two -6 lines stay -6, not -12).
  const sameInBoth = mergeDeclarations(
    parseDeclarations([
      "Dogfood: @suss/alpha internal -6\nDogfood: @suss/alpha unfollowedCalls +2",
    ]),
    parsePullRequestDeclarations(
      "Dogfood: @suss/alpha internal -6\nDogfood: @suss/alpha unfollowedCalls +2",
    ),
  );
  assert.deepEqual(Object.fromEntries(sameInBoth), {
    "@suss/alpha internal": { change: -6, gone: false },
    "@suss/alpha unfollowedCalls": { change: 2, gone: false },
  });
  assert.deepEqual(
    declarationsOf(
      compareCounts({ base: counts(ALPHA), head, declared: sameInBoth }),
    ),
    [
      "Dogfood: @suss/alpha internal -6",
      "Dogfood: @suss/alpha unfollowedCalls +2",
    ],
  );

  // Different numbers in commit messages and pull request text: larger allowance wins,
  // while multiple commits still add up before comparing against the pull request text.
  const textLarger = mergeDeclarations(
    parseDeclarations([
      "Dogfood: @suss/alpha internal -3",
      "Dogfood: @suss/alpha internal -2\nDogfood: @suss/alpha unfollowedCalls +1",
    ]),
    parsePullRequestDeclarations(
      "Dogfood: @suss/alpha internal -12\nDogfood: @suss/alpha unfollowedCalls +4",
    ),
  );
  assert.deepEqual(Object.fromEntries(textLarger), {
    "@suss/alpha internal": { change: -12, gone: false },
    "@suss/alpha unfollowedCalls": { change: 4, gone: false },
  });

  const commitsLarger = mergeDeclarations(
    parseDeclarations([
      "Dogfood: @suss/alpha internal -7",
      "Dogfood: @suss/alpha internal -5\nDogfood: @suss/alpha unfollowedCalls +4",
    ]),
    parsePullRequestDeclarations(
      "Dogfood: @suss/alpha internal -4\nDogfood: @suss/alpha unfollowedCalls +2",
    ),
  );
  assert.deepEqual(Object.fromEntries(commitsLarger), {
    "@suss/alpha internal": { change: -12, gone: false },
    "@suss/alpha unfollowedCalls": { change: 4, gone: false },
  });
  assert.deepEqual(
    compareCounts({ base: counts(ALPHA), head, declared: commitsLarger })
      .regressions,
    [],
  );
});

test("a commit with +169 and a text with +172", () => {
  const base = counts(ALPHA);
  const head = counts({
    ...ALPHA,
    unfollowedCalls: ALPHA.unfollowedCalls + 172,
  });
  const fromCommits = parseDeclarations([
    "feat: wire package\n\nDogfood: @suss/alpha unfollowedCalls +169",
  ]);

  // With only the commit's +169, the commit hint asks for +3 while the pull request text hint asks for the whole +172.
  const beforeText = compareCounts({
    base,
    head,
    declared: mergeDeclarations(fromCommits, parsePullRequestDeclarations("")),
    fromCommits,
  });
  assert.equal(beforeText.regressions.length, 1);
  assert.equal(
    beforeText.regressions[0].declare,
    "Dogfood: @suss/alpha unfollowedCalls +3",
  );
  assert.equal(
    beforeText.regressions[0].declareTotal,
    "Dogfood: @suss/alpha unfollowedCalls +172",
  );

  // Pasting only +3 into the pull request text keeps the larger allowance (169) and still fails.
  const withSmallText = compareCounts({
    base,
    head,
    declared: mergeDeclarations(
      fromCommits,
      parsePullRequestDeclarations("Dogfood: @suss/alpha unfollowedCalls +3"),
    ),
    fromCommits,
  });
  assert.equal(withSmallText.regressions.length, 1);

  // Putting the whole +172 in the pull request text passes.
  const withFullText = compareCounts({
    base,
    head,
    declared: mergeDeclarations(
      fromCommits,
      parsePullRequestDeclarations("Dogfood: @suss/alpha unfollowedCalls +172"),
    ),
    fromCommits,
  });
  assert.deepEqual(withFullText.regressions, []);

  // When nothing is declared yet, both commit and pull request lines are identical.
  const fresh = compareCounts({
    base,
    head,
    declared: new Map(),
    fromCommits: new Map(),
  });
  assert.equal(fresh.regressions[0].declare, fresh.regressions[0].declareTotal);
  assert.equal(
    fresh.regressions[0].declare,
    "Dogfood: @suss/alpha unfollowedCalls +172",
  );
});

test("a text with the same line twice", () => {
  const text = [
    "Quoted in notes:",
    "```",
    "Dogfood: @suss/alpha unfollowedCalls +169",
    "```",
    "Repeated at the end:",
    "Dogfood: @suss/alpha unfollowedCalls +169",
  ].join("\n");
  const parsed = parsePullRequestDeclarations(text);
  assert.deepEqual(Object.fromEntries(parsed), {
    "@suss/alpha unfollowedCalls": { change: 169, gone: false },
  });

  // Two different lines in the same text also take the larger allowance rather than adding up.
  const mixed = parsePullRequestDeclarations(
    "Dogfood: @suss/alpha unfollowedCalls +169\nDogfood: @suss/alpha unfollowedCalls +172",
  );
  assert.deepEqual(Object.fromEntries(mixed), {
    "@suss/alpha unfollowedCalls": { change: 172, gone: false },
  });

  const head = counts({
    ...ALPHA,
    unfollowedCalls: ALPHA.unfollowedCalls + 172,
  });
  assert.equal(
    compareCounts({ base: counts(ALPHA), head, declared: parsed }).regressions
      .length,
    1,
  );
  assert.deepEqual(
    compareCounts({ base: counts(ALPHA), head, declared: mixed }).regressions,
    [],
  );
});
