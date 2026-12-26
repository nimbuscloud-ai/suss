/** Keeps what a test passes away from the production code that it calls. */

import { lit } from "@suss/datalog";

import type { Literal, Rule, Term } from "@suss/datalog";

/**
 * The two ways a call may count for the function it runs: it is written
 * outside test code, or the function is a test's own. A test calls
 * production code with stand-ins, so what it passes never decides what
 * production code reads, and a parameter only a test fills is as open as
 * one nobody fills. The demand rewrite refuses negation, so a rule is
 * written once with each of the two.
 */
export function outsideTestsOrBothInside(
  call: Term,
  fn: Term,
): [Literal, Literal] {
  return [lit("callOutsideTests", call), lit("functionInTests", fn)];
}

/** A rule where `call` fills a parameter of `fn`, once for each of those two ways. */
export function exceptTestCallingProduction(
  call: Term,
  fn: Term,
  filling: Rule,
): Rule[] {
  const [outside, inside] = outsideTestsOrBothInside(call, fn);
  return [
    { ...filling, body: [...filling.body, outside] },
    { ...filling, body: [inside, ...filling.body] },
  ];
}
