/**
 * Random programs that write a few names over and over, and what each read
 * in one of them gets when the language itself runs it.
 *
 * Every write stores the number of the line it is on, and every read is
 * passed to `see`, `look` or `d` with its own line. Running a program many
 * times then shows which writes each read got, without any of suss having
 * looked at the code.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** One way to write a statement, or several. */
export interface Maker {
  readonly weight: number;
  readonly write: (program: NameProgram) => void;
  readonly fits?: (program: NameProgram) => boolean;
  /** Has nothing inside it, so it still fits once a program is long enough. */
  readonly small?: boolean;
}

/** What the writer of the programs needs to know about a language. */
export interface NameLanguage {
  readonly extension: string;
  readonly indent: string;
  readonly makers: readonly Maker[];
  /** Writes the program around its statements: the first write of each name, and a read of each at the end. */
  readonly frame: (program: NameProgram) => void;
  /** Programs with syntax that the random ones don't use. */
  readonly fixed: readonly string[];
  /** The program that runs a folder of the others, and prints the lines each read got. */
  readonly runner: string;
  readonly command: string;
}

export class NameProgram {
  readonly lines: string[] = [];
  names: string[] = [];
  functions: string[] = [];
  canReturn = false;
  /** Whether the code here is in a handler, which can start its block again. */
  canRetry = false;
  inFunctions = 0;
  readonly atModule: boolean;

  private loops = 0;
  private indent = 0;
  private depth = 0;
  private made = 0;
  private left: number;
  private state: number;

  constructor(
    seed: number,
    private readonly language: NameLanguage,
  ) {
    this.state = Math.imul(seed + 1, 0x9e3779b1) >>> 0;
    this.left = 8 + this.below(22);
    this.atModule = this.chance(0.4);
  }

  private next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(this.state ^ (this.state >>> 15), this.state | 1);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  }

  chance(part: number): boolean {
    return this.next() < part;
  }

  below(count: number): number {
    return Math.floor(this.next() * count);
  }

  pick<T>(list: readonly T[]): T {
    return list[this.below(list.length)] as T;
  }

  name(): string {
    return this.pick(this.names);
  }

  /** Two different names, for a pattern that writes both. */
  two(): [string, string] {
    const first = this.name();
    const others = this.names.filter((one) => one !== first);
    return [first, others.length === 0 ? first : this.pick(others)];
  }

  fresh(start: string): string {
    this.made += 1;
    return `${start}${this.made}`;
  }

  /** Adds a line, which can say its own number, and returns that number. */
  line(text: string | ((here: number) => string)): number {
    const here = this.lines.length + 1;
    const said = typeof text === "string" ? text : text(here);
    this.lines.push(`${this.language.indent.repeat(this.indent)}${said}`);
    return here;
  }

  deeper(work: () => void): void {
    this.indent += 1;
    work();
    this.indent -= 1;
  }

  /** The statements of a block. Names and functions made in it end with it. */
  block(first?: () => void): void {
    const { names, functions } = this;
    this.names = [...names];
    this.functions = [...functions];
    this.depth += 1;
    this.deeper(() => {
      first?.();
      this.statements(1 + this.below(3));
    });
    this.depth -= 1;
    this.names = names;
    this.functions = functions;
  }

  loop(work: () => void): void {
    this.loops += 1;
    work();
    this.loops -= 1;
  }

  inLoop(): boolean {
    return this.loops > 0;
  }

  /** The inside of a function, where nothing can leave a loop around it. */
  body(canReturn: boolean, work: () => void): void {
    const { loops, canReturn: before, canRetry } = this;
    this.loops = 0;
    this.canReturn = canReturn;
    this.canRetry = false;
    this.inFunctions += 1;
    work();
    this.inFunctions -= 1;
    this.loops = loops;
    this.canReturn = before;
    this.canRetry = canRetry;
  }

  handler(work: () => void): void {
    const { canRetry } = this;
    this.canRetry = true;
    work();
    this.canRetry = canRetry;
  }

  statements(count: number): void {
    for (let i = 0; i < count; i++) {
      this.statement();
    }
  }

  private statement(): void {
    this.left -= 1;
    const isSmall = this.left <= 0 || this.depth > 5;
    const fitting = this.language.makers.filter(
      (one) => (!isSmall || one.small === true) && (one.fits?.(this) ?? true),
    );
    const total = fitting.reduce((sum, one) => sum + one.weight, 0);
    let at = this.next() * total;
    const maker = fitting.find((one) => {
      at -= one.weight;
      return at < 0;
    });
    (maker ?? (fitting[0] as Maker)).write(this);
  }
}

export function randomNameProgram(
  seed: number,
  language: NameLanguage,
): string {
  const program = new NameProgram(seed, language);
  language.frame(program);
  return `${program.lines.join("\n")}\n`;
}

/** The lines each read got its value from, by the read's line and name. A 0 is a value no line wrote. */
export type LinesSeen = ReadonlyMap<string, ReadonlySet<number>>;

/** What a runner prints. */
interface Ran {
  readonly seen: Record<string, Record<string, number[]>>;
  /** What stopped a program that isn't one of its own errors, with how often and where first. */
  readonly strange: Record<string, readonly [number, string]>;
}

/** Whether an interpreter is there and ends the probe well. */
export function canRun(command: string, probe: readonly string[]): boolean {
  return spawnSync(command, probe, { stdio: "ignore" }).status === 0;
}

/** Runs each program `runs` times, and gives what its reads got, in the order of the programs. */
export function linesSeenIn(
  sources: readonly string[],
  runs: number,
  { extension, runner, command }: NameLanguage,
): { seen: LinesSeen[]; strange: Ran["strange"] } {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "suss-name-values-"));
  const fileOf = (i: number): string => `p${i}.${extension}`;
  try {
    sources.forEach((source, i) =>
      fs.writeFileSync(path.join(folder, fileOf(i)), source),
    );
    const started = path.join(folder, `runner.${extension}`);
    fs.writeFileSync(started, runner);
    const run = spawnSync(command, [started, folder, String(runs)], {
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
    });
    if (run.status !== 0) {
      throw new Error(
        `${command} could not run the programs: ${run.error?.message ?? run.stderr}`,
      );
    }
    // Ruby prints the code of a program that it can't compile before this.
    const printed = run.stdout.trimEnd().split("\n").at(-1) ?? "";
    const { seen, strange } = JSON.parse(printed) as Ran;
    return {
      seen: sources.map(
        (_, i) =>
          new Map(
            Object.entries(seen[fileOf(i)] ?? {}).map(([read, lines]) => [
              read,
              new Set(lines),
            ]),
          ),
      ),
      strange,
    };
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}
