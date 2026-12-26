/**
 * What a Go project's functions reach, with each call and function shown
 * as its source text, so a test can say what it expects in Go.
 */

import { reachedBodies, stateImplementations } from "@suss/resolution";

import { FUNCTION_TYPES, nodeKey } from "../facts/names.js";

import type { HandedFunctions } from "@suss/resolution";
import type { GoNode } from "../parser.js";
import type { GoFixture } from "./goProject.js";

type HandedPosition = HandedFunctions["position"];

export const GO_MOD = "module example.com/app\n\ngo 1.22\n";
export const MAIN_FILE = "main.go";

/** What `main.go` itself is shown as, for the code it runs as it loads. */
export const THE_FILE = "the file";

export interface ShownCall {
  readonly call: string;
  readonly runs: readonly string[];
  /** Whether it starts a task, or passes a function that something runs in one. */
  readonly startsWork: boolean;
  /** Whether something other than what `runs` has may run instead. */
  readonly inDoubt: boolean;
  /** Whether it runs something else at other times, or passes something else on. */
  readonly mayVary: boolean;
  /** Whether it leaves what it runs to whoever calls the function around it. */
  readonly leftToCaller: boolean;
  /** How many functions callers pass there, when there are too many to list. */
  readonly passedByCallers: number | null;
  /** Whether something can run here that `runs` doesn't have. */
  readonly kept: boolean;
  readonly hands: readonly [HandedPosition, readonly string[]][];
}

export interface ShownBody {
  readonly calls: readonly ShownCall[];
  readonly hasUnit: boolean;
}

const SHOWN_AS_WRITTEN = [
  "call_expression",
  "type_conversion_expression",
  "composite_literal",
  "range_clause",
];

/** The text of a node on one line. */
function oneLine(text: string): string {
  return text.replaceAll(/\s+/g, " ");
}

function functionName(fn: GoNode): string {
  const name = fn.childForFieldName("name")?.text ?? oneLine(fn.text);
  const receiver = fn.childForFieldName("receiver")?.text ?? "";
  const type = /(\w+)\)$/.exec(receiver)?.[1];
  return type === undefined ? name : `${type}.${name}`;
}

/** The source text of every call, function and literal, by its key. */
function shownNodes(fixture: GoFixture): Map<string, string> {
  const shown = new Map([[fixture.path(MAIN_FILE), THE_FILE]]);
  for (const { path, root } of fixture.read.files) {
    for (const node of root.descendantsOfType(SHOWN_AS_WRITTEN)) {
      if (node !== null) {
        shown.set(nodeKey(path, node), oneLine(node.text));
      }
    }
    for (const node of root.descendantsOfType([...FUNCTION_TYPES])) {
      if (node !== null) {
        shown.set(nodeKey(path, node), functionName(node));
      }
    }
  }
  return shown;
}

/**
 * What each of these functions reaches. A method is under `Type.name`,
 * and a literal under its text.
 */
export function shownReach(
  fixture: GoFixture,
  from: readonly string[],
): Record<string, ShownBody> {
  const { db } = fixture;
  stateImplementations(db);
  const shown = shownNodes(fixture);
  const starts = from.map((name) => {
    const [key] = [...shown].find(([, one]) => one === name) ?? [];
    if (key === undefined) {
      throw new Error(`no function is named ${name}`);
    }
    return key;
  });
  const named = (key: string): string => shown.get(key) ?? key;
  return Object.fromEntries(
    [...reachedBodies(db, starts)].map(([body, { calls, hasUnit }]) => [
      named(body),
      {
        hasUnit,
        calls: calls.map((one) => ({
          call: named(one.call),
          runs: one.runs.map(named),
          startsWork: one.startsTask || one.hands.some(({ asTask }) => asTask),
          inDoubt: one.oneOf !== null && one.oneOf.followed !== "all",
          mayVary: one.mayVary || one.hands.some(({ mayVary }) => mayVary),
          leftToCaller: one.callsParameter !== null,
          passedByCallers: one.passedByCallers,
          kept: one.callsKept,
          hands: one.hands.map(({ position, functions }) => [
            position,
            functions.map(named),
          ]),
        })),
      },
    ]),
  );
}
