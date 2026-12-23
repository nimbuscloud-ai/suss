/**
 * importUses.ts: what a file does with each file it imports, as a hash.
 *
 * A stored result that looked for the callers of a file goes stale when
 * another file starts to call into it, stops, or passes it something
 * else. While a file's hash for an import stays the same, none of that
 * has happened there. The README beside this says what goes into one.
 */

import { FileText, hashOfText } from "./fileText.js";

import type { SourceFile } from "ts-morph";
import type {
  CallAround,
  Name,
  Place,
  Statement,
  Use,
  WrittenClass,
  WrittenFunction,
} from "./statements.js";

/** What a file does with the functions, classes and values another file declares. */
export interface Uses {
  /** A hash of the statements that call them, pass them on or put them somewhere. Empty when there are none. */
  readonly calls: string;
  /** The same for what only matters to a file that imports this one: a type made of theirs, or a name exported again. */
  readonly passesOn: string;
  /** Whether a file that imports this one can get something of theirs from it, such as what one of their functions returned. */
  readonly handsOut: boolean;
}

export const NO_USES: Uses = { calls: "", passesOn: "", handsOut: false };

/**
 * What `sourceFile` does with each project file it imports, and with
 * its own functions, under its own path. `leadsTo` gives the project
 * files a module specifier leads to.
 */
export function usesIn(
  sourceFile: SourceFile,
  imports: {
    readonly files: readonly string[];
    leadsTo(specifier: string): readonly string[];
  },
): Map<string, Uses> {
  const filePath: string = sourceFile.getFilePath();
  const whole = (): Uses => ({
    calls: hashOfText(sourceFile.getFullText()),
    passesOn: "",
    handsOut: true,
  });
  if (typesAreInComments(sourceFile) || makesItsOwnRequire(sourceFile)) {
    return new Map(
      [filePath, ...imports.files].map((one) => [one, whole()] as const),
    );
  }

  const text = new FileText(sourceFile, imports.leadsTo);
  const namesFrom = new Map<string, Name[]>();
  for (const [specifier, names] of text.statements.byModule) {
    for (const target of imports.leadsTo(specifier)) {
      namesFrom.set(target, [...(namesFrom.get(target) ?? []), ...names]);
    }
  }
  const found = new Map([[filePath, new Follower(text).ownUses()]]);
  for (const target of imports.files) {
    const names = namesFrom.get(target);
    // `/// <reference path="./sizes.ts" />` brings in names nothing here says.
    found.set(
      target,
      names === undefined ? whole() : new Follower(text).usesOf(names),
    );
  }
  return found;
}

/** Follows some names through a file, and collects the statements they reach. */
class Follower {
  private readonly followed = new Set<Name>();
  private readonly pending: Name[] = [];
  private readonly calling = new Set<Statement>();
  private readonly passingOn = new Set<Statement>();
  private handsOut = false;

  constructor(private readonly text: FileText) {}

  /** Starts from what an import brings in. */
  usesOf(names: readonly Name[]): Uses {
    this.follow(names);
    return this.result();
  }

  /** Starts from every function and class the file declares. */
  ownUses(): Uses {
    const { names, all } = this.text.statements;
    this.follow(
      names.filter(
        ({ functions, classes }) => functions.length + classes.length > 0,
      ),
    );
    for (const statement of all) {
      for (const written of statement.inlineFunctions) {
        this.calling.add(statement);
        this.carry(written.place, { intoItself: false });
      }
    }
    return this.result();
  }

  private result(): Uses {
    for (let name = this.pending.pop(); name; name = this.pending.pop()) {
      for (const use of name.uses) {
        this.used(use);
      }
      for (const use of name.isMember
        ? this.text.statements.computedMembers
        : []) {
        this.used(use);
      }
    }
    return {
      calls: this.text.hashOf(this.calling),
      passesOn: this.text.hashOf(this.passingOn),
      handsOut:
        this.handsOut || [...this.passingOn].some((one) => one.isExported),
    };
  }

  private follow(names: Iterable<Name>): void {
    for (const name of names) {
      if (!this.followed.has(name)) {
        this.followed.add(name);
        this.pending.push(name);
        this.handsOut ||= canBeTakenFromOutside(name);
      }
    }
  }

  private followParametersOf(names: readonly Name[]): void {
    for (const { functions } of names) {
      for (const { parameters } of functions) {
        this.follow(parameters);
      }
    }
  }

  private used(use: Use): void {
    const { statement } = use;
    if (use.isType) {
      this.passingOn.add(statement);
      this.follow(use.gives);
      this.followParametersOf(use.gives);
      return;
    }
    if (statement.onlyExports) {
      this.passingOn.add(statement);
      return;
    }
    this.calling.add(statement);
    if (use.isDecorator) {
      return;
    }
    if (use.extendedBy !== null) {
      this.extended(use.extendedBy);
    }
    this.carry(use);
  }

  /** A subclass can replace what it inherits, and its methods call it through `this`. */
  private extended(written: WrittenClass): void {
    this.follow(written.names);
    for (const member of written.members) {
      this.calling.add(member);
    }
    for (const place of written.ownUses) {
      this.calling.add(place.statement);
      this.carry(place);
    }
  }

  /** Follows a value out of the place it is written at. */
  private carry(place: Place, { intoItself = true } = {}): void {
    const { statement } = place;
    this.follow(statement.sets);
    this.follow(place.gives);
    for (let at = place.calls; at !== null; at = at.outer) {
      this.throughCall(at, intoItself);
    }
    if (statement.resultOf !== null) {
      this.whoCalls(statement.resultOf);
    }
  }

  private throughCall({ call, within }: CallAround, intoItself: boolean): void {
    if (within === "callee") {
      this.follow(call.inlineParameters);
      if (call.mayNarrow) {
        this.follow(
          call.passedNames.filter((one) => !this.text.isFromPackage(one)),
        );
      }
      return;
    }
    this.followParametersOf(call.called);
    if (this.text.isOnPackageObject(call)) {
      return;
    }
    this.handsOut ||= !call.startsAtName;
    for (const { parameterOf } of call.startsAt) {
      // `run(load)` gives it to whatever function the caller passed as `run`.
      if (parameterOf !== null) {
        this.handsOut = true;
        this.whoCalls(parameterOf);
      }
    }
    this.follow(call.writesInto);
    if (intoItself) {
      this.follow(call.inlineParameters);
    }
  }

  /** Whoever calls a function gets its result, and decides what its parameters are. */
  private whoCalls(written: WrittenFunction): void {
    if (written.names.length > 0) {
      this.follow(written.names);
      return;
    }
    const { statement } = written.place;
    this.calling.add(statement);
    // `export default () => load` has no name to follow.
    this.handsOut ||= statement.isExported && statement.sets.size === 0;
    this.carry(written.place);
  }
}

function canBeTakenFromOutside(name: Name): boolean {
  if (name.isParameter) {
    return false;
  }
  return name.isMember && name.declaredBy.size === 0
    ? true
    : [...name.declaredBy].some((one) => one.isExported);
}

/** With `const load = createRequire(import.meta.url)`, any call to `load` can bring in a file. */
function makesItsOwnRequire(sourceFile: SourceFile): boolean {
  return sourceFile.getFullText().includes("createRequire");
}

/** A JavaScript file that says in comments what type its names have. */
function typesAreInComments(sourceFile: SourceFile): boolean {
  return (
    /\.[cm]?jsx?$/.test(sourceFile.getFilePath()) &&
    /@(?:type|param|returns?|typedef|extends|satisfies|template|this|enum|callback)\b/.test(
      sourceFile.getFullText(),
    )
  );
}
