/**
 * Which calls end a path because the function they run always throws, for
 * an adapter that finds a call's function with the shared rules.
 *
 * Asking the rules about every call would cost too much. The adapter lists
 * the functions whose last statement may throw, and only a call with one of
 * their names is asked about. A function written later can put another name
 * on that list, and a file nobody edited may call it. So each file notes
 * which of the names are in its text, and the next run looks again.
 */

import {
  isOverridden,
  noteKeyRead,
  noteLookup,
  RepeatedReads,
  runsAnotherAgain,
  runsSeveral,
} from "@suss/resolution";

import {
  AlwaysThrows,
  type MayThrow,
  namesThatMayThrow,
} from "./alwaysThrows.js";

import type { Database, OnDemandRules } from "@suss/datalog";
import type { StatementBlock } from "./structuredStatement.js";

export interface CalledFunction<Node> {
  readonly key: string;
  readonly node: Node;
  /** Whether a class has it, so that a subclass may declare it again. */
  readonly isMember: boolean;
}

export interface CallsOfLanguage<Node> {
  /** Every function of the run whose last statement may throw. */
  mayThrow(): readonly MayThrow[];
  /** The source of a file of the run, or null for another path. */
  textOf(file: string): string | null;
  fileOf(call: Node): string;
  /** The key that the facts have for the call. */
  keyOf(call: Node): string;
  /** The name a call is written with, `refuse` in `errors.refuse(404)`. */
  nameOf(call: Node): string;
  /** The one function a call surely runs, or null. */
  calleeOf(call: Node): CalledFunction<Node> | null;
  /** Whether the call gets to the end of the function, as a call of an `async` one does only where somebody waits for it. */
  runsToItsEnd(call: Node, fn: Node): boolean;
  /** Whether something around the call may keep the error, where the path engine doesn't see it. */
  isSwallowed(call: Node): boolean;
  /** What `AlwaysThrows` asks for, where `ends` says it of a call in the function. */
  statementsOf(
    fn: Node,
    ends: (call: Node) => boolean,
  ): StatementBlock<unknown> | null;
}

const NAMES_LOOKUP = "names that throw ";

type Throws<Node> = (fn: CalledFunction<Node>) => boolean;

/** Which of the names are in a file, and the same as the text a note of it says. */
interface NamesInFile {
  readonly names: ReadonlySet<string>;
  readonly described: string;
}

export class CallsThatThrow<Node> {
  private readonly reads: RepeatedReads;
  private readonly throwers: AlwaysThrows<CalledFunction<Node>>;
  private readonly namesByFile = new Map<string, NamesInFile>();
  /** Finds any of the names in a text. Null when there are none, and undefined until somebody asks. */
  private pattern: RegExp | null | undefined;

  constructor(
    private readonly db: Database,
    private readonly language: CallsOfLanguage<Node>,
    private readonly program: OnDemandRules,
  ) {
    this.reads = new RepeatedReads(db);
    this.throwers = new AlwaysThrows({
      keyOf: ({ key }) => key,
      statementsOf: ({ node }, throws) =>
        language.statementsOf(node, (call) => this.endsWhere(call, throws)),
      keep: (ask) => this.reads.keep(ask),
    });
  }

  /** Whether a path that gets to this call goes no further. */
  ends(call: Node): boolean {
    return this.endsWhere(call, (fn) => this.throwers.has(fn));
  }

  /** Whether a call in this file may be one of them, so that nobody walks a body for nothing. */
  mayEndIn(file: string): boolean {
    return this.namesNoted(file).size > 0;
  }

  /** What an earlier run noted here, looked up in this one. Null for a note that somebody else made. */
  lookAgain(id: string): string | null {
    return id.startsWith(NAMES_LOOKUP)
      ? this.namesIn(id.slice(NAMES_LOOKUP.length)).described
      : runsAnotherAgain(this.db, id, this.program);
  }

  private endsWhere(call: Node, throws: Throws<Node>): boolean {
    const { language } = this;
    const names = this.namesNoted(language.fileOf(call));
    if (names.size === 0 || !names.has(language.nameOf(call))) {
      return false;
    }

    const callee = this.calleeOf(call);
    return (
      callee !== null &&
      language.runsToItsEnd(call, callee.node) &&
      throws(callee) &&
      !(callee.isMember && this.isDeclaredAgain(callee.key)) &&
      !this.runsSeveral(call) &&
      !this.isSwallowed(call)
    );
  }

  private namesNoted(file: string): ReadonlySet<string> {
    const { names, described } = this.namesIn(file);
    const id = `${NAMES_LOOKUP}${file}`;
    this.reads.make(id, () => noteLookup(this.db, id, described));
    return names;
  }

  private calleeOf(call: Node): CalledFunction<Node> | null {
    return this.reads.make(`callee ${this.language.keyOf(call)}`, () => {
      const callee = this.language.calleeOf(call);
      if (callee !== null) {
        noteKeyRead(this.db, callee.key);
      }
      return callee;
    });
  }

  private isDeclaredAgain(method: string): boolean {
    return this.reads.make(`declared again ${method}`, () =>
      isOverridden(this.db, method, this.program),
    );
  }

  private runsSeveral(call: Node): boolean {
    const key = this.language.keyOf(call);
    return this.reads.make(`runs several ${key}`, () =>
      runsSeveral(this.db, key, this.program),
    );
  }

  private isSwallowed(call: Node): boolean {
    return this.reads.make(`swallowed ${this.language.keyOf(call)}`, () =>
      this.language.isSwallowed(call),
    );
  }

  private namesIn(file: string): NamesInFile {
    const known = this.namesByFile.get(file);
    if (known !== undefined) {
      return known;
    }

    const pattern = this.namesPattern();
    const names = new Set(
      pattern === null ? [] : this.language.textOf(file)?.match(pattern),
    );
    const found = { names, described: [...names].sort().join(" ") };
    this.namesByFile.set(file, found);
    return found;
  }

  private namesPattern(): RegExp | null {
    if (this.pattern === undefined) {
      this.pattern = anyOf(namesThatMayThrow(this.language.mayThrow()));
    }
    return this.pattern;
  }
}

/** Finds each of the names as a word of its own. A longer name comes first, so `refuse!` isn't read as `refuse`. */
function anyOf(names: ReadonlySet<string>): RegExp | null {
  const written = [...names]
    .sort((a, b) => b.length - a.length)
    .map((name) => name.replaceAll(/[^\w]/g, "\\$&"));
  return written.length === 0
    ? null
    : new RegExp(`(?<!\\w)(?:${written.join("|")})(?!\\w)`, "g");
}
