/**
 * fileText.ts: a hash of some of a file's statements, with everything
 * that decides what they do.
 *
 * `send(options)` says nothing until you know what `options` is, so a
 * hash of that statement has to cover the declaration of `options` and
 * each write to it. It covers the statements around it too, for the
 * condition it runs under and the function or the class it is in.
 */

import { createHash } from "node:crypto";
import path from "node:path";

import {
  type FileStatements,
  type Name,
  type Place,
  type Statement,
  statementsIn,
  type Use,
  type WrittenCall,
} from "./statements.js";

import type { SourceFile } from "ts-morph";

/** What a statement's names lead to. */
interface Deciding {
  readonly statements: readonly Statement[];
  readonly imported: readonly Name[];
}

const INCLUDED = 1;
const AROUND = 2;

/** One file's statements, with what every walk over them asks for remembered. */
export class FileText {
  readonly statements: FileStatements;
  private readonly directory: string;
  private readonly fromPackage = new Map<Name, boolean>();
  private readonly deciding = new Map<Statement, Deciding>();
  private readonly decidingTypes = new Map<Statement, Deciding>();
  private readonly lines = new Map<Statement, string>();
  private readonly modules = new Map<string, string>();

  constructor(
    sourceFile: SourceFile,
    private readonly leadsTo: (specifier: string) => readonly string[],
  ) {
    this.statements = statementsIn(sourceFile.compilerNode);
    this.directory = path.dirname(sourceFile.getFilePath());
  }

  /** 64 bits over the text of these statements and what decides them, or nothing when there are none. */
  hashOf(starting: ReadonlySet<Statement>): string {
    if (starting.size === 0) {
      return "";
    }

    const { all, ambient } = this.statements;
    const reached = new Uint8Array(all.length);
    const imported = new Set<Name>();
    const pending = [...starting];
    const add = ({ statements, imported: more }: Deciding): void => {
      for (const one of statements) {
        if (((reached[one.at] ?? 0) & INCLUDED) === 0) {
          pending.push(one);
        }
      }
      for (const name of more) {
        imported.add(name);
      }
    };
    const addAround = (one: Statement): void => {
      const seen = reached[one.at] ?? 0;
      if ((seen & AROUND) === 0) {
        reached[one.at] = seen | AROUND;
        add(this.whatDecidesTypesIn(one));
        one.operands.forEach(addAround);
        if (one.parent !== null) {
          addAround(one.parent);
        }
      }
    };
    for (let one = pending.pop(); one; one = pending.pop()) {
      const seen = reached[one.at] ?? 0;
      if ((seen & INCLUDED) !== 0) {
        continue;
      }
      reached[one.at] = seen | INCLUDED;
      add(this.whatDecides(one));
      pending.push(...one.operands);
      if (one.parent !== null) {
        addAround(one.parent);
      }
    }
    const lines = [...imported].map((name) => this.importLine(name)).sort();
    for (const one of all) {
      if (reached[one.at] !== 0) {
        lines.push(this.line(one));
      }
    }
    return hashOfText(`${ambient}\n${lines.join("\n")}`);
  }

  /**
   * Whether a call is on something a package made, such as the `app` in
   * `app.get("/", auth, (req, res) => ...)`. It is given functions and
   * passes its own values to them, never one of the others it was given.
   */
  isOnPackageObject({ startsAt }: WrittenCall): boolean {
    return (
      startsAt.length > 0 && startsAt.every((one) => this.isFromPackage(one))
    );
  }

  /** Whether a local name is something a package made, by its type or by the call that makes it. */
  isFromPackage(name: Name): boolean {
    const known = this.fromPackage.get(name);
    if (known !== undefined) {
      return known;
    }
    // For a name made from itself, which nothing below would end.
    this.fromPackage.set(name, false);
    const found = name.imported === null && this.isMadeByPackage(name);
    this.fromPackage.set(name, found);
    return found;
  }

  private isMadeByPackage(name: Name): boolean {
    const comesFromPackage = (used: Name): boolean =>
      used.imported === null
        ? this.isFromPackage(used)
        : !used.imported.specifier.startsWith(".") &&
          this.leadsTo(used.imported.specifier).length === 0;
    if (name.madeFrom.length === 0) {
      const passedTo = name.parameterOf?.place.calls;
      return (
        name.typedBy.length === 0 &&
        passedTo !== undefined &&
        passedTo !== null &&
        this.isOnPackageObject(passedTo.call)
      );
    }
    // A generic of theirs filled with something of ours can return ours.
    const [statement, ...others] = name.declaredBy;
    const uses = name.isParameter ? name.typedBy : (statement?.uses ?? []);
    return (
      others.length === 0 &&
      name.madeFrom.every(comesFromPackage) &&
      uses.every((one) => one.name.isMember || comesFromPackage(one.name))
    );
  }

  private whatDecides(statement: Statement): Deciding {
    const known = this.deciding.get(statement);
    if (known !== undefined) {
      return known;
    }
    const found = this.leadingFrom(statement.uses);
    this.deciding.set(statement, found);
    return found;
  }

  /** For a statement around an included one. Its text says enough about the values in it. */
  private whatDecidesTypesIn(statement: Statement): Deciding {
    const known = this.decidingTypes.get(statement);
    if (known !== undefined) {
      return known;
    }
    const { statements, imported } = this.leadingFrom(
      statement.uses.filter(({ isType }) => isType),
    );
    const found = {
      statements,
      imported: [
        ...imported,
        ...statement.uses.flatMap(({ name }) =>
          name.imported === null ? [] : [name],
        ),
      ],
    };
    this.decidingTypes.set(statement, found);
    return found;
  }

  private leadingFrom(uses: readonly Use[]): Deciding {
    const statements = new Set<Statement>();
    const imported = new Set<Name>();
    const include = (more: Iterable<Statement>): void => {
      for (const one of more) {
        statements.add(one);
      }
    };
    for (const { name, isCalled } of uses) {
      if (name.imported !== null) {
        imported.add(name);
      }
      include(this.whatMakes(name));
      const writes = writesTo(name);
      if (writes.size > 0 && !this.isFromPackage(name)) {
        include(writes);
        // Where it is read decides which of its writes count.
        if (!name.isMember) {
          include(name.uses.map(({ statement }) => statement));
        }
      }
      if (isCalled) {
        for (const { body } of name.functions) {
          include(withNested(body));
        }
        for (const { members } of name.classes) {
          include(withNested(members));
        }
      }
    }
    return { statements: [...statements], imported: [...imported] };
  }

  private whatMakes(name: Name): Iterable<Statement> {
    if (name.imported !== null) {
      return [];
    }
    return name.isParameter ? this.whatFills(name) : declarationsOf(name);
  }

  /** Where the file calls a parameter's function or passes it on, which decides what the parameter is. */
  private whatFills({ parameterOf }: Name): Statement[] {
    if (parameterOf === null) {
      return [];
    }
    const { names, place } = parameterOf;
    const places: readonly Place[] =
      names.length === 0 ? [place] : names.flatMap(({ uses }) => uses);
    return places.flatMap(({ statement, calls }) =>
      // Express passes a handler the same things on every path, so what
      // made `app` counts and the text of `app.get("/", show)` doesn't.
      calls?.within === "arguments" && this.isOnPackageObject(calls.call)
        ? calls.call.startsAt.flatMap(({ declaredBy }) => [...declaredBy])
        : [statement],
    );
  }

  private line(statement: Statement): string {
    const known = this.lines.get(statement);
    if (known !== undefined) {
      return known;
    }
    const line = `${statement.depth} ${statement.part}: ${statement.text()}`;
    this.lines.set(statement, line);
    return line;
  }

  /** How a name is imported, and from where. */
  private importLine({ imported }: Name): string {
    return imported === null
      ? ""
      : `${imported.written} ${this.module(imported.specifier)}`;
  }

  /** A module and the files it leads to, measured from this one's folder so that two checkouts agree. */
  private module(specifier: string): string {
    const known = this.modules.get(specifier);
    if (known !== undefined) {
      return known;
    }
    const files = this.leadsTo(specifier).map((one) =>
      path.relative(this.directory, one),
    );
    const found = [specifier, ...files].join(" ");
    this.modules.set(specifier, found);
    return found;
  }
}

/** A key in an object is found through the name the object has, so only a class member counts here. */
function declarationsOf(name: Name): Iterable<Statement> {
  return name.isMember
    ? [...name.declaredBy].filter(({ part }) => part === "member")
    : name.declaredBy;
}

/** The statements that write to a value, under this name or another one it has. */
function writesTo(name: Name): ReadonlySet<Statement> {
  if (name.aliases.length === 0) {
    return name.writtenBy;
  }

  const names = new Set([name]);
  // A set goes on to what is added to it on the way.
  for (const { aliases } of names) {
    for (const alias of aliases) {
      names.add(alias);
    }
  }
  return new Set([...names].flatMap(({ writtenBy }) => [...writtenBy]));
}

function withNested(statements: readonly Statement[]): Statement[] {
  return statements.flatMap((one) => [one, ...withNested(one.children)]);
}

export function hashOfText(text: string): string {
  return createHash("sha256")
    .update(text)
    .digest()
    .subarray(0, 8)
    .toString("base64url");
}
