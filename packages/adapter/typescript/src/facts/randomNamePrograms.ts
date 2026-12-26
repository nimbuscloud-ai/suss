/**
 * Random JavaScript programs for the tests, and what each read in one of
 * them gets when the program runs.
 *
 * Every write stores the number of the line it is on, and every read is
 * passed to `see` or `d` with its own line. Running a program many times
 * then shows which writes each read got, without any of the code under
 * test having looked at it.
 */

/** One way to write a statement, or several. */
interface Maker {
  readonly weight: number;
  readonly write: (program: Program) => void;
  readonly fits?: (program: Program) => boolean;
  /** Has nothing inside it, so it still fits once a program is long enough. */
  readonly small?: boolean;
}

interface Loop {
  readonly label: string | null;
  /** A labelled block or a `switch`, which `break` leaves and `continue` doesn't go back to. */
  readonly onlyLeft: boolean;
}

/** Numbers that come out the same for the same seed. */
class Random {
  constructor(private state: number) {}

  next(): number {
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
}

class Program {
  readonly lines: string[] = [];
  readonly random: Random;
  names: string[] = [];
  functions: string[] = [];
  loops: Loop[] = [];
  canReturn = false;
  parameter: string | null = null;
  private depth = 0;
  private made = 0;
  private left: number;

  constructor(seed: number) {
    this.random = new Random(Math.imul(seed + 1, 0x9e3779b1) >>> 0);
    this.left = 8 + this.random.below(22);
  }

  chance(part: number): boolean {
    return this.random.chance(part);
  }

  name(): string {
    return this.random.pick(this.names);
  }

  /** Two different names, for a pattern that writes both. */
  two(): [string, string] {
    const first = this.name();
    const others = this.names.filter((one) => one !== first);
    return [first, others.length === 0 ? first : this.random.pick(others)];
  }

  fresh(start: string): string {
    this.made += 1;
    return `${start}${this.made}`;
  }

  /** Adds a line, which can say its own number, and returns that number. */
  line(text: string | ((here: number) => string)): number {
    const here = this.lines.length + 1;
    this.lines.push(typeof text === "string" ? text : text(here));
    return here;
  }

  /** The statements of a block. Names and functions made in it end with it. */
  block(first?: () => void): void {
    const { names, functions } = this;
    this.names = [...names];
    this.functions = [...functions];
    this.depth += 1;
    first?.();
    this.statements(1 + this.random.below(3));
    this.depth -= 1;
    this.names = names;
    this.functions = functions;
  }

  loop(loop: Loop, work: () => void): void {
    const { loops } = this;
    this.loops = [...loops, loop];
    work();
    this.loops = loops;
  }

  /** The inside of a function, where nothing can leave a loop around it. */
  body(canReturn: boolean, work: () => void): void {
    const { loops, canReturn: before } = this;
    this.loops = [];
    this.canReturn = canReturn;
    work();
    this.loops = loops;
    this.canReturn = before;
  }

  statements(count: number): void {
    for (let i = 0; i < count; i++) {
      this.statement();
    }
  }

  private statement(): void {
    this.left -= 1;
    const isSmall = this.left <= 0 || this.depth > 5;
    const fitting = MAKERS.filter(
      (one) => (!isSmall || one.small === true) && (one.fits?.(this) ?? true),
    );
    const total = fitting.reduce((sum, one) => sum + one.weight, 0);
    let at = this.random.next() * total;
    const maker = fitting.find((one) => {
      at -= one.weight;
      return at < 0;
    });
    (maker ?? (fitting[0] as Maker)).write(this);
  }
}

// ---------------------------------------------------------------------------
// The statements
// ---------------------------------------------------------------------------

const see = (name: string) => (here: number) =>
  `see(${here}, "${name}", ${name});`;

function closed(program: Program, end = "}", first?: () => void): void {
  program.block(first);
  program.line(end);
}

const LOOPS: readonly ((program: Program) => void)[] = [
  (p) => {
    p.line("while (t()) {");
    closed(p);
  },
  (p) => {
    const name = p.name();
    p.line((here) => `while ((${name} = v(${here})) && t()) {`);
    closed(p);
  },
  (p) => {
    p.line("while (true) {");
    closed(p, "}", () => p.line("if (out()) break;"));
  },
  (p) => {
    p.line("do {");
    closed(p, "} while (t());");
  },
  (p) => {
    const name = p.name();
    p.line("do {");
    p.block();
    p.line((here) => `} while ((${name} = v(${here})) && t());`);
  },
  (p) => counted(p, p.name(), ""),
  (p) => counted(p, p.fresh("i"), "let "),
  (p) => {
    const name = p.name();
    p.line((here) => `for (${name} of [v(${here}), v(${here})]) {`);
    closed(p);
  },
  (p) => {
    const name = p.fresh("i");
    p.line((here) => `for (let ${name} of [${here}, ${here}]) {`);
    closed(p, "}", () => p.names.push(name));
  },
  (p) => {
    const name = p.name();
    p.line((here) => `for (${name} in { ${here}: 1 }) {`);
    closed(p);
  },
  (p) => {
    const [one, other] = p.two();
    p.line((here) => `for ([${one}, ${other}] of [[${here}, ${here}]]) {`);
    closed(p);
  },
];

/** `for (x = 1; test; x -= 1)`, with each part on a line of its own. */
function counted(program: Program, name: string, declared: string): void {
  program.line("for (");
  program.line((here) => `${declared}${name} = v(${here});`);
  program.line("t();");
  program.line((here) => `${name} -= d(${here}, "${name}", ${name})`);
  program.line(") {");
  closed(program, "}", () => {
    if (declared !== "") {
      program.names.push(name);
    }
  });
}

function picked(program: Program): void {
  const { random } = program;
  const cases = 1 + random.below(3);
  const other = random.chance(0.6) ? random.below(cases + 1) : -1;
  program.line("switch (pick(4)) {");
  program.loop({ label: null, onlyLeft: true }, () => {
    for (let i = 0; i <= cases; i++) {
      const name = program.name();
      const writes = random.chance(0.2);
      program.line((here) =>
        i === other
          ? "default: {"
          : `case ${writes ? `((${name} = v(${here})), ${i})` : i}: {`,
      );
      closed(program);
      if (random.chance(0.6)) {
        program.line("break;");
      }
    }
  });
  program.line("}");
}

function guarded(program: Program): void {
  const catches = program.chance(0.8);
  program.line("try {");
  program.block();
  if (catches && program.chance(0.6)) {
    const name = program.fresh("e");
    const at = program.line(`} catch (${name}) {`);
    program.block(() => {
      program.line(`mark(${name}, ${at});`);
      program.names.push(name);
    });
  } else if (catches) {
    program.line("} catch {");
    program.block();
  }
  if (!catches || program.chance(0.4)) {
    program.line("} finally {");
    program.block();
  }
  program.line("}");
}

/** A function's body, which at times starts with a name of its own. */
const inside = (program: Program, end: string): void =>
  program.body(true, () =>
    closed(program, end, () => {
      if (program.chance(0.3)) {
        const name = program.chance(0.4) ? program.name() : program.fresh("z");
        program.line((here) => `let ${name} = v(${here});`);
        program.names.push(name);
      }
    }),
  );

/** A parameter's default runs when the function does. */
const parameters = (program: Program): string =>
  program.chance(0.2)
    ? `${program.fresh("p")} = (${program.name()} = v(${program.lines.length + 1}))`
    : "";

const use = (program: Program, name: string): string =>
  program.chance(0.7) ? `${name}();` : `later(() => ${name}());`;

const maybe = (program: Program): string =>
  program.chance(0.75) ? "if (t()) " : "";

const FUNCTIONS: readonly Maker[] = [
  {
    weight: 5,
    write: (p) => {
      const name = p.fresh("f");
      p.line(`const ${name} = (${parameters(p)}) => {`);
      inside(p, "};");
      p.functions.push(name);
    },
  },
  {
    weight: 5,
    write: (p) => {
      const name = p.fresh("f");
      if (p.chance(0.5)) {
        p.line(use(p, name));
        p.statements(1);
      }
      p.line(`function ${name}(${parameters(p)}) {`);
      inside(p, "}");
      p.functions.push(name);
    },
  },
  ...["(() => {|})();", "twice(() => {|});", "later(function () {|});"].map(
    (both): Maker => ({
      weight: 2,
      write: (p) => {
        const [start = "", end = ""] = both.split("|");
        p.line(start);
        inside(p, end);
      },
    }),
  ),
  {
    weight: 2,
    write: (p) => {
      const name = p.fresh("o");
      const key = p.name();
      p.line(`const ${name} = {`);
      p.line((here) => `[(${key} = v(${here}))]() {},`);
      p.line("run() {");
      inside(p, "},");
      p.line("get got() {");
      inside(p, "},");
      p.line("};");
      p.functions.push(`${name}.run`, `(() => ${name}.got)`);
    },
  },
  {
    weight: 2,
    write: (p) => {
      const name = p.fresh("C");
      const own = p.name();
      p.line(`class ${name} {`);
      p.line((here) => `own = (${own} = v(${here}));`);
      p.line("constructor() {");
      inside(p, "}");
      p.line("run() {");
      inside(p, "}");
      p.line("}");
      p.functions.push(`(() => new ${name}())`, `new ${name}().run`);
    },
  },
  {
    weight: 1,
    write: (p) => {
      const name = p.name();
      p.line(`class ${p.fresh("S")} {`);
      p.line((here) => `static own = (${name} = v(${here}));`);
      p.line("static {");
      p.body(false, () => closed(p));
      p.line("}");
    },
  },
];

const EXITS: readonly Maker[] = [
  {
    weight: 4,
    small: true,
    fits: (p) => p.loops.some((one) => !one.onlyLeft || one.label === null),
    write: (p) => p.line(`${maybe(p)}break;`),
  },
  {
    weight: 4,
    small: true,
    fits: (p) => p.loops.some((one) => !one.onlyLeft),
    write: (p) => p.line(`${maybe(p)}continue;`),
  },
  {
    weight: 4,
    small: true,
    fits: (p) => p.loops.some((one) => one.label !== null),
    write: (p) => {
      const labelled = p.loops.filter((one) => one.label !== null);
      const { label, onlyLeft } = p.random.pick(labelled);
      const how = onlyLeft || p.chance(0.5) ? "break" : "continue";
      p.line(`${maybe(p)}${how} ${label};`);
    },
  },
  {
    weight: 2,
    small: true,
    fits: (p) => p.canReturn,
    write: (p) => p.line(`${maybe(p)}return;`),
  },
  {
    weight: 2,
    small: true,
    write: (p) => p.line(`${maybe(p)}throw new Boom();`),
  },
];

const WRITES: readonly Maker[] = [
  {
    weight: 14,
    small: true,
    write: (p) => {
      const name = p.name();
      p.line((here) => `${name} = v(${here});`);
    },
  },
  {
    weight: 5,
    small: true,
    write: (p) => {
      const name = p.name();
      p.line((here) => `${name} -= d(${here}, "${name}", ${name});`);
    },
  },
  {
    weight: 2,
    small: true,
    write: (p) => {
      // On a parameter this fills in a default, which the facts don't
      // take for a write.
      const name = p.random.pick(p.names.filter((one) => one !== p.parameter));
      const operator = p.random.pick(["||=", "&&=", "??="]);
      p.line((here) => `${name} ${operator} v(${here});`);
    },
  },
  {
    weight: 2,
    small: true,
    write: (p) => {
      const [one, other] = p.two();
      p.line((here) =>
        p.random.pick([
          `[${one}, ${other}] = [v(${here}), v(${here})];`,
          `({ a: ${one}, b: ${other} = v(${here}) } = { a: v(${here}) });`,
          `({ ${one} } = { ${one}: v(${here}) });`,
          `${one} = ${other} = v(${here});`,
        ]),
      );
    },
  },
  {
    weight: 1,
    small: true,
    write: (p) => {
      const name = p.name();
      p.line("both(");
      p.line((here) => `see(${here}, "${name}", ${name}),`);
      p.line((here) => `(${name} = v(${here})),`);
      p.line((here) => `look(${here}, { ${name} }),`);
      p.line(");");
    },
  },
  {
    weight: 2,
    small: true,
    write: (p) => {
      p.line("t()");
      p.line((here) => `? (${p.name()} = v(${here}))`);
      p.line((here) => `: (${p.name()} = v(${here}));`);
    },
  },
  {
    weight: 2,
    small: true,
    write: (p) => {
      p.line(p.random.pick(["t() &&", "t() ||", "none() ??"]));
      p.line((here) => `(${p.name()} = v(${here}));`);
    },
  },
  {
    weight: 1,
    small: true,
    write: (p) => {
      p.line("none()?.(");
      p.line((here) => `(${p.name()} = v(${here})),`);
      p.line(");");
    },
  },
];

const MAKERS: readonly Maker[] = [
  ...WRITES,
  ...EXITS,
  ...FUNCTIONS,
  { weight: 16, small: true, write: (p) => p.line(see(p.name())) },
  {
    weight: 1,
    small: true,
    fits: (p) => p.functions.length > 0,
    write: (p) => p.line("flush();"),
  },
  {
    weight: 9,
    small: true,
    fits: (p) => p.functions.length > 0,
    write: (p) => p.line(use(p, p.random.pick(p.functions))),
  },
  {
    weight: 6,
    write: (p) => {
      p.line("if (t()) {");
      closed(p);
    },
  },
  {
    weight: 6,
    write: (p) => {
      p.line("if (t()) {");
      p.block();
      if (p.chance(0.3)) {
        const name = p.name();
        p.line((here) => `} else if ((${name} = v(${here})) && t()) {`);
        p.block();
      }
      p.line("} else {");
      closed(p);
    },
  },
  {
    weight: 9,
    write: (p) =>
      p.loop({ label: null, onlyLeft: false }, () => p.random.pick(LOOPS)(p)),
  },
  {
    weight: 3,
    write: (p) => {
      const label = p.fresh("L");
      p.line(`${label}:`);
      p.loop({ label, onlyLeft: false }, () => p.random.pick(LOOPS)(p));
    },
  },
  {
    weight: 2,
    write: (p) => {
      const label = p.fresh("L");
      p.line(`${label}: {`);
      p.loop({ label, onlyLeft: true }, () => closed(p));
    },
  },
  {
    weight: 2,
    write: (p) => {
      const name = p.name();
      p.line("{");
      closed(p, "}", () => p.line((here) => `let ${name} = v(${here});`));
    },
  },
  { weight: 4, write: picked },
  { weight: 9, write: guarded },
];

/** The source of one program, a module of its own. */
export function randomNameProgram(seed: number): string {
  const program = new Program(seed);
  const names = ["a", "b", "c"].slice(0, 2 + program.random.below(2));
  const isInFunction = program.chance(0.6);
  if (isInFunction) {
    program.parameter = program.chance(0.6) ? "a" : null;
    program.line(`function main(${program.parameter ?? ""}) {`);
  }
  for (const name of names.filter((one) => one !== program.parameter)) {
    const hasValue = program.chance(0.8);
    program.line((here) => `let ${name}${hasValue ? ` = v(${here})` : ""};`);
  }
  program.names.push(...names);
  program.canReturn = isInFunction;
  program.statements(5 + program.random.below(5));
  names.forEach((name) => program.line(see(name)));
  if (isInFunction) {
    program.line("}");
    program.line("main(start());");
  }
  // Without this the checker takes a name in every file for the same one.
  program.line(MODULE);
  return program.lines.join("\n");
}

const MODULE = "export {};";

// ---------------------------------------------------------------------------
// Running one
// ---------------------------------------------------------------------------

/** What a program throws. As a value it is the line of the `catch` that took it. */
class Boom extends Error {
  at = 0;

  override valueOf(): number {
    return this.at;
  }
}

/** The lines each read got its value from, by the read's line and name. A 0 is a name nothing has written yet. */
export type LinesSeen = ReadonlyMap<string, ReadonlySet<number>>;

export function linesSeen(source: string, runs: number): LinesSeen {
  const seen = new Map<string, Set<number>>();
  runMany(source, runs, seen);
  return seen;
}

/** What a caller gives a program in place of some of its functions, or besides them. */
type Replaced = (functions: World["functions"]) => Record<string, unknown>;

export function runMany(
  source: string,
  runs: number,
  seen: Map<string, Set<number>> = new Map(),
  replaced: Replaced = () => ({}),
): void {
  for (let i = 0; i < runs; i++) {
    const world = new World(new Random(i), i % 2 === 0 ? 0 : 0.08, seen);
    const functions = { ...world.functions, ...replaced(world.functions) };
    const run = new Function(
      ...Object.keys(functions),
      source.replace(MODULE, ""),
    );
    world.stoppedByThrow(() => run(...Object.values(functions)));
    for (let round = 0; round < 3; round++) {
      world.flush((work) => world.stoppedByThrow(work));
    }
  }
}

/** The functions a program calls, for one run. */
class World {
  /** What a run has left before every test turns false. */
  private fuel = 120;
  private queue: (() => void)[] = [];

  constructor(
    private readonly random: Random,
    private readonly throwing: number,
    private readonly seen: Map<string, Set<number>>,
  ) {}

  readonly functions = {
    v: (line: number) => {
      this.mayThrow();
      return line;
    },
    see: (line: number, name: string, value: unknown) => {
      this.note(line, name, value);
      this.mayThrow();
    },
    look: (line: number, all: Record<string, unknown>) =>
      Object.entries(all).forEach(([name, value]) =>
        this.note(line, name, value),
      ),
    // What this returns makes `x -= d(...)` leave its own line in `x`.
    d: (line: number, name: string, value: unknown) => {
      this.note(line, name, value);
      return Number(value) - line;
    },
    both: () => {},
    t: () => this.burn() && this.random.chance(0.5),
    out: () => !this.burn() || this.random.chance(0.4),
    pick: (count: number) => this.random.below(count),
    none: () => (this.random.chance(0.5) ? undefined : () => {}),
    twice: (work: () => void) => {
      for (let i = this.random.below(3); i > 0; i--) {
        work();
      }
    },
    start: () => this.random.pick([0, null, undefined]),
    mark: (error: unknown, line: number) => {
      if (error instanceof Boom) {
        error.at = line;
      }
    },
    later: (work: () => void) => this.queue.push(work),
    flush: () => this.flush((work) => work()),
    Boom,
  };

  flush(run: (work: () => void) => void): void {
    const ready = this.queue;
    this.queue = [];
    ready.forEach(run);
  }

  /** A program may read a name before its `let`, and calls itself too deep at times. */
  stoppedByThrow(work: () => void): void {
    try {
      work();
    } catch (error) {
      const isExpected =
        error instanceof Boom ||
        error instanceof ReferenceError ||
        error instanceof RangeError;
      if (!isExpected) {
        throw error;
      }
    }
  }

  private burn(): boolean {
    this.fuel -= 1;
    return this.fuel > 0;
  }

  private mayThrow(): void {
    if (this.random.chance(this.throwing)) {
      throw new Boom();
    }
  }

  private note(line: number, name: string, value: unknown): void {
    const from = Number(value ?? 0);
    // `x -= 1` on a name without a value, or an error of the language's
    // own, doesn't say which line wrote it.
    if (Number.isNaN(from)) {
      return;
    }
    const key = `${line} ${name}`;
    this.seen.set(key, (this.seen.get(key) ?? new Set()).add(from));
  }
}
