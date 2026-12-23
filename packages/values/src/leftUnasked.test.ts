/**
 * An evaluation under a site leaves out the questions an earlier run
 * without one got no answer to, and keeps its value when no answer could
 * change it. These programs are made up at random, and each has to give
 * the value a run that asks everything gives.
 */

import { describe, expect, it } from "vitest";

import { Evaluator } from "./engine.js";
import {
  array,
  assign,
  block,
  branch,
  call,
  cond,
  declare,
  element,
  expr,
  fieldsInOrder,
  fn,
  lit,
  loop,
  member,
  module,
  name,
  op,
  ret,
  type TestNode,
  template,
  testLowering,
} from "./testLowering.js";
import {
  defaultTakenOver,
  force,
  mayBeReplaced,
  takenOverUnread,
  type Value,
} from "./value.js";

const SITE = "made";

/** Picks from a list, the same way in every run with the same seed. */
type Pick = <T>(options: readonly T[]) => T;

function pickFrom(seed: number): Pick {
  let state = seed;
  return (options) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return options[(state >>> 16) % options.length] as (typeof options)[number];
  };
}

const LOCALS = ["p", "q", "r"];
const FIELDS = ["url", "to"];

/** An expression over the locals and the reads that only the lowering has a value for. */
function expression(pick: Pick, depth: number): TestNode {
  const inner = (): TestNode => expression(pick, depth - 1);
  const leaves = [
    () => lit(pick(["/a", "/b", ""])),
    () => name(pick(LOCALS)),
    () => name("outer"),
    () => member(name("outer"), pick(FIELDS)),
  ];
  const nested = [
    () => template(inner(), "/x/", inner()),
    () => op(pick(["+", "||", "&&", "==="]), inner(), inner()),
    () => op("!", inner()),
    () => cond(inner(), inner(), inner()),
    () => member(inner(), pick(FIELDS)),
    () => element(array(inner(), inner()), lit(pick([0, 1]))),
    () => call(inner(), pick(["trim", "concat"]), [inner()]),
    () => fieldsInOrder(["url", inner()], { spread: inner() }, ["to", inner()]),
    () => {
      const other = expression(pick, 1);
      const body = [
        branch(name("given"), [declare({ p: inner() })], []),
        ret(template(name("p"), other)),
      ];
      return call(null, "helper", [inner()], { calls: fn(["given"], body) });
    },
  ];
  return pick(depth === 0 ? leaves : [...leaves, ...nested])();
}

function statements(pick: Pick, depth: number): TestNode[] {
  const inner = (): TestNode[] => statements(pick, depth - 1);
  const some = [
    () => declare({ [pick(LOCALS)]: expression(pick, 2) }),
    () => assign(name(pick(LOCALS)), expression(pick, 2)),
    () => assign(member(name(pick(LOCALS)), "url"), expression(pick, 1)),
    ...(depth === 0
      ? []
      : [
          () => branch(expression(pick, 1), inner(), inner()),
          () => loop(inner()),
          () => block(inner()),
        ]),
  ];
  return Array.from({ length: pick([1, 2, 3]) }, () => pick(some)());
}

/** What the lowering finds for each read, without a site and under it. */
interface Answers {
  readonly plain: TestNode | null;
  readonly made: TestNode | null;
}

function answersFor(pick: Pick): (node: TestNode) => Answers {
  const known = new Map<TestNode, Answers>();
  const answer = (): TestNode | null =>
    pick<() => TestNode | null>([
      () => null,
      () => null,
      () => lit(pick(["/a", "/made"])),
      () => lit(pick([true, false])),
      () => fieldsInOrder(["url", lit("/made")]),
    ])();
  return (node) => {
    let answers = known.get(node);
    if (answers === undefined) {
      const plain = pick([true, false]) ? null : answer();
      answers = { plain, made: pick([true, false]) ? plain : answer() };
      known.set(node, answers);
    }
    return answers;
  };
}

/** A value with its lazy parts computed and its marks written out, for comparing two. */
function written(value: Value): unknown {
  const forced = force(value);
  const marks = {
    ...(takenOverUnread(forced) ? { over: defaultTakenOver(forced) } : {}),
    ...(mayBeReplaced(forced) ? { replaceable: true } : {}),
  };
  if (forced.kind === "record") {
    const fields = [...forced.fields].map(([key, item]) => [
      key,
      item.presence,
      written(item.value),
    ]);
    return { ...marks, open: forced.open, fields };
  }
  if (forced.kind === "sequence") {
    return { ...marks, items: forced.items.map((i) => written(i.value)) };
  }
  if (forced.kind === "unbounded") {
    return { ...marks, element: written(forced.element) };
  }
  return { ...marks, ...forced };
}

interface Compared {
  readonly value: unknown;
  readonly full: unknown;
  /** Whether the first run asked fewer questions under the site than the full one. */
  readonly saved: boolean;
}

function compared(seed: number): Compared {
  const pick = pickFrom(seed);
  const target = pick([
    name("p"),
    template(name("p"), "/items/", name("q")),
    member(name("r"), "url"),
    fieldsInOrder(["url", name("p")]),
  ]);
  module([...statements(pick, 2), ...statements(pick, 1), expr(target)]);
  const answers = answersFor(pick);
  const run = (arms?: ReadonlyMap<string, number>): [unknown, number] => {
    const asked = new Set<TestNode>();
    const evaluator = new Evaluator<TestNode>({
      ...testLowering,
      writtenTo: (node, site) => {
        if (site !== undefined) {
          asked.add(node);
        }
        return answers(node)[site === undefined ? "plain" : "made"];
      },
    });
    // What the run under the site leaves unasked is what this one found
    // nothing for.
    written(evaluator.evaluate(target));
    const options = arms === undefined ? {} : { arms };
    const value = evaluator.evaluate(target, { site: SITE, ...options });
    return [written(value), asked.size];
  };
  // A run that is given arms asks every question, and with none given it
  // joins each fork the way a run without them does.
  const [full, all] = run(new Map());
  const [value, asked] = run();
  return { value, full, saved: asked < all };
}

describe("an evaluation that leaves reads unasked", () => {
  it("gives the value of a run that asks everything", () => {
    let saved = 0;
    for (let seed = 1; seed <= 3_000; seed++) {
      const { value, full, saved: fewer } = compared(seed);
      expect(value, `program ${seed}`).toEqual(full);
      saved += fewer ? 1 : 0;
    }
    expect(saved).toBeGreaterThan(100);
  });
});
