/**
 * A Rust project written to a temporary folder, read into facts, and
 * bound to the evaluator, for a test of what an expression evaluates to.
 * A value is shown as text: a string as its pieces with each hole in
 * braces, a set of options joined by `|`, and a record by its fields.
 */

import { force } from "@suss/values";

import {
  CARGO_TOML,
  lines,
  rustFixture,
} from "../../__fixtures__/rustProject.js";
import { bindRustEvaluator, evaluatedValue } from "../evaluator.js";
import { requiredField, requiredValue } from "../nodes.js";

import type { Piece, Value } from "@suss/values";
import type { RustFixture } from "../../__fixtures__/rustProject.js";
import type { RustNode } from "../../parser.js";

/** A manifest with the http crates a status or a URL comes from. */
export const WITH_HTTP = `${CARGO_TOML}\n[dependencies]\naxum = "0.7"\nhttp = "1"\nreqwest = "0.12"\nurl = "2"\n`;

function pieceText(piece: Piece): string {
  if (piece.kind === "hole") {
    return `{${piece.name}}`;
  }
  return piece.options.length === 1
    ? (piece.options[0] ?? "")
    : `(${piece.options.join("|")})`;
}

const RENDER: {
  [K in Value["kind"]]?: (value: Extract<Value, { kind: K }>) => string;
} = {
  string: (value) => value.pieces.map(pieceText).join(""),
  constant: (value) => value.options.map(String).join("|"),
  hole: (value) => `?${value.name}`,
  sequence: (value) =>
    `[${value.items.map((item) => render(item.value)).join(", ")}]`,
  record: (value) =>
    `{${[...value.fields]
      .map(
        ([name, item]) =>
          `${name}${item.presence === "optional" ? "?" : ""}: ${render(item.value)}`,
      )
      .join(", ")}}`,
  deferred: (value) => render(force(value)),
};

/** Any other kind of value renders as the name of its kind. */
export function render(value: Value): string {
  const shown = RENDER[value.kind] as ((value: Value) => string) | undefined;
  return shown === undefined ? value.kind : shown(value);
}

export interface EvaluatedProject {
  readonly app: RustFixture;
  /** What a node evaluates to through the project's facts, shown as text. */
  valueOf(node: RustNode): string;
}

/** Writes the files, states their facts and binds the evaluator. Call `app.remove()` after. */
export async function evaluatedProject(
  files: Record<string, string>,
): Promise<EvaluatedProject> {
  const app = await rustFixture(files);
  bindRustEvaluator(app.db, { files: app.read.files });
  return {
    app,
    valueOf: (node) => render(evaluatedValue(node, app.db)),
  };
}

/** What the argument of the first `send(..)` in `main.rs` evaluates to, with `send` declared after the source. */
export async function sentValue(...source: string[]): Promise<string> {
  const project = await evaluatedProject({
    "Cargo.toml": WITH_HTTP,
    "src/main.rs": lines(...source, "fn send<T>(_: T) {}"),
  });
  try {
    const node = project.app.node("src/main.rs", "send(", "call_expression");
    return project.valueOf(requiredValue(requiredField(node, "arguments")));
  } finally {
    project.app.remove();
  }
}
