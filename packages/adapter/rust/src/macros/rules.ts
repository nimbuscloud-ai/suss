/**
 * What a project's own `macro_rules!` takes at each argument, read off
 * its arms, so a call's tokens are read the way the macro reads them.
 *
 * An argument that every arm takes as `$p:pat` is a pattern, and one
 * every arm takes as `$t:ty` or `$p:path` is a type or a path. Anything
 * else, `expr`, `tt`, `ident`, literal tokens, a repetition, or arms that
 * disagree, is read as a value, the way a macro no one describes is.
 * Only the arms that can take the call's number of arguments count.
 */

import type { RustNode } from "../parser.js";

/** One arm's matcher, split at its commas: each group's fragment when it is one `$name:fragment`, and where a repetition starts. */
export interface MacroArm {
  readonly fragments: readonly (string | null)[];
  readonly repeatsFrom: number | null;
}

export type ArgumentKind = "value" | "pattern" | "type";

const FRAGMENT_KINDS: Readonly<Record<string, ArgumentKind>> = {
  pat: "pattern",
  pat_param: "pattern",
  ty: "type",
  path: "type",
};

function fragmentOf(group: readonly RustNode[]): string | null {
  const [only, ...more] = group;
  return only?.type === "token_binding_pattern" && more.length === 0
    ? (only.childForFieldName("type")?.text ?? null)
    : null;
}

/** The arms of a `macro_rules!` definition. */
export function armsOf(definition: RustNode): MacroArm[] {
  return definition.namedChildren
    .filter((child) => child.type === "macro_rule")
    .map((rule) => {
      const matcher = rule.childForFieldName("left")?.children ?? [];
      const groups: RustNode[][] = [[]];
      for (const token of matcher.slice(1, -1)) {
        if (token.type === ",") {
          groups.push([]);
          continue;
        }
        groups[groups.length - 1]?.push(token);
      }
      const repeats = groups.findIndex((group) =>
        group.some((token) => token.type === "token_repetition_pattern"),
      );
      return {
        fragments: groups.map(fragmentOf),
        repeatsFrom: repeats === -1 ? null : repeats,
      };
    });
}

function takes(arm: MacroArm, count: number): boolean {
  return arm.repeatsFrom === null
    ? arm.fragments.length === count
    : count >= arm.repeatsFrom;
}

function kindAt(arm: MacroArm, index: number): ArgumentKind {
  const fragment =
    arm.repeatsFrom !== null && index >= arm.repeatsFrom
      ? null
      : arm.fragments[index];
  return fragment !== null &&
    fragment !== undefined &&
    Object.hasOwn(FRAGMENT_KINDS, fragment)
    ? (FRAGMENT_KINDS[fragment] ?? "value")
    : "value";
}

/** What each of a call's `count` arguments is, over every arm that can take that many. */
export function argumentKinds(
  arms: readonly MacroArm[],
  count: number,
): ArgumentKind[] {
  const taking = arms.filter((arm) => takes(arm, count));
  return Array.from({ length: count }, (_, index) => {
    const kinds = new Set(taking.map((arm) => kindAt(arm, index)));
    const [only] = kinds;
    return kinds.size === 1 && only !== undefined ? only : "value";
  });
}
