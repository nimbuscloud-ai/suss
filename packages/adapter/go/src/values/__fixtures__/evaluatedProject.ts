/**
 * A Go project read into facts with the evaluator bound over them, for a
 * test of what an expression evaluates to. A value is rendered as a
 * short string: a hole in braces, a choice of literals in parentheses,
 * several constants joined by `|`, and a list of unknown length as its
 * element and `...` in brackets.
 */

import { goFixture } from "../../__fixtures__/goProject.js";
import { bindGoEvaluator, evaluatedValue, soundValueOf } from "../evaluator.js";

import type { Value } from "@suss/values";
import type { GoFixture } from "../../__fixtures__/goProject.js";

const GO_MOD = "module example.com/app\n\ngo 1.22\n";

const open: GoFixture[] = [];

/** Writes the files with a go.mod, reads them into facts and binds the evaluator. */
export async function evaluatedProject(
  files: Record<string, string>,
): Promise<GoFixture> {
  const fixture = await goFixture({ "go.mod": GO_MOD, ...files });
  open.push(fixture);
  bindGoEvaluator(fixture.db, {
    files: fixture.read.files,
    facts: fixture.facts,
  });
  return fixture;
}

/** Removes every project written since the last call. */
export function removeProjects(): void {
  for (const fixture of open.splice(0)) {
    fixture.remove();
  }
}

/** A constant as Go writes it: `nil` for null, and a number or a boolean as itself. */
function constantText(option: unknown): string {
  return option === null ? "nil" : String(option);
}

function renderPiece(
  piece: Extract<Value, { kind: "string" }>["pieces"][number],
): string {
  if (piece.kind === "hole") {
    return `{${piece.name}}`;
  }
  return piece.options.length === 1
    ? (piece.options[0] ?? "")
    : `(${piece.options.join("|")})`;
}

const RENDERED: {
  [K in Value["kind"]]?: (value: Extract<Value, { kind: K }>) => string;
} = {
  string: (value) => value.pieces.map(renderPiece).join(""),
  constant: (value) => value.options.map(constantText).sort().join("|"),
  hole: (value) => `{${value.name}}`,
  sequence: (value) =>
    `[${value.items.map((item) => render(item.value)).join(", ")}]`,
  unbounded: (value) => `[${render(value.element)}...]`,
};

/** Any other kind of value renders as the name of its kind. */
export function render(value: Value): string {
  const shown = RENDERED[value.kind] as ((value: Value) => string) | undefined;
  return shown === undefined ? value.kind : shown(value);
}

/** What the plain reader gives the expression of `type` that starts at the `nth` `text` in `file`. */
export function valueAt(
  at: GoFixture,
  file: string,
  text: string,
  type: string,
  nth = 0,
): string {
  return render(evaluatedValue(at.node(file, text, type, nth), at.db));
}

/** What the sound reader gives the same expression. */
export function soundAt(
  at: GoFixture,
  file: string,
  text: string,
  type: string,
  nth = 0,
): string {
  return render(soundValueOf(at.node(file, text, type, nth), at.db));
}
