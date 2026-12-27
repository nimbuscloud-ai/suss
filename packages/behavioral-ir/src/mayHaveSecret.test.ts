/**
 * A quick check may only rule out a text in which the rules would find
 * nothing. So the rules read the same texts twice, with the checks and with
 * all of them switched off, and have to say the same both times.
 */

import { describe, expect, it, vi } from "vitest";

import { makeRng, pick } from "./__fixtures__/seeded.js";
import {
  COMPOUND_SUFFIX_ROOTS,
  mayHaveSecret,
  TWO_WORD_ROOT_PREFIXES,
  WHOLE_WORD_ROOTS,
} from "./mayHaveSecret.js";

const MADE_UP = "Example-Value-1";

/** Each known start of a key, apart from the rest so that no scanner takes this file for one with keys in it. */
const KEYS = [
  ["sk_live_", "EXAMPLE_VALUE_1"],
  ["rk_test_", "EXAMPLE_VALUE_1"],
  ["sk-", "EXAMPLE-EXAMPLE-EXAMPLE"],
  ["ghp_", "EXAMPLEVALUE1"],
  ["github_pat_", "EXAMPLEVALUE1"],
  ["glpat-", "EXAMPLE-EXAMPLE-1"],
  ["npm_", "EXAMPLEEXAMPLEEXAMPLE1"],
  ["AKIA", "EXAMPLEEXAMPLE00"],
  ["ASIA", "EXAMPLEEXAMPLE00"],
  ["AIza", "EXAMPLE-EXAMPLE-EXAMPLE-EXAMPLE"],
  ["SG.", "EXAMPLE-EXAMPLE-1.EXAMPLE-EXAMPLE-1"],
  ["whsec_", "EXAMPLEEXAMPLE001"],
  ["hf_", "EXAMPLEEXAMPLEEXAMPLE1"],
  ["xoxb-", "EXAMPLE-VALUE-1"],
  ["xapp-", "1-EXAMPLE-VALUE-1"],
  ["shpat_", "EXAMPLEEXAMPLE001"],
  ["dckr_pat_", "EXAMPLE-EXAMPLE-1"],
  ["pypi-", "AgEEXAMPLE-EXAMPLE-1"],
  ["eyJ", "EXAMPLE.eyJEXAMPLE.EXAMPLE"],
].map((parts) => parts.join(""));

const TO_CUT = [
  ...KEYS,
  ["-----BEGIN PRIVATE KEY", "-----\nEXAMPLE\n-----END PRIVATE KEY-----"].join(
    "",
  ),
  `Bearer ${MADE_UP}`,
  `basic\t${MADE_UP}`,
  `https://app:${MADE_UP}@h.example/a?api_key=${MADE_UP}&page=1`,
  `/a?%74oken=${MADE_UP}&api%5Fkey=${MADE_UP}`,
  `https://h.example/?%74oken=${MADE_UP}&api%5Fkey=${MADE_UP}`,
  `Server=db;User Id=app;Pwd=${MADE_UP};`,
  `Server=db;Api  Key="${MADE_UP}";`,
  `host=db password=${MADE_UP}`,
  `headers["x-api-key"] === "${MADE_UP}"`,
  `ENV.fetch("ACCESS_KEY", '${MADE_UP}')`,
  `{ пароль: 1, "密码token": "${MADE_UP}" }`,
  `insert into a (id, pwd) values (1, '${MADE_UP}')`,
  `alter user a identified by '${MADE_UP}'`,
  ["hooks.slack.com/serv", "ices/T0/B0/made-up"].join(""),
  "/services/T0/B0/made-up",
  "/workflows/T0/A0/123456/made-up",
  "/triggers/E0/123456/made-up",
  "/api/webhooks/123456789012345/made-up",
  "/bot123456789:made-up-token/sendMessage",
];

/** What a random text is put together from. */
const PIECES = [
  ...WHOLE_WORD_ROOTS,
  ...COMPOUND_SUFFIX_ROOTS,
  ...TWO_WORD_ROOT_PREFIXES,
  ...KEYS,
  ...["key", "keys", "KEY", "Key", "s", "db", "user", "type", "id", "é", "ü"],
  // The first two become an `s` and a `k` when their case changes.
  ...["ſ", "\u212a", "İ", "пароль", "密码", "كلمة", "🔑", "e\u0301", "\u200b"],
  ...[
    "Bearer ",
    "Basic\u00a0",
    "://",
    "https://",
    "PRIVATE KEY",
    "-----BEGIN ",
  ],
  ...[
    "=",
    "==",
    " = ",
    "=>",
    ":",
    ": ",
    "?",
    "&",
    ";",
    ",",
    "(",
    ")",
    "[",
    "]",
  ],
  ...['"', "'", "`", "\\", "_", "-", ".", "/", "@", "%5F", "%74", "${", "}"],
  ...[" ", "\n", "\t", "1", "42", "0a1b2c", "deadbeef", MADE_UP, "orders"],
];

type Rules = typeof import("./hiddenRules.js") &
  Pick<typeof import("./hiddenText.js"), "hideSecretValue">;

async function rulesWith(checks: "on" | "off"): Promise<Rules> {
  vi.resetModules();
  vi.doUnmock("./mayHaveSecret.js");
  if (checks === "off") {
    const always = () => true;
    vi.doMock("./mayHaveSecret.js", async (importOriginal) => ({
      ...(await importOriginal<typeof import("./mayHaveSecret.js")>()),
      mayHaveName: always,
      mayHaveForm: always,
      mayHaveSecret: always,
    }));
  }
  const { hideSecretValue } = await import("./hiddenText.js");
  return { ...(await import("./hiddenRules.js")), hideSecretValue };
}

const inAnotherCase: ReadonlyArray<(text: string) => string> = [
  (text) => text,
  (text) => text.toUpperCase(),
  (text) => text.slice(0, 1).toUpperCase() + text.slice(1),
];

/** Every piece of a text, so also each one that starts or ends in the middle of a name or a key. */
function cuts(text: string): string[] {
  const starts = Array.from(text, (_, at) => at);
  return starts.flatMap((from) =>
    starts.slice(from).map((to) => text.slice(from, to + 1)),
  );
}

function randomText(rng: () => number): string {
  const pieces = Array.from({ length: 1 + Math.floor(rng() * 7) }, () =>
    pick(rng, inAnotherCase)(pick(rng, PIECES)),
  );
  const text = pieces.join("");
  const from = rng() < 0.3 ? Math.floor(rng() * text.length) : 0;
  const to = rng() < 0.3 ? Math.floor(rng() * text.length) : text.length;
  return text.slice(Math.min(from, to), Math.max(from, to));
}

/** What the rules say about a text: what's left of it, and whether it can have something hidden. */
function said(rules: Rules, text: string, name: string): string {
  return JSON.stringify([
    rules.hideSecretValue(text, null),
    rules.hideSecretValue(text, name),
    rules.isSecret(rules.nameIn.text(text)),
    rules.canHide(text),
  ]);
}

async function expectSame(texts: readonly string[]): Promise<void> {
  const nameFor = (at: number) => texts[(at * 7 + 3) % texts.length] ?? "";
  const checking = await rulesWith("on");
  const withChecks = texts.map((text, at) => said(checking, text, nameFor(at)));
  const reading = await rulesWith("off");
  const without = texts.map((text, at) => said(reading, text, nameFor(at)));

  const differs = texts.filter((_, at) => withChecks[at] !== without[at]);
  expect(differs.slice(0, 10)).toEqual([]);

  // Without enough secrets among the texts, both sides would agree on nothing.
  const hiding = without.filter((text) => text.includes("<hidden>"));
  expect(hiding.length).toBeGreaterThan(texts.length / 50);
}

describe("the quick checks before the rules", () => {
  it("rule out no text that is cut off in the middle", async () => {
    await expectSame([...new Set(TO_CUT.flatMap(cuts))]);
  });

  it("rule out no random text, in any alphabet", async () => {
    const rng = makeRng(20_261_226);
    await expectSame(Array.from({ length: 40_000 }, () => randomText(rng)));
  });

  it("rule out ordinary texts and digests", () => {
    for (const text of ["GET /orders/{id}", "development", "0a1b2c3d4e5f"]) {
      expect(mayHaveSecret(text), text).toBe(false);
    }
  });
});
