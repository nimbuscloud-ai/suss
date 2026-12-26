/**
 * Compares the branches suss read for a made-up handler with what the
 * handler's runs send.
 *
 * A branch's condition is looked up by its text among the tests a run
 * asked. A run can ask a test twice and get two answers, or leave it out,
 * and then the run doesn't settle the condition.
 */

import { COMPARES } from "./randomHandlers.js";

import type { RawBranch } from "@suss/extractor";
import type { Outcome } from "./randomHandlers.js";

type Condition = RawBranch["conditions"][number];

/** How a test came out in a run: once or more, or an empty set where the run never asked it. */
type Answers = ReadonlySet<boolean>;

const EITHER: Answers = new Set([true, false]);

const ON_N = /^n (==|!=|<|>=) (\d+)$/;

/** The parts of a text between the operators that are outside every parenthesis. */
function partsOf(text: string, operator: "||" | "&&"): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let at = 0; at < text.length; at += 1) {
    depth += Number(text[at] === "(") - Number(text[at] === ")");
    if (depth === 0 && text.startsWith(operator, at)) {
      parts.push(text.slice(from, at).trim());
      from = at + operator.length;
    }
  }
  return [...parts, text.slice(from).trim()];
}

/** What `||` gives when `decides` is true, and what `&&` gives when it is false. */
function joined(parts: readonly Answers[], decides: boolean): Answers {
  const isOnly = (part: Answers, answer: boolean) =>
    part.size === 1 && part.has(answer);
  if (parts.some((part) => isOnly(part, decides))) {
    return new Set([decides]);
  }
  return parts.every((part) => isOnly(part, !decides))
    ? new Set([!decides])
    : EITHER;
}

/** Suss joins the tests of several paths into one condition, which no run asked as a whole. */
function answersTo(text: string, outcome: Outcome): Answers {
  const asked = outcome.asked.get(text);
  if (asked !== undefined) {
    return asked;
  }
  const [, operator = "", wanted = ""] = ON_N.exec(text) ?? [];
  const compare = COMPARES[operator];
  if (compare !== undefined) {
    return new Set([compare(outcome.n, Number(wanted))]);
  }

  for (const [between, decides] of [
    ["||", true],
    ["&&", false],
  ] as const) {
    const parts = partsOf(text, between);
    if (parts.length > 1) {
      return joined(
        parts.map((part) => answersTo(part, outcome)),
        decides,
      );
    }
  }

  if (text.startsWith("!")) {
    const inner = answersTo(text.slice(1), outcome);
    return new Set([...inner].map((answer) => !answer));
  }
  return text.startsWith("(") && text.endsWith(")")
    ? answersTo(text.slice(1, -1), outcome)
    : new Set();
}

/** Whether a branch's condition was true in a run, or null when the run asked it both ways or never. */
function wasTrue(
  { sourceText, polarity }: Condition,
  outcome: Outcome,
): boolean | null {
  const answers = [...answersTo(sourceText, outcome)];
  const [only] = answers;
  return answers.length === 1 ? only === (polarity === "positive") : null;
}

export function isCertain({ terminal }: RawBranch): boolean {
  return (
    terminal.statusCode?.type === "literal" &&
    terminal.statusDoubt === undefined
  );
}

function literalIn({ terminal }: RawBranch): unknown {
  const { statusCode } = terminal;
  return statusCode?.type === "literal" ? statusCode.value : null;
}

export interface Mistake {
  /** `wrong` is a certain status the run didn't send, and `missed` a response no branch allows for. */
  readonly kind: "wrong" | "missed";
  readonly outcome: Outcome;
}

/** The branches a run could have taken, with how each of their tests came out in it. */
function possibleIn(
  branches: readonly RawBranch[],
  outcome: Outcome,
): { branch: RawBranch; tests: (boolean | null)[] }[] {
  return branches
    .map((branch) => ({
      branch,
      tests: branch.conditions.map((one) => wasTrue(one, outcome)),
    }))
    .filter(({ tests }) => !tests.includes(false));
}

/** Whether the branches leave one status for a run, and say it is certain. */
export function isSettled(
  branches: readonly RawBranch[],
  outcome: Outcome,
): boolean {
  const possible = possibleIn(branches, outcome);
  return (
    possible.length > 0 &&
    possible.every(
      ({ branch }) => isCertain(branch) && literalIn(branch) === outcome.sent,
    )
  );
}

/**
 * The statuses runs send that no branch gives, unless a branch has one
 * suss couldn't read. `mistakeIn` lets a response in doubt stand for any
 * other, so a response that went missing beside one shows only here.
 */
export function neverListed(
  branches: readonly RawBranch[],
  outcomes: readonly Outcome[],
): number[] {
  const listed = new Set(branches.map(literalIn));
  return listed.has(null)
    ? []
    : outcomes.flatMap(({ sent }) =>
        sent === null || listed.has(sent) ? [] : [sent],
      );
}

/** The runs that send a status no library has a say in: with the same `n` it is sent whatever the libraries do. */
export function knowableIn(outcomes: readonly Outcome[]): Outcome[] {
  return outcomes.filter(({ n, sent }) => {
    const alike = outcomes.filter((other) => other.n === n);
    return (
      sent !== null &&
      alike.length > 1 &&
      alike.every((other) => other.sent === sent)
    );
  });
}

/** The first run the branches are wrong about, or null when they allow for every one. */
export function mistakeIn(
  branches: readonly RawBranch[],
  outcomes: readonly Outcome[],
): Mistake | null {
  for (const outcome of outcomes) {
    const { sent } = outcome;
    const possible = possibleIn(branches, outcome);
    const claims = possible.filter(
      ({ branch, tests }) => isCertain(branch) && !tests.includes(null),
    );
    if (claims.some(({ branch }) => literalIn(branch) !== sent)) {
      return { kind: "wrong", outcome };
    }
    const allows = possible.some(
      ({ branch }) => !isCertain(branch) || literalIn(branch) === sent,
    );
    if (sent !== null && !allows) {
      return { kind: "missed", outcome };
    }
  }
  return null;
}

/**
 * The responses whose conditions contradict each other: a run meets each
 * of them, and no run meets them all. `own` is the text the program wrote.
 * A run that left out one of its tests can't have taken a branch with that
 * test, while a test of a function all the programs share isn't noted in
 * any run.
 */
export function neverTaken(
  branches: readonly RawBranch[],
  outcomes: readonly Outcome[],
  own: string,
): RawBranch[] {
  const couldBeMet = (
    { sourceText, polarity }: Condition,
    outcome: Outcome,
  ): boolean => {
    const answers = answersTo(sourceText, outcome);
    return answers.size === 0
      ? !own.includes(sourceText)
      : answers.has(polarity === "positive");
  };
  return branches.filter(
    ({ terminal, conditions }) =>
      terminal.kind === "response" &&
      conditions.every((one) =>
        outcomes.some((outcome) => couldBeMet(one, outcome)),
      ) &&
      !outcomes.some((outcome) =>
        conditions.every((one) => couldBeMet(one, outcome)),
      ),
  );
}
