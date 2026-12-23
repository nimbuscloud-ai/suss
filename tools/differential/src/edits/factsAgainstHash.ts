/**
 * factsAgainstHash.ts: whether the cache notices an edit that changes the
 * facts about what a file does with one of its imports.
 *
 * suss finds callers from facts, and the cache compares a hash of the
 * statements. When a rule starts to use a fact that no hash covers, a
 * cached run gives a wrong answer and nothing else notices. A fact is
 * compared here as soon as a file states it, whether or not a rule uses
 * it yet.
 */

import { Project, type SourceFile, ts } from "ts-morph";

import {
  callersChangedBy,
  factsStatedIn,
  type StoredCallers,
  storedCallersOf,
} from "@suss/adapter-typescript";

import { EDIT_PROGRAMS, type EditProgram } from "./editPrograms.js";
import { type FactsFromImport, factsFromImport } from "./factsFromImport.js";
import {
  type AppliedEdit,
  type EditDraw,
  editPicked,
  type Files,
} from "./statementEdits.js";

/** One import of an edited file, and which of the two the edit changed. */
export interface ComparedImport {
  /** The file imported, or the edited file itself for its own functions. */
  readonly target: string;
  readonly factsChanged: boolean;
  /** Whether the cache reads results about the target's callers again. */
  readonly isNoticed: boolean;
  /** The facts that only one of the two versions states. */
  readonly difference: string;
}

/** An edit that changed the facts for a file, and that the cache doesn't notice. */
export interface MissedChange {
  readonly draw: EditDraw;
  readonly program: string;
  readonly edit: AppliedEdit;
  readonly target: string;
  readonly difference: string;
}

export interface FactRuns {
  /** How many imports the edits changed the facts for. */
  readonly changed: number;
  readonly missed: readonly MissedChange[];
}

/** The facts about each file that one file imports. */
interface FileRead {
  readonly imports: ReadonlySet<string>;
  factsFor(target: string): FactsFromImport;
}

/** A project in memory whose files can be replaced and put back. */
export class ComparedProject {
  private readonly project = new Project({
    useInMemoryFileSystem: true,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      lib: ["lib.es2022.d.ts"],
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      jsx: ts.JsxEmit.Preserve,
      experimentalDecorators: true,
      strict: true,
      types: [],
    },
  });
  private readonly read = new Map<string, FileRead>();
  private readonly stored: StoredCallers;

  constructor(private readonly files: Files) {
    for (const [name, text] of Object.entries(files)) {
      if (/\.tsx?$/.test(name) && text !== null) {
        this.project.createSourceFile(`/${name}`, text);
      }
    }
    this.stored = storedCallersOf(this.project);
  }

  /**
   * What changes for each import of `file` when its text becomes `after`,
   * or nothing when TypeScript can't make sense of that text. The project
   * is left as it was.
   */
  compare(file: string, after: string): ComparedImport[] {
    const before = this.read.get(file) ?? this.reading(this.replace(file));
    this.read.set(file, before);
    const edited = this.replace(file, after);
    const compared = makesSense(edited) ? this.compared(edited, before) : [];
    this.replace(file);
    return compared;
  }

  private compared(edited: SourceFile, before: FileRead): ComparedImport[] {
    const now = this.reading(edited);
    const noticed = callersChangedBy(
      this.project,
      this.stored,
      edited.getFilePath(),
    );
    return [...new Set([...before.imports, ...now.imports])].map((target) => {
      const was = before.factsFor(target);
      const is = now.factsFor(target);
      return {
        target: target.slice(1),
        factsChanged: was.compared !== is.compared,
        isNoticed: noticed.has(target),
        difference: differenceOf(was, is),
      };
    });
  }

  private replace(file: string, text = this.files[file] ?? ""): SourceFile {
    return this.project.createSourceFile(`/${file}`, text, { overwrite: true });
  }

  private reading(sourceFile: SourceFile): FileRead {
    const filePath: string = sourceFile.getFilePath();
    const imports = new Set([
      filePath,
      ...(storedCallersOf(this.project).get(filePath)?.imports ?? []),
    ]);
    const stated = {
      filePath,
      text: sourceFile.getFullText(),
      imports,
      facts: factsStatedIn(sourceFile),
    };
    const known = new Map<string, FactsFromImport>();
    return {
      imports,
      factsFor: (target) => {
        const found = known.get(target) ?? factsFromImport(stated, target);
        known.set(target, found);
        return found;
      },
    };
  }
}

/** Make each edit drawn in its program, and compare what it does to the facts with what the cache notices. */
export function runFactEdits(draws: readonly EditDraw[]): FactRuns {
  const opened = new Map<EditProgram, ComparedProject>();
  const missed: MissedChange[] = [];
  let changed = 0;
  for (const draw of draws) {
    const program = EDIT_PROGRAMS[
      draw.program % EDIT_PROGRAMS.length
    ] as EditProgram;
    const edit = editPicked(program.files, draw);
    const after = edit?.after[edit.file] ?? null;
    if (edit === null || after === null) {
      continue;
    }

    const project = opened.get(program) ?? new ComparedProject(program.files);
    opened.set(program, project);
    for (const one of project.compare(edit.file, after)) {
      const { target, factsChanged, isNoticed, difference } = one;
      changed += factsChanged ? 1 : 0;
      if (factsChanged && !isNoticed) {
        missed.push({ draw, program: program.name, edit, target, difference });
      }
    }
  }
  return { changed, missed };
}

/** TypeScript's messages about grammar have the numbers up to here. */
const LAST_ABOUT_GRAMMAR = 1999;
/** What it says about a name declared twice. */
const DECLARED_TWICE = new Set([2300, 2440, 2451]);

/**
 * Whether the text parses and each name means one thing. The facts and
 * the hash read what is left of a broken statement in ways of their own,
 * and each picks another one of two imports with the same name.
 */
function makesSense(sourceFile: SourceFile): boolean {
  const program = sourceFile.getProject().getProgram().compilerObject;
  const node = sourceFile.compilerNode;
  return (
    program.getSyntacticDiagnostics(node).length === 0 &&
    program
      .getSemanticDiagnostics(node)
      .every(
        ({ code }) => code > LAST_ABOUT_GRAMMAR && !DECLARED_TWICE.has(code),
      )
  );
}

/** One line for each missed change, then the edit and the facts that differ. */
export function describeMissed(one: MissedChange): string {
  const { draw, edit } = one;
  return [
    `${one.program}, ${edit.file}: ${edit.kind}, for ${one.target}`,
    `draw ${JSON.stringify(draw)}`,
    edit.touched,
    one.difference,
  ].join("\n");
}

function differenceOf(before: FactsFromImport, after: FactsFromImport): string {
  const only = (mine: FactsFromImport, other: FactsFromImport): string[] =>
    mine.readable.filter((line) => !other.readable.includes(line));
  const lines = [
    ...only(before, after).map((line) => `- ${line}`),
    ...only(after, before).map((line) => `+ ${line}`),
  ];
  return lines.length > 0
    ? lines.join("\n")
    : "The same facts, about other nodes with the same text.";
}
