/**
 * The random programs in Python: a table of statements, and the program
 * that runs them. The runner is a string so that this package stays
 * TypeScript only.
 */

import { DEFAULT_PYTHON } from "../python/pythonObserve.js";

import type { Maker, NameLanguage, NameProgram } from "./nameProgram.js";

const see = (name: string) => (here: number) =>
  `see(${here}, "${name}", ${name})`;

const maybe = (program: NameProgram, exit: string): string =>
  program.chance(0.75) ? `if t(): ${exit}` : exit;

/** `else` runs once the test ends the loop, and not after a `break`. */
function otherwise(program: NameProgram): void {
  if (program.chance(0.3)) {
    program.line("else:");
    program.block();
  }
}

/** A loop with its body inside it, and its `else` outside it. */
function looped(
  program: NameProgram,
  header: string | ((here: number) => string),
  first?: () => void,
): void {
  program.line(header);
  program.loop(() => program.block(first));
  otherwise(program);
}

const LOOPS: readonly ((program: NameProgram) => void)[] = [
  (p) => looped(p, "while t():"),
  (p) => {
    const name = p.name();
    looped(p, (here) => `while (${name} := v(${here})) and t():`);
  },
  (p) => looped(p, "while True:", () => p.line("if out(): break")),
  (p) => {
    const name = p.name();
    looped(p, (here) => `for ${name} in items(${here}):`);
  },
  (p) => {
    const [one, other] = p.two();
    looped(p, (here) => `for ${one}, ${other} in [(${here}, ${here})]:`);
  },
  (p) => looped(p, "for _ in rng():"),
];

function guarded(program: NameProgram): void {
  const catches = program.chance(0.8);
  program.line("try:");
  program.block();
  if (catches) {
    for (let i = 1 + program.below(2); i > 0; i--) {
      handled(program, i === 1);
    }
    if (program.chance(0.3)) {
      program.line("else:");
      program.block();
    }
  }
  if (!catches || program.chance(0.4)) {
    program.line("finally:");
    program.block();
  }
}

/** One `except`. Only the last of them can take every error, or Python refuses the file. */
function handled(program: NameProgram, isLast: boolean): void {
  const error = isLast ? program.pick(["Boom", "Boom", "Other"]) : "Other";
  if (!program.chance(0.5)) {
    const takesAll = isLast && program.chance(0.3);
    program.line(takesAll ? "except:" : `except ${error}:`);
    program.block();
    return;
  }
  const name = program.fresh("e");
  const at = program.line(`except ${error} as ${name}:`);
  program.block(() => {
    program.line(`mark(${name}, ${at})`);
    addName(program, name);
  });
}

function matched(program: NameProgram): void {
  program.line("match subject():");
  program.deeper(() => {
    for (let i = 1 + program.below(3); i > 0; i--) {
      const name = program.name();
      const guard = program.chance(0.3) ? " if t()" : "";
      program.line((here) =>
        program.chance(0.5)
          ? `case Box(p${here}=${name})${guard}:`
          : `case ${i}${guard}:`,
      );
      program.block();
    }
    if (program.chance(0.6)) {
      program.line("case _:");
      program.block();
    }
  });
}

/**
 * The body of a function. A name it writes is its own unless it says
 * otherwise, so most of them say so for every name around them.
 */
function inside(program: NameProgram): void {
  const around = globals.get(program) ?? new Set<string>();
  const outer = [...new Set(program.names)];
  const own = program.chance(0.25) ? program.pick(outer) : null;
  const shared = outer.filter((name) => name !== own);
  const from = (word: string, names: readonly string[]): void => {
    if (names.length > 0) {
      program.line(`${word} ${names.join(", ")}`);
    }
  };
  globals.set(program, new Set([...around].filter((name) => name !== own)));
  program.body(true, () =>
    program.block(() => {
      from(
        "nonlocal",
        shared.filter((name) => !around.has(name)),
      );
      from(
        "global",
        shared.filter((name) => around.has(name)),
      );
      if (own !== null) {
        program.line((here) => `${own} = v(${here})`);
      }
    }),
  );
  globals.set(program, around);
}

/** The names that belong to the module here, which a function has to call `global`. */
const globals = new WeakMap<NameProgram, ReadonlySet<string>>();

/** Lets the code after this use a name that a handler made. */
function addName(program: NameProgram, name: string): void {
  program.names.push(name);
  if (program.atModule && program.inFunctions === 0) {
    globals.set(program, new Set([...(globals.get(program) ?? []), name]));
  }
}

/** A default runs where the function is defined, in the code around it. */
function parameters(program: NameProgram): string {
  if (!program.chance(0.25)) {
    return "";
  }
  const name = program.name();
  const here = program.lines.length + 1;
  return program.chance(0.5)
    ? `${program.fresh("p")}=(${name} := v(${here}))`
    : `${program.fresh("p")}=see(${here}, "${name}", ${name})`;
}

const use = (program: NameProgram, name: string): string =>
  program.chance(0.7) ? `${name}()` : `later(lambda: ${name}())`;

const small = (
  weight: number,
  write: (program: NameProgram) => void,
  fits?: (program: NameProgram) => boolean,
): Maker => ({
  weight,
  small: true,
  write,
  ...(fits === undefined ? {} : { fits }),
});

const hasFunction = (p: NameProgram): boolean => p.functions.length > 0;

const makers: readonly Maker[] = [
  small(14, (p) => {
    const name = p.name();
    p.line((here) => `${name} = v(${here})`);
  }),
  small(16, (p) => p.line(see(p.name()))),
  small(3, (p) => {
    const name = p.name();
    p.line((here) => `${name} -= d(${here}, "${name}", ${name})`);
  }),
  small(2, (p) => {
    const [one, other] = p.two();
    p.line((here) =>
      p.pick([
        `${one}, ${other} = v(${here}), v(${here})`,
        `${one} = ${other} = v(${here})`,
        `(${one}, [${other}, *_]) = v(${here}), [v(${here}), 0]`,
      ]),
    );
  }),
  small(1, (p) => {
    const name = p.name();
    p.line("both(");
    p.line((here) => `    see(${here}, "${name}", ${name}),`);
    p.line((here) => `    (${name} := v(${here})),`);
    p.line((here) => `    look(${here}, ${name}=${name}),`);
    p.line(")");
  }),
  small(2, (p) => {
    p.line((here) => `((${p.name()} := v(${here}))`);
    p.line("    if t()");
    p.line((here) => `    else (${p.name()} := v(${here})))`);
  }),
  small(2, (p) => {
    p.line(p.pick(["(t() and", "(t() or"]));
    p.line((here) => `    (${p.name()} := v(${here})))`);
  }),
  small(1, (p) => {
    const name = p.name();
    p.line((here) => `[(${name} := v(${here})) for _ in rng()]`);
  }),
  small(1, (p) => {
    const name = p.name();
    p.line(
      (here) => `[see(${here}, "${name}", ${name}) for _ in rng() if t()]`,
    );
  }),
  // The variable of a comprehension is another one than the name around it.
  small(2, (p) => {
    const name = p.name();
    const [open, close] = p.pick(["[]", "()"]);
    p.line(`any(${open}`);
    p.line((here) => `    see(${here}, "${name}", ${name})`);
    p.line((here) => `    for ${name} in items(${here})`);
    p.line(`${close})`);
  }),
  small(1, (p) => p.line("flush()"), hasFunction),
  small(9, (p) => p.line(use(p, p.pick(p.functions))), hasFunction),
  small(
    4,
    (p) => p.line(maybe(p, "break")),
    (p) => p.inLoop(),
  ),
  small(
    4,
    (p) => p.line(maybe(p, "continue")),
    (p) => p.inLoop(),
  ),
  small(
    2,
    (p) => p.line(maybe(p, "return")),
    (p) => p.canReturn,
  ),
  small(2, (p) => p.line(maybe(p, `raise ${p.pick(["Boom", "Other"])}()`))),
  {
    weight: 6,
    write: (p) => {
      p.line("if t():");
      p.block();
    },
  },
  {
    weight: 6,
    write: (p) => {
      p.line("if t():");
      p.block();
      for (let i = p.below(3); i > 0; i--) {
        const name = p.name();
        p.line((here) => `elif (${name} := v(${here})) and t():`);
        p.block();
      }
      p.line("else:");
      p.block();
    },
  },
  { weight: 11, write: (p) => p.pick(LOOPS)(p) },
  { weight: 9, write: guarded },
  { weight: 4, write: matched },
  {
    weight: 3,
    write: (p) => {
      p.line("with suppress(Boom):");
      p.block();
    },
  },
  {
    weight: 2,
    write: (p) => {
      const name = p.name();
      p.line((here) => `with give(${here}) as ${name}:`);
      p.block();
    },
  },
  {
    weight: 1,
    write: (p) => {
      const name = p.name();
      p.line("try:");
      p.block();
      const at = p.line(`except Boom as ${name}:`);
      p.block(() => p.line(`mark(${name}, ${at})`));
    },
  },
  {
    weight: 8,
    write: (p) => {
      const name = p.fresh("f");
      if (p.chance(0.2)) {
        p.line("@now");
      }
      p.line(`def ${name}(${parameters(p)}):`);
      inside(p);
      p.functions.push(name);
    },
  },
  small(2, (p) => {
    const read = p.name();
    const name = p.fresh("f");
    p.line((here) => `${name} = lambda: see(${here}, "${read}", ${read})`);
    p.functions.push(name);
  }),
  {
    weight: 2,
    write: (p) => {
      const name = p.fresh("C");
      p.line(`class ${name}:`);
      p.deeper(() => {
        p.line("def run(self):");
        inside(p);
      });
      p.functions.push(`${name}().run`);
    },
  },
];

function frame(program: NameProgram): void {
  const all = ["a", "b", "c"].slice(0, 2 + program.below(2));
  const { atModule } = program;
  const parameter = !atModule && program.chance(0.6);
  globals.set(program, new Set(atModule ? all : []));
  const work = (): void => {
    for (const name of parameter ? all.slice(1) : all) {
      program.line((here) => `${name} = v(${here})`);
    }
    program.names.push(...all);
    program.statements(5 + program.below(5));
    for (const name of all) {
      program.line(see(name));
    }
  };
  if (atModule) {
    work();
    return;
  }
  program.line(`def main(${parameter ? all[0] : ""}):`);
  program.canReturn = true;
  program.deeper(work);
  program.line(`main(${parameter ? "0" : ""})`);
}

// More than one `except*` can run, and the rest of the block doesn't.
const EXCEPT_GROUP = `def main():
    a = v(2)
    try:
        see(4, "a", a)
        a = v(5)
        if t(): raise ExceptionGroup("both", [Boom(), Other()])
    except* Boom:
        a = 8
    except* Other:
        look(10, a=a)
        if t(): a = 11
    see(12, "a", a)
main()
`;

const RUNNER = `
import json, os, sys, warnings, random as rnd
from contextlib import suppress, contextmanager

warnings.simplefilter("ignore")
folder, runs = sys.argv[1], int(sys.argv[2])
state = {"fuel": 0, "throwing": 0.0, "queue": [], "seen": {}, "random": None}

class Raised(Exception):
    at = 0
    def __sub__(self, other): return self.at - other
    def __bool__(self): return self.at != 0
class Boom(Raised): pass
class Other(Raised): pass

def risky():
    if state["random"].random() < state["throwing"]: raise Boom()
def log(line, name, value):
    at = value.at if isinstance(value, Raised) else value
    state["seen"].setdefault(f"{line} {name}", set()).add(at)
def v(line):
    risky()
    return line
def see(line, name, value):
    log(line, name, value)
    risky()
def look(line, **all):
    for name, value in all.items(): log(line, name, value)
def d(line, name, value):
    log(line, name, value)
    return (value.at if isinstance(value, Raised) else value) - line
def both(*_): pass
def t():
    state["fuel"] -= 1
    return state["fuel"] > 0 and state["random"].random() < 0.5
def out():
    state["fuel"] -= 1
    return state["fuel"] <= 0 or state["random"].random() < 0.4
def rng(): return range(state["random"].randrange(3))
def items(line): return [line] * state["random"].randrange(3)
def mark(error, line): error.at = line
def later(work): state["queue"].append(work)
def flush():
    ready, state["queue"] = state["queue"], []
    for work in ready: work()
def now(work):
    work()
    return work
class Box:
    def __getattr__(self, name):
        if name[0] == "p" and name[1:].isdigit() and state["random"].random() < 0.6: return int(name[1:])
        raise AttributeError(name)
def subject():
    kind = state["random"].randrange(5)
    return Box() if kind > 2 else kind
@contextmanager
def give(line): yield line

world = dict(v=v, see=see, look=look, d=d, both=both, t=t, out=out, rng=rng, items=items, mark=mark,
             later=later, flush=flush, now=now, Box=Box, subject=subject, give=give,
             suppress=suppress, Boom=Boom, Other=Other)
everything, strange = {}, {}

# A program can read a name nothing has written yet, and can call itself too deep.
EXPECTED = (Raised, NameError, RecursionError)

def attempt(file, work):
    try: work()
    except EXPECTED: pass
    except Exception as error:
        said = f"{type(error).__name__}: {error}"
        count, first = strange.get(said, (0, file))
        strange[said] = (count + 1, first)

files = open(sys.argv[3]).read().splitlines() if len(sys.argv) > 3 else sorted(one for one in os.listdir(folder) if one.endswith(".py") and one != "runner.py")
for file in files:
    state["seen"] = {}
    code = compile(open(os.path.join(folder, file)).read(), file, "exec")
    for i in range(runs):
        state.update(random=rnd.Random(int(file[1:-3]) * 1000 + i), fuel=120, queue=[],
                     throwing=0.0 if i % 2 == 0 else 0.08)
        attempt(file, lambda: exec(code, dict(world)))
        for _ in range(3):
            ready, state["queue"] = state["queue"], []
            for work in ready: attempt(file, work)
    everything[file] = {read: sorted(lines) for read, lines in state["seen"].items()}
print(json.dumps({"seen": everything, "strange": strange}))
`;

export const pythonNames: NameLanguage = {
  extension: "py",
  indent: "    ",
  makers,
  frame,
  fixed: [EXCEPT_GROUP],
  runner: RUNNER,
  command: DEFAULT_PYTHON,
};
