/**
 * Random helpers that respond on some of their paths and give back
 * something that says which path ran, and callers that test it.
 *
 * What a helper gives back is one boolean here for each result: whether
 * a bool is true, or whether an error or a pointer isn't nil. Several of
 * the forms give back something suss can't know, or have the caller test
 * something else than what the helper gave back.
 */

import {
  blockIn,
  comparisonIn,
  diceFrom,
  listOf,
  noteAnswer,
  pick,
  simple,
  writerIn,
  writerNamed,
} from "./randomHandlers.js";

import type {
  Dice,
  Env,
  Expression,
  Names,
  Program,
  Statement,
  World,
  Writer,
} from "./randomHandlers.js";

type Type = "bool" | "error" | "*user" | "*problem";

const SHAPES: readonly (readonly Type[])[] = [
  ["bool"],
  ["bool"],
  ["error"],
  ["error"],
  ["*user"],
  ["*problem"],
  ["*user", "bool"],
  ["*user", "error"],
];

type Gives = boolean[];

/** A question about the request, which is `n` here. */
interface Coin {
  readonly text: string;
  readonly isTrue: (n: number) => boolean;
}

/** One run of a helper. */
interface Run {
  readonly world: World;
  readonly w: Writer;
  /** What the named results have so far. */
  readonly named: Gives;
}

/** A statement of a helper, which gives something back when it leaves. */
interface Step {
  readonly text: string;
  readonly run: (run: Run) => Gives | null;
}

/** A helper that a caller tests. */
export interface Giver {
  readonly name: string;
  readonly types: readonly Type[];
  readonly text: string;
  readonly call: (world: World, w: Writer) => Gives;
}

/** An expression a helper returns, and what it comes to. */
interface Gift {
  readonly text: string;
  readonly isSet: (world: World) => boolean;
}

interface Drawing {
  readonly dice: Dice;
  readonly fresh: () => string;
  readonly coin: () => Coin;
  /** Leaves out what makes a result uncertain, such as deferred writes, recovered panics, and writes on some of the paths. */
  readonly isPlain: boolean;
  /** Whether the program is middleware, whose helpers get the next handler too and call it on some of their paths. */
  readonly isMiddleware: boolean;
}

/** The status the next handler sends. No program has it as a number of its own. */
export const FROM_NEXT = 290;

interface HelperDrawing extends Drawing {
  readonly later: readonly Giver[];
  readonly types: readonly Type[];
  readonly isNamed: boolean;
}

/** What calls the helpers. */
interface Caller extends Drawing {
  readonly givers: readonly Giver[];
  readonly writer: () => Expression<Writer>;
  readonly other: () => Expression<boolean>;
  readonly block: () => Statement;
}

/** What the helpers use. `problemOf` gives a nil pointer, which isn't `nil` once it is an error. */
export const RESULTS_PRELUDE = `
type user struct{ name string }

type problem struct{}

func (p *problem) Error() string { return "" }

func problemOf(bad bool) *problem {
	if bad {
		return &problem{}
	}
	return nil
}

func lookUp(bad bool) error {
	if bad {
		return errors.New("bad")
	}
	return nil
}

func flip(p *bool) { *p = !*p }
`;

const COMPARISONS: Readonly<
  Record<string, (one: number, other: number) => boolean>
> = {
  "==": (one, other) => one === other,
  "!=": (one, other) => one !== other,
  "<": (one, other) => one < other,
  ">=": (one, other) => one >= other,
};

/** Compares `n`. Each is written its own way, so how it came out can be looked up by its text. */
function comparisonsOfN(dice: Dice, fresh: () => string): () => Coin {
  return () => {
    const operator = pick(dice, Object.keys(COMPARISONS));
    const wanted = dice(3);
    const only = fresh().slice(1);
    return {
      text: `n+${only} ${operator} ${wanted}+${only}`,
      isTrue: (n) => COMPARISONS[operator]?.(n, wanted) === true,
    };
  };
}

function ask({ text, isTrue }: Coin, world: World): boolean {
  const answer = isTrue(world.n);
  noteAnswer(world, text, answer);
  return answer;
}

const always = (text: string, isSet: boolean): Gift => ({
  text,
  isSet: () => isSet,
});

/** The expressions of each type. */
const WRITTEN: Readonly<Record<Type, readonly ((coin: Coin) => Gift)[]>> = {
  bool: [
    () => always("true", true),
    () => always("false", false),
    () => always("!true", false),
    (coin) => ({ text: coin.text, isSet: ({ n }) => coin.isTrue(n) }),
  ],
  error: [
    () => always("nil", false),
    () => always("nil", false),
    () => always('errors.New("no")', true),
    () => always('fmt.Errorf("no %d", n)', true),
    () => always("&problem{}", true),
    (coin) => ({
      text: `lookUp(${coin.text})`,
      isSet: ({ n }) => coin.isTrue(n),
    }),
  ],
  "*user": [
    () => always("nil", false),
    () => always('&user{name: "a"}', true),
    () => always("new(user)", true),
  ],
  "*problem": [
    () => always("nil", false),
    () => always("&problem{}", true),
    (coin) => ({
      text: `problemOf(${coin.text})`,
      isSet: ({ n }) => coin.isTrue(n),
    }),
  ],
};

function giftOf(type: Type, { dice, coin, isPlain }: Drawing): Gift {
  // Suss doesn't look up that the function's own result is a pointer.
  if (!isPlain && type === "error" && dice(6) === 0) {
    return always(`problemOf(${coin().text})`, true);
  }
  return pick(dice, WRITTEN[type])(coin());
}

/** The helpers of a program. Each calls only the later ones. */
export function giversFrom(dice: Dice, fresh: () => string): Giver[] {
  const coin = comparisonsOfN(dice, fresh);
  const drawing = { dice, fresh, coin, isPlain: false, isMiddleware: false };
  return giversBy(drawing, 5);
}

function giversBy(drawing: Drawing, many: number): Giver[] {
  const givers: Giver[] = [];
  for (let at = many - 1; at >= 0; at -= 1) {
    givers.unshift(giverFrom(`g${at}`, drawing, [...givers]));
  }
  return givers;
}

const RESULT_NAMES = ["one", "two"];

function giverFrom(
  name: string,
  drawing: Drawing,
  later: readonly Giver[],
): Giver {
  const { dice, coin, isPlain, isMiddleware } = drawing;
  const types = pick(dice, SHAPES);
  const isNamed = dice(3) === 0;
  const own: HelperDrawing = { ...drawing, later, types, isNamed };
  const steps = Array.from({ length: 1 + dice(3) }, () => stepIn(own));
  const last = leavingIn(own);
  const changesLast = !isPlain && isNamed && dice(4) === 0;
  const panics = !isPlain && !changesLast && dice(8) === 0 ? coin() : null;
  const declared = types.map((type, at) =>
    isNamed ? `${RESULT_NAMES[at]} ${type}` : type,
  );
  const lines = [
    ...(changesLast
      ? [`defer func() { one = ${types[0] === "bool" ? "false" : "nil"} }()`]
      : []),
    ...(panics === null ? [] : ["defer func() { recover() }()"]),
    ...steps.map(({ text }) => text),
    ...(panics === null ? [] : [`if ${panics.text} {\npanic("no")\n}`]),
    last.text,
  ];
  const leavingWith = (run: Run): Gives => {
    for (const step of steps) {
      const given = step.run(run);
      if (given !== null) {
        return given;
      }
    }
    return panics !== null && ask(panics, run.world)
      ? run.named
      : (last.run(run) ?? run.named);
  };
  return {
    name,
    types,
    text: `func ${name}(w http.ResponseWriter, ${isMiddleware ? "to http.Handler, " : ""}n int, only int) (${declared.join(", ")}) {\n${lines.join("\n")}\n}`,
    call: (world, w) => {
      const named = types.map(() => false);
      const [first = false, ...rest] = leavingWith({ world, w, named });
      return [first && !changesLast, ...rest];
    },
  };
}

/** An `if` that may respond, and may leave. */
function stepIn(drawing: HelperDrawing): Step {
  const { dice, coin, isNamed, isPlain, types } = drawing;
  const sends = sendingIn(drawing);
  if (types.at(-1) === "error" && dice(3) === 0) {
    return passingError(drawing, sends);
  }
  const leaves = isPlain || !isNamed || dice(4) !== 0;
  const inside = leaves ? leavingIn(drawing) : writtenResults(drawing);
  const test = coin();
  return {
    text: `if ${test.text} {\n${sends.text}${inside.text}\n}`,
    run: (run) => {
      if (!ask(test, run.world)) {
        return null;
      }
      sends.run(run);
      return inside.run(run);
    },
  };
}

interface Sending {
  readonly text: string;
  readonly run: (run: Run) => void;
}

function sendingIn({ dice, isMiddleware }: Drawing): Sending {
  if (isMiddleware && dice(3) === 0) {
    return {
      text: "to.ServeHTTP(w, nil)\n",
      run: ({ w }) => w.header(FROM_NEXT),
    };
  }
  const code = 401 + dice(6);
  return dice(4) === 0
    ? { text: "", run: () => undefined }
    : { text: `w.WriteHeader(${code})\n`, run: ({ w }) => w.header(code) };
}

/** `if err := lookUp(bad); err != nil { …; return err }`. */
function passingError(
  { fresh, coin, types }: HelperDrawing,
  sends: Sending,
): Step {
  const name = fresh();
  const bad = coin();
  const test: Coin = { text: `${name} != nil`, isTrue: bad.isTrue };
  const others = types.slice(1).map(() => "nil");
  return {
    text: `if ${name} := lookUp(${bad.text}); ${test.text} {\n${sends.text}return ${[...others, name].join(", ")}\n}`,
    run: (run) => {
      if (!ask(test, run.world)) {
        return null;
      }
      sends.run(run);
      return [...others.map(() => false), true];
    },
  };
}

/** A return, of values, of a later helper's results, or of what the named results have. */
function leavingIn(drawing: HelperDrawing): Step {
  const { dice, later, types, isNamed, isPlain } = drawing;
  const alike = later.filter(
    (one) =>
      one.types.join() === types.join() ||
      (!isPlain && isProblemFor(one, types)),
  );
  if (alike.length > 0 && dice(3) === 0) {
    return handedOn(drawing, pick(dice, alike));
  }

  if (isNamed && dice(2) === 0) {
    const written = writtenResults(drawing);
    return {
      text: `${written.text}\nreturn`,
      run: (run) => {
        written.run(run);
        return [...run.named];
      },
    };
  }
  const gifts = types.map((type) => giftOf(type, drawing));
  return {
    text: `return ${gifts.map(({ text }) => text).join(", ")}`,
    run: ({ world }) => gifts.map((gift) => gift.isSet(world)),
  };
}

/** Whether a helper gives back a `*problem` where an error is wanted. */
function isProblemFor(one: Giver, types: readonly Type[]): boolean {
  return one.types.join() === "*problem" && types.join() === "error";
}

function handedOn(
  { dice, fresh, types, isMiddleware }: HelperDrawing,
  to: Giver,
): Step {
  const isNot = types.join() === "bool" && dice(2) === 0;
  const isAlwaysSet = isProblemFor(to, types);
  return {
    text: `return ${isNot ? "!" : ""}${to.name}(${isMiddleware ? "w, to" : "w"}, n, ${fresh().slice(1)})`,
    run: ({ world, w }) =>
      to.call(world, w).map((one) => isAlwaysSet || one !== isNot),
  };
}

/** Writes one of the named results. */
function writtenResults(drawing: HelperDrawing): Step {
  const { dice, types } = drawing;
  const at = dice(types.length);
  const gift = giftOf(types[at] as Type, drawing);
  return {
    text: `${RESULT_NAMES[at]} = ${gift.text}`,
    run: ({ world, named }) => {
      named[at] = gift.isSet(world);
      return null;
    },
  };
}

/** A caller's variable, which gets what a helper gave back. */
interface Bound {
  /** What declares the variable. Empty for a call that is tested where it is written. */
  readonly text: string;
  /** What the caller tests. */
  readonly name: string;
  readonly type: Type;
  readonly run: (env: Env) => boolean;
  /** Whether it can be the first part of an `if`. */
  readonly isShort: boolean;
}

/** Calls a helper of the program and tests what it gave back. */
export function resultTestedIn(names: Names): Statement {
  const { dice, fresh, givers } = names;
  return resultTestedBy({
    dice,
    fresh,
    givers,
    coin: comparisonsOfN(dice, fresh),
    isPlain: false,
    isMiddleware: false,
    writer: () => writerIn(names),
    other: () => comparisonIn(names),
    block: () => blockIn(names),
  });
}

/**
 * A loop that calls a helper until a test of what it gave back ends the
 * loop. The first round is about `n` and every later one about 0, so the
 * helper can send something in one round and end the loop in another.
 */
function loopUntilResult(caller: Caller, giver: Giver): Statement {
  const { dice, fresh, writer: drawn } = caller;
  const [type = "bool"] = giver.types;
  const writer = drawn();
  const left = fresh();
  const call = `${giver.name}(${writer.text}, ${left}, ${fresh().slice(1)})`;
  const [atom, isWhen] = pick(dice, atomsFor(call, type));
  const [head, inside] =
    dice(2) === 0
      ? [`for ${atom} {`, ""]
      : ["for {", `if !(${atom}) {\nbreak\n}\n`];
  return {
    text: `${left} := n\n${head}\n${inside}if ${left} == 0 {\nbreak\n}\n${left} = 0\n}`,
    smaller: () => [],
    run: (env) => {
      const { world } = env;
      const { n } = world;
      const isLast: Coin = {
        text: `${left} == 0`,
        isTrue: (now) => now === 0,
      };
      const goesOn = () => {
        const isSet = giver.call(world, writer.run(env))[0] === true;
        return ask({ text: atom, isTrue: () => isSet === isWhen }, world);
      };
      while (goesOn() && !ask(isLast, world)) {
        world.n = 0;
      }
      world.n = n;
      return "next";
    },
  };
}

/** The test often comes after something else wrote to the variable. */
function resultTestedBy(caller: Caller): Statement {
  const { dice, givers, block, isPlain, isMiddleware } = caller;
  const [looped] = givers.filter(({ types }) => types.length === 1);
  // Handing a request on after a loop isn't marked as in doubt, so the judge can't tell what a run of one sends.
  const mayLoop = !isPlain && !isMiddleware && looped !== undefined;
  if (mayLoop && dice(4) === 0) {
    return loopUntilResult(caller, looped);
  }
  const bound = boundIn(caller, pick(dice, givers));
  const changed = bound.text === "" ? null : changeIn(caller, bound);
  const test = testOf(caller, bound);
  const body: Statement = dice(3) === 0 ? block() : LEAVES;
  const isHeader =
    bound.isShort &&
    changed === null &&
    test.opening.startsWith("if ") &&
    dice(2) === 0;
  const before = [bound.text, changed?.text ?? ""].filter((one) => one !== "");
  const opening = isHeader
    ? test.opening.replace("if ", `if ${bound.text}; `)
    : `${before.map((one) => `${one}\n`).join("")}${test.opening}`;
  return {
    text: `${opening}\n${body.text}\n}`,
    smaller: () => [],
    run: (env) => {
      const given = bound.run(env);
      const isSet = changed === null ? given : changed.run(env, given);
      const completion = test.run(env, isSet) ? body.run(env) : "next";
      return completion === "break" && test.opening.startsWith("switch")
        ? "next"
        : completion;
    },
  };
}

const LEAVES: Statement = {
  text: "return true",
  smaller: () => [],
  run: () => ({ returns: true }),
};

function boundIn({ dice, fresh, writer: drawn }: Caller, giver: Giver): Bound {
  const at = dice(giver.types.length);
  const type = giver.types[at] as Type;
  const writer = drawn();
  const name = fresh();
  const call = `${giver.name}(${writer.text}, n, ${name.slice(1)})`;
  const run = (env: Env) => giver.call(env.world, writer.run(env))[at] === true;
  const several = giver.types.map((_, index) => (index === at ? name : "_"));
  const short: Bound = {
    text: `${several.join(", ")} := ${call}`,
    name,
    type,
    run,
    isShort: true,
  };
  if (giver.types.length > 1) {
    return short;
  }
  const declaredAs = (as: Type): Bound[] =>
    [`var ${name} ${as} = ${call}`, `var ${name} ${as}\n${name} = ${call}`].map(
      (text) => ({
        text,
        name,
        type: as,
        // A nil pointer in an error isn't `nil`.
        run: (env) => run(env) || as !== type,
        isShort: false,
      }),
    );
  return pick(dice, [
    short,
    short,
    { ...short, text: "", name: call, isShort: false },
    ...declaredAs(type),
    ...(type === "*problem" ? declaredAs("error") : []),
  ]);
}

interface Change {
  readonly text: string;
  readonly run: (env: Env, before: boolean) => boolean;
}

/** Something that writes to the variable between the call and the test, or null for nothing, which is what most callers have there. */
function changeIn(caller: Caller, { name, type }: Bound): Change | null {
  const { dice, givers, coin, fresh, isPlain } = caller;
  if (isPlain || dice(2) === 0) {
    return null;
  }
  const gift = giftOf(type, caller);
  const taken = coin();
  const inBranch = (text: string): Change => ({
    text,
    run: ({ world }, before) =>
      ask(taken, world) ? gift.isSet(world) : before,
  });
  const write = `${name} = ${gift.text}`;
  const forms: Change[] = [
    { text: write, run: ({ world }) => gift.isSet(world) },
    { text: `func() { ${write} }()`, run: ({ world }) => gift.isSet(world) },
    inBranch(`if ${taken.text} { ${write} }`),
    inBranch(`for ${taken.text} {\n${write}\nbreak\n}`),
    inBranch(`switch {\ncase ${taken.text}:\n${write}\n}`),
    // A write to another variable of the same name changes nothing.
    {
      text: `if ${taken.text} { ${name} := ${gift.text}; use(${name}) }`,
      run: ({ world }, before) => {
        ask(taken, world);
        return before;
      },
    },
  ];
  if (type === "bool") {
    forms.push({ text: `flip(&${name})`, run: (_env, before) => !before });
  }
  const again = givers.find((one) => one.types.join() === type);
  if (again !== undefined) {
    const writer = caller.writer();
    const second: Change = {
      text: `${name} = ${again.name}(${writer.text}, n, ${fresh().slice(1)})`,
      run: (env) => again.call(env.world, writer.run(env))[0] === true,
    };
    forms.push(second, second, second);
  }
  return pick(dice, forms);
}

interface TestOfResult {
  readonly opening: string;
  readonly run: (env: Env, isSet: boolean) => boolean;
}

/** A test of the variable, on its own or joined with another one. */
function testOf(caller: Caller, { name, type, text }: Bound): TestOfResult {
  const { dice } = caller;
  const [atom, isWhen] = pick(dice, atomsFor(name, type));
  const asks = ({ world }: Env, isSet: boolean): boolean =>
    ask({ text: atom, isTrue: () => isSet === isWhen }, world);
  const drawn = dice(8);
  if (drawn === 0 && text !== "") {
    const [value, wanted] =
      type === "bool" ? [String(isWhen), isWhen] : ["nil", false];
    return {
      opening: `switch ${name} {\ncase ${value}:`,
      run: ({ world }, isSet) =>
        ask(
          { text: `${name} == ${value}`, isTrue: () => isSet === wanted },
          world,
        ),
    };
  }

  if (drawn === 1 && text !== "") {
    return { opening: `switch {\ncase ${atom}:`, run: asks };
  }

  if (drawn > 4) {
    return { opening: `if ${atom} {`, run: asks };
  }
  const other = caller.other();
  const operator = pick(dice, ["&&", "||"]);
  const joined = `${atom} ${operator} ${other.text}`;
  const isAnd = operator === "&&";
  return {
    opening: `if ${joined} {`,
    run: (env, isSet) => {
      const first = asks(env, isSet);
      const answer = first === isAnd ? other.run(env) : first;
      noteAnswer(env.world, joined, answer);
      return answer;
    },
  };
}

/** The ways to test a value, each with whether it is true for one that is set. */
function atomsFor(name: string, type: Type): [string, boolean][] {
  return type === "bool"
    ? [
        [name, true],
        [`!${name}`, false],
        [`${name} == false`, false],
        [`true != ${name}`, false],
        [`${name} == true`, true],
      ]
    : [
        [`${name} != nil`, true],
        [`${name} == nil`, false],
        [`nil != ${name}`, true],
      ];
}

const MOST_BITS = 10;

/**
 * A handler that does nothing else than call such a helper, or null when
 * it asks too many questions to run it with every answer. Each question
 * is about another bit of `n`, so no two of them can contradict each
 * other, and a response that no run of a plain program sends is a mistake.
 */
export function resultsProgram(
  seed: number,
  { isPlain, isMiddleware }: Pick<Drawing, "isPlain" | "isMiddleware">,
): Program | null {
  const dice = diceFrom(seed);
  let used = 0;
  const fresh = () => {
    used += 1;
    return `v${used}`;
  };
  let bits = 0;
  const coin = (): Coin => {
    const bit = 2 ** bits;
    bits += 1;
    return {
      text: `n&${bit} != 0`,
      isTrue: (n) => Math.floor(n / bit) % 2 === 1,
    };
  };
  const drawing: Drawing = { dice, fresh, coin, isPlain, isMiddleware };
  const givers = giversBy(drawing, 2);
  const w = writerNamed("w");
  const sends = (code: number): Statement =>
    simple(`w.WriteHeader(${code})`, (env) => w.run(env).header(code));
  const handsOn = simple("next.ServeHTTP(w, r)", (env) =>
    w.run(env).header(FROM_NEXT),
  );
  const responds = (code: number): Statement =>
    isMiddleware && dice(2) === 0 ? handsOn : sends(code);
  const other = (): Expression<boolean> => {
    const asked = coin();
    return { text: asked.text, run: ({ world }) => ask(asked, world) };
  };
  const tested = resultTestedBy({
    ...drawing,
    givers,
    writer: () => (isMiddleware ? { ...w, text: "w, next" } : w),
    other,
    block: () => responds(301 + dice(4)),
  });
  const handler = listOf([tested, responds(300)]);
  return bits > MOST_BITS
    ? null
    : {
        helpers: [],
        handler,
        adds: "results of helpers",
        rewritesBuilder: false,
        givers,
        inputs: 2 ** bits,
        isMiddleware,
      };
}
