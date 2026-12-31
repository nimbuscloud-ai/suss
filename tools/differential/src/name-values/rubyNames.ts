/**
 * The random programs in Ruby: a table of statements, and the program
 * that runs them. The runner is a string so that this package stays
 * TypeScript only.
 */

import { DEFAULT_RUBY } from "../interpreters.js";

import type { Maker, NameLanguage, NameProgram } from "./nameProgram.js";

const see = (name: string) => (here: number) =>
  `see(${here}, "${name}", ${name})`;

/** A way out, usually with a condition after it. */
const maybe = (program: NameProgram, exit: string): string =>
  program.pick([
    `${exit} if t()`,
    `${exit} if t()`,
    `${exit} if t()`,
    `${exit} unless t()`,
    exit,
  ]);

/** The statements inside a construct, and the line that closes it. */
function closed(program: NameProgram, end = "end", first?: () => void): void {
  program.block(first);
  program.line(end);
}

const LOOPS: readonly ((program: NameProgram) => void)[] = [
  (p) => {
    p.line("while t()");
    closed(p);
  },
  (p) => {
    p.line("until out()");
    closed(p);
  },
  (p) => {
    const name = p.name();
    p.line((here) => `while (${name} = v(${here})) && t()`);
    closed(p);
  },
  (p) => {
    p.line("while true");
    closed(p, "end", () => p.line("break if out()"));
  },
  (p) => {
    const name = p.name();
    p.line((here) => `for ${name} in items(${here})`);
    withoutRetry(p, () => closed(p));
  },
  (p) => {
    const [one, other] = p.two();
    p.line((here) => `for ${one}, ${other} in [[${here}, ${here}]]`);
    withoutRetry(p, () => closed(p));
  },
  (p) => {
    p.line("begin");
    closed(p, "end while t()");
  },
  (p) => {
    p.line("begin");
    closed(p, "end until out()");
  },
];

function rescues(program: NameProgram): void {
  const catches = program.chance(0.8);
  if (catches) {
    for (let i = 1 + program.below(2); i > 0; i--) {
      handled(program, i === 1);
    }
    if (program.chance(0.3)) {
      program.line("else");
      program.block();
    }
  }
  if (!catches || program.chance(0.4)) {
    ensured(program);
  }
}

/** An `ensure` without a `return`, since Ruby 4.0 itself can crash on one there. */
function ensured(program: NameProgram): void {
  const { canReturn } = program;
  program.line("ensure");
  program.canReturn = false;
  withoutRetry(program, () => program.block());
  program.canReturn = canReturn;
}

/** Ruby doesn't compile a `retry` in an `ensure` or a `for`, even with a `rescue` around it. */
function withoutRetry(program: NameProgram, work: () => void): void {
  const { canRetry } = program;
  program.canRetry = false;
  work();
  program.canRetry = canRetry;
}

function handled(program: NameProgram, isLast: boolean): void {
  const error = isLast ? program.pick([" Boom", " Boom, Other", ""]) : " Other";
  if (!program.chance(0.5)) {
    program.line(`rescue${error}`);
    program.handler(() => program.block());
    return;
  }
  // Half of them share a name, as people write it.
  const name = program.chance(0.5) ? "e" : program.fresh("e");
  const at = program.line(`rescue${error} => ${name}`);
  program.handler(() =>
    program.block(() => {
      program.line(`mark(${name}, ${at})`);
      program.names.push(name);
    }),
  );
}

/**
 * The body of a block, which can have rescues of its own. `next` and
 * `break` end it, and a `return` leaves the method around it.
 */
function blockBody(
  program: NameProgram,
  end: string,
  first?: () => void,
): void {
  program.body(program.canReturn, () => {
    program.loop(() => program.block(first));
    if (end === "end" && program.chance(0.2)) {
      rescues(program);
    }
  });
  program.line(end);
}

const LAMBDAS = [
  ["-> {", "}"],
  ["-> do", "end"],
  ["lambda do", "end"],
  ["proc do", "end"],
] as const;

const BLOCKS: readonly Maker[] = [
  {
    weight: 4,
    write: (p) => {
      const name = p.fresh("f");
      const [start, end] = p.pick(LAMBDAS);
      p.line(`${name} = ${start}`);
      blockBody(p, end);
      p.functions.push(name);
    },
  },
  {
    weight: 4,
    write: (p) => {
      p.line("rng.each do");
      blockBody(p, "end");
    },
  },
  {
    weight: 3,
    write: (p) => {
      const name = p.chance(0.4) ? p.name() : p.fresh("i");
      p.line((here) => `items(${here}).each do |${name}|`);
      blockBody(p, "end", () => p.names.push(name));
    },
  },
  {
    weight: 1,
    write: (p) => {
      const [one, other] = p.two();
      p.line(
        (here) => `[[${here}, [${here}, 0]]].each do |${one}, (${other}, _)|`,
      );
      blockBody(p, "end");
    },
  },
  {
    weight: 2,
    write: (p) => {
      p.line("loop do");
      blockBody(p, "end", () => p.line("break if out()"));
    },
  },
  {
    weight: 2,
    write: (p) => {
      p.line("rng.each {");
      blockBody(p, "}");
    },
  },
  {
    weight: 2,
    write: (p) => {
      p.line("later(-> {");
      blockBody(p, "})");
    },
  },
  {
    weight: 1,
    write: (p) => {
      p.line("catch(:done) do");
      p.body(false, () =>
        p.block(() => {
          p.line((here) => `${p.name()} = v(${here})`);
          p.line("throw :done if t()");
        }),
      );
      p.line("end");
    },
  },
];

function cases(program: NameProgram): void {
  program.line("case pick(4)");
  for (let i = 1 + program.below(3); i > 0; i--) {
    const name = program.name();
    program.line((here) =>
      program.chance(0.25) ? `when ${i}, (${name} = v(${here}))` : `when ${i}`,
    );
    program.block();
  }
  if (program.chance(0.6)) {
    program.line("else");
    program.block();
  }
  program.line("end");
}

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
const inLoop = (p: NameProgram): boolean => p.inLoop();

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
  small(4, (p) => {
    const name = p.name();
    p.line((here) => `${name} ${p.pick(["||=", "&&="])} v(${here})`);
  }),
  small(3, (p) => {
    const name = p.name();
    p.line((here) => `${name} = v(${here}) ${p.pick(["if", "unless"])} t()`);
  }),
  small(1, (p) => {
    const name = p.name();
    p.line((here) => `${name} = v(${here}) while t()`);
  }),
  small(1, (p) => {
    const [read, name] = p.two();
    p.line(
      (here) => `see(${here}, "${read}", ${read}) if (${name} = v(${here}))`,
    );
  }),
  small(2, (p) => {
    const name = p.name();
    p.line((here) =>
      p.pick([
        `boom rescue ${name} = v(${here})`,
        `${name} = v(${here}) rescue ${here}`,
      ]),
    );
  }),
  small(2, (p) => {
    const [one, other] = p.two();
    p.line((here) =>
      p.pick([
        `${one}, ${other} = v(${here}), v(${here})`,
        `${one} = ${other} = v(${here})`,
        `${one}, (${other}, _) = v(${here}), [v(${here}), 0]`,
      ]),
    );
  }),
  small(1, (p) => {
    const name = p.name();
    p.line("both(");
    p.line((here) => `  see(${here}, "${name}", ${name}),`);
    p.line((here) => `  (${name} = v(${here})),`);
    p.line((here) => `  look(${here}, { ${name}: }),`);
    p.line((here) => `  "#{see(${here}, "${name}", ${name})}"`);
    p.line(")");
  }),
  small(1, (p) => {
    const name = p.name();
    p.line((here) => `${name} = both(<<~TEXT) || v(${here})`);
    p.line((here) => `  #{see(${here}, "${name}", ${name})}`);
    p.line("TEXT");
  }),
  small(2, (p) => {
    p.line("t() ?");
    p.line((here) => `  (${p.name()} = v(${here})) :`);
    p.line((here) => `  (${p.name()} = v(${here}))`);
  }),
  small(2, (p) => {
    p.line(p.pick(["t() &&", "t() ||", "t() and", "t() or"]));
    p.line((here) => `  (${p.name()} = v(${here}))`);
  }),
  small(1, (p) => p.line("flush"), hasFunction),
  small(
    9,
    (p) => {
      const name = p.pick(p.functions);
      p.line(p.chance(0.7) ? `${name}.call` : `later(-> { ${name}.call })`);
    },
    hasFunction,
  ),
  small(4, (p) => p.line(maybe(p, "break")), inLoop),
  small(4, (p) => p.line(maybe(p, "next")), inLoop),
  // These two have a test always, because nothing else would end them.
  small(1, (p) => p.line("redo if t()"), inLoop),
  small(
    6,
    (p) => p.line("retry if t()"),
    (p) => p.canRetry,
  ),
  small(
    2,
    (p) => p.line(maybe(p, "return")),
    (p) => p.canReturn,
  ),
  small(2, (p) => p.line(maybe(p, `raise ${p.pick(["Boom", "Other"])}`))),
  small(1, (p) => {
    const name = p.name();
    p.line((here) => `/(?<${name}>[0-9]+)/ =~ "${here}"`);
  }),
  small(1, (p) => {
    const name = p.name();
    p.line((here) => `box in { p${here}: Integer => ${name} }`);
  }),
  {
    weight: 5,
    write: (p) => {
      p.line(p.pick(["if t()", "unless t()"]));
      closed(p);
    },
  },
  {
    weight: 6,
    write: (p) => {
      p.line("if t()");
      p.block();
      for (let i = p.below(3); i > 0; i--) {
        const name = p.name();
        p.line((here) => `elsif (${name} = v(${here})) && t()`);
        p.block();
      }
      p.line("else");
      closed(p);
    },
  },
  { weight: 11, write: (p) => p.loop(() => p.pick(LOOPS)(p)) },
  {
    weight: 10,
    write: (p) => {
      p.line("begin");
      p.block();
      rescues(p);
      p.line("end");
    },
  },
  { weight: 4, write: cases },
  {
    weight: 2,
    write: (p) => {
      const name = p.name();
      const guard = p.chance(0.3) ? " if t()" : "";
      p.line("case box");
      p.line((here) => `in { p${here}: Integer => ${name} }${guard}`);
      p.block();
      p.line("else");
      closed(p);
    },
  },
  ...BLOCKS,
];

function frame(program: NameProgram): void {
  const all = ["a", "b", "c"].slice(0, 2 + program.below(2));
  const { atModule } = program;
  const parameter = !atModule && program.chance(0.6);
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
  program.line(`def main(${parameter ? all[0] : ""})`);
  program.canReturn = true;
  program.deeper(work);
  if (program.chance(0.3)) {
    rescues(program);
  }
  program.line("end");
  program.line(`main(${parameter ? "start" : ""})`);
}

// The block runs when the process ends, and sees what the last line gave `a`.
const AT_THE_END = `seen = $seen
a = v(2)
END {
  $seen = seen
  log(5, "a", a)
  a = 6
  log(7, "a", a)
}
log(9, "a", a)
a = v(10)
log(11, "a", a)
`;

const RUNNER = `
require "json"
folder, runs = ARGV[0], ARGV[1].to_i
$VERBOSE = nil

module Raised
  attr_accessor :at
  def -(other) = (at || 0) - other
  def coerce(other) = [other, at || 0]
end
class Boom < StandardError; include Raised; end
class Other < StandardError; include Raised; end
class Box
  def deconstruct_keys(keys)
    $random.rand < 0.4 ? {} : (keys || []).to_h { |key| [key, key.to_s[1..].to_i] }
  end
end

def risky = ($random.rand < $throwing and raise Boom)
# A local is nil until something writes it, and no line gave it that.
def log(line, name, value)
  value = value.at if value.is_a?(Raised)
  return if value.nil? || value.is_a?(Exception)
  ($seen["#{line} #{name}"] ||= {})[value.to_i] = true
end
def v(line) = (risky; line)
def see(line, name, value)
  log(line, name, value)
  risky
end
def look(line, all) = all.each { |name, value| log(line, name, value) }
def d(line, name, value)
  log(line, name, value)
  (value.is_a?(Raised) ? value.at : value).to_i - line
end
def both(*) = nil
def boom = ($random.rand < 0.5 and raise Boom)
def t = (($fuel -= 1) > 0 && $random.rand < 0.5)
def out = (($fuel -= 1) <= 0 || $random.rand < 0.4)
def pick(count) = $random.rand(count)
def rng = [0] * $random.rand(3)
def items(line) = [line] * $random.rand(3)
def start = [0, nil][$random.rand(2)]
def box = Box.new
def mark(error, line) = (error.at = line if error.is_a?(Raised))
def later(work) = $queue.push(work)
def flush
  ready, $queue = $queue, []
  ready.each(&:call)
end

# A local can be nil where a program subtracts from it, and a proc can
# run once the method or the loop it would leave has ended.
EXPECTED = [Raised, NoMethodError, LocalJumpError]

strange, everything = {}, {}
# The first of these runs last, so what an END { } of a program saw is there too.
at_exit do
  seen = everything.transform_values { |names| names.transform_values(&:keys) }
  puts JSON.generate({ seen: seen, strange: strange })
end
stopped = lambda do |error, file|
  next if EXPECTED.any? { |one| error.is_a?(one) }
  said = "#{error.class}: #{error.message.lines.first(4).join}".gsub(/\\d+/, "N")
  count, first = strange[said] || [0, file]
  strange[said] = [count + 1, first]
end

files = ARGV[2] ? File.readlines(ARGV[2], chomp: true) : Dir.children(folder).select { |one| one.end_with?(".rb") && one != "runner.rb" }.sort
files.each do |file|
  $seen = {}
  begin
    code = RubyVM::InstructionSequence.compile(File.read(File.join(folder, file)), file, file)
  rescue SyntaxError => error
    # Ruby 4.0 itself can't compile a few of the programs with a return before an ensure.
    stopped.call(error, file) unless error.message.include?("stack underflow")
    next
  end
  runs.times do |i|
    $random = Random.new(file[1..-4].to_i * 1000 + i)
    $fuel, $queue, $throwing = 120, [], (i.even? ? 0.0 : 0.08)
    begin
      code.eval
    rescue StandardError => error
      stopped.call(error, file)
    end
    3.times do
      ready, $queue = $queue, []
      ready.each do |work|
        work.call
      rescue StandardError => error
        stopped.call(error, file)
      end
    end
  end
  everything[file] = $seen
end
`;

export const rubyNames: NameLanguage = {
  extension: "rb",
  indent: "  ",
  makers,
  frame,
  fixed: [AT_THE_END],
  runner: RUNNER,
  command: DEFAULT_RUBY,
};
