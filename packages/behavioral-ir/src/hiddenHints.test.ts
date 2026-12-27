/**
 * The search may only leave out what has nothing to hide. So random
 * summaries with a made-up password somewhere in them go through the walk
 * twice, with the search and with one that sends the walk everywhere, and
 * both have to say the same.
 */

import { describe, expect, it, vi } from "vitest";

import { makeRng, pick } from "./__fixtures__/seeded.js";
import { hintsIn } from "./hiddenHints.js";

import type { nameIn } from "./hiddenRules.js";

const MADE_UP = "Example-Value-1";

const TEXTS = [
  MADE_UP,
  "orders",
  "development",
  "x-api-key",
  "password",
  `"${MADE_UP}"`,
  "'x-token'",
  "headers.token",
  "typeof token",
  `connect({ password: "${MADE_UP}" })`,
  `https://app:${MADE_UP}@db.example.com/orders`,
  "GET /orders/{id}",
  "sk_live_EXAMPLE_VALUE_1",
  "0a1b2c3d4e5f6071",
];

/** Names of secrets, parts of a summary, keys that pass a name on, and some that mean nothing. */
const KEYS = [
  "password",
  "API_KEY",
  "x-token",
  "name",
  "key",
  "field",
  "at",
  "value",
  "default",
  "items",
  "variants",
  "shape",
  "body",
  "args",
  "attrs",
  "equals",
  "path",
  "secrets",
  "conditions",
  "effects",
  "transitions",
  "definitions",
  "metadata",
  "odd key!",
  "0",
];

const CALLEES = [
  "headers.set",
  "ENV.fetch",
  "timingSafeEqual",
  "request.basic_auth",
  "setToken",
  "Some",
  "log",
  "",
];

class NotPlain {
  constructor(fields: object) {
    Object.assign(this, fields);
  }
}

/** Random values, where some objects are in more than one place. */
class Values {
  private readonly made: unknown[] = [];

  constructor(private readonly rng: () => number) {}

  private readonly kinds: ReadonlyArray<(depth: number) => unknown> = [
    () => ({ type: "literal", value: this.text(), raw: this.text() }),
    () => ({ kind: "string", value: this.text() }),
    () => ({ kind: "string", value: this.text(), secrets: this.texts() }),
    () => ({ type: "literal", value: this.text(), secrets: this.texts() }),
    () => ({ kind: "identifier", name: this.text() }),
    () => ({
      type: "dependency",
      name: this.text(),
      accessChain: this.texts(),
    }),
    () => ({ type: "input", inputRef: this.text(), path: this.texts() }),
    () => ({ path: this.texts(), equals: this.texts() }),
    (depth) => ({
      type: "comparison",
      left: this.value(depth - 1),
      right: this.value(depth - 1),
    }),
    (depth) => ({
      type: "derived",
      from: this.value(depth - 1),
      derivation: {
        type: "methodCall",
        method: pick(this.rng, CALLEES),
        args: this.texts(),
      },
    }),
    (depth) => ({
      type: "invocation",
      callee: pick(this.rng, CALLEES),
      args: this.list(depth - 1),
    }),
    (depth) => ({
      kind: "call",
      callee: pick(this.rng, CALLEES),
      args: this.list(depth - 1),
    }),
    (depth) => ({ kind: "array", items: this.list(depth - 1) }),
    (depth) => ({
      at: { name: this.text() },
      default: this.value(depth - 1),
    }),
    (depth) => ({ type: "return", value: this.value(depth - 1) }),
    (depth) => this.fields(depth - 1),
    (depth) => this.fields(depth - 1),
    (depth) => this.list(depth - 1),
    (depth) => new NotPlain(this.fields(depth - 1)),
    (depth) => this.summary(depth - 1),
  ];

  private text(): string {
    return pick(this.rng, TEXTS);
  }

  private times<T>(most: number, make: () => T): T[] {
    return Array.from({ length: Math.floor(this.rng() * (most + 1)) }, make);
  }

  private texts(): string[] {
    return this.times(3, () => this.text());
  }

  private list(depth: number): unknown[] {
    return this.times(3, () => this.value(depth));
  }

  private fields(depth: number): Record<string, unknown> {
    return Object.fromEntries(
      this.times(4, () => [pick(this.rng, KEYS), this.value(depth)]),
    );
  }

  private value(depth: number): unknown {
    if (depth <= 0) {
      return pick(this.rng, [this.text(), this.text(), 5, true, null]);
    }

    if (this.made.length > 0 && this.rng() < 0.15) {
      return pick(this.rng, this.made);
    }
    const made = pick(this.rng, this.kinds)(depth);
    this.made.push(made);
    return made;
  }

  summary(depth: number) {
    return {
      kind: "handler",
      identity: { name: this.text() },
      inputs: this.list(depth),
      transitions: this.times(3, () => ({
        conditions: this.list(depth),
        effects: this.list(depth),
        output: this.value(depth),
      })),
      definitions: this.fields(depth),
      metadata: this.fields(depth),
    };
  }
}

type Hiding = Pick<
  typeof import("./hiddenSummaries.js"),
  "hideSecrets" | "markCopy"
>;

async function hidingWith(hints?: ReadonlySet<unknown>): Promise<Hiding> {
  vi.resetModules();
  vi.doUnmock("./hiddenHints.js");
  if (hints !== undefined) {
    vi.doMock("./hiddenHints.js", async (importOriginal) => ({
      ...(await importOriginal<typeof import("./hiddenHints.js")>()),
      hintsIn: () => hints,
    }));
  }
  return await import("./hiddenSummaries.js");
}

const everything = new (class extends Set<unknown> {
  override has(): boolean {
    return true;
  }
})();

/** What a run hides: the summaries, then the records with them and with copies, then the summaries it wrote. */
function hiddenInRun({ hideSecrets, markCopy }: Hiding, seed: number): string {
  const values = new Values(makeRng(seed));
  const summaries = [1, 2, 3].map(() => values.summary(3));
  const copies = summaries.map((summary) =>
    markCopy(structuredClone(summary), summary),
  );
  const composed = hideSecrets(summaries);
  const records = summaries.map((summary, at) => ({
    walked: { summary, copy: copies[at], again: structuredClone(composed[at]) },
    scan: values.summary(2),
  }));
  return JSON.stringify([
    composed,
    hideSecrets(records),
    hideSecrets(composed),
  ]);
}

describe("the search before the walk", () => {
  it("changes nothing about what is hidden in random summaries", async () => {
    const seeds = Array.from({ length: 400 }, (_, at) => 20_261_226 + at);
    const searching = await hidingWith();
    const found = seeds.map((seed) => hiddenInRun(searching, seed));
    const walkingEverywhere = await hidingWith(everything);
    const expected = seeds.map((seed) => hiddenInRun(walkingEverywhere, seed));
    const differs = seeds.findIndex((_, at) => found[at] !== expected[at]);
    if (differs !== -1) {
      const seed = `seed ${seeds[differs]}`;
      expect(JSON.parse(found[differs] ?? ""), seed).toEqual(
        JSON.parse(expected[differs] ?? ""),
      );
    }

    expect(found).toEqual(expected);
    const hiding = found.filter((text) => text.includes("<hidden>"));
    expect(hiding.length).toBeGreaterThan(300);
  });

  it("goes to a name in each way the walk can read one", () => {
    const written = {
      text: "x-api-key",
      quotes: '"x-api-key"',
      expression: "headers.token",
      callee: "request.basic_auth",
    } satisfies Record<keyof typeof nameIn, string>;
    for (const text of Object.values(written)) {
      const beside = { beside: text };
      expect(hintsIn({ one: beside, two: {} })).toContain(beside);
    }
  });

  it("goes into an object it doesn't know the kind of, and not into one with nothing to hide", () => {
    const unknown = new NotPlain({ name: "orders" });
    const plain = { name: "orders" };
    const hints = hintsIn([unknown, plain]);
    expect(hints).toContain(unknown);
    expect(hints).not.toContain(plain);
  });

  it("finds a secret in an object that another summary has too", () => {
    const shared = { settings: { API_KEY: MADE_UP } };
    const summary = () => ({ metadata: { deployed: shared } });
    hintsIn(summary());
    expect(hintsIn(summary())).toContain(shared.settings);
  });
});
