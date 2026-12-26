/**
 * editLanguage.ts: what an edit has to know about a language to change a
 * file written in it. The edits themselves are the same for all of them.
 */

/** A piece of a file, by its offsets in the text. */
export interface Span {
  readonly start: number;
  readonly end: number;
}

export interface Statement extends Span {
  /** The statement right after it in the same body. */
  readonly next: Span | null;
  /** Whether an `if` can go around it. An import can't have one. */
  readonly canBeWrapped: boolean;
}

export interface Call extends Span {
  /** Right after the opening parenthesis. */
  readonly open: number;
  readonly arguments: readonly Span[];
}

/** What there is to edit in one file, each list in the order of the source. */
export interface SourceParts {
  /** Every statement and class member, outer ones first. */
  readonly statements: readonly Statement[];
  readonly names: readonly Span[];
  readonly literals: readonly Span[];
  readonly calls: readonly Call[];
}

/** A call to another file's function, added at the end of a file. */
export interface LateCall {
  readonly from: string;
  /** The file and the function in it, as `exportsOf` gave it. */
  readonly file: string;
  readonly name: string;
  /** What to import it as, so two of them in one file don't clash. */
  readonly alias: string;
  readonly argument: string;
}

export interface EditLanguage {
  readonly isSource: (file: string) => boolean;
  readonly partsOf: (file: string, text: string) => SourceParts;
  /** A statement inside an `if` on a name. `indent` is what its line starts with. */
  readonly wrapped: (statement: string, name: string, indent: string) => string;
  /** What another file can call from this one. */
  readonly exportsOf: (text: string) => readonly string[];
  readonly lateCall: (late: LateCall) => string;
  readonly lateArguments: readonly string[];
  readonly constant: string;
  readonly comment: string;
}
