/**
 * The order a program runs the calls made on one value in, for a route
 * table whose entries change what the entries after them mean, as gin's
 * and chi's `Use` does.
 *
 * A call in a function runs where that function is called, so its place
 * is the place of the calling call, then its own place in the function,
 * to any depth. A callback runs where it is handed. The tops of files
 * run first, then what the adapter says the language runs by itself, and
 * then functions nothing calls. Each test is a program of its own.
 */

import { spanOfKey } from "@suss/resolution";

import type {
  CallOps,
  ModuleOps,
  ProgramStarts,
  ValueOps,
} from "@suss/extractor";

/** The calls from the outermost body down to one call, by their sites. */
type Steps = readonly string[];

/** The way down to a call from each body nothing in the project calls. */
type Ways = ReadonlyMap<string, Steps>;

/** Where a call runs: the body nothing calls that reaches it, and the calls from there down to it. */
export interface RanAt {
  readonly root: string;
  readonly steps: Steps;
}

/** An item in the order its call runs. `again` is set when an earlier run has it too. */
export interface Ran<T> {
  readonly item: T;
  readonly again: boolean;
  readonly at: RanAt;
}

export interface RunOrder {
  /**
   * The items in the order their calls run, once for each program that
   * makes something on the value that no earlier one does.
   * `built` is the call that built the value. `inside` is the function
   * whose parameter they are made on, whose own callers don't matter.
   */
  runs<T>(
    items: readonly T[],
    callOf: (item: T) => CallOps,
    from: {
      readonly built?: CallOps | undefined;
      readonly inside?: string | undefined;
    },
  ): readonly (readonly Ran<T>[])[];
  /** The calls that reach a function, by its site. */
  callersOf(fn: string): readonly CallOps[];
}

/** The project's calls, each with the calls its callee writes. */
export type CalleesRead = () => Iterable<
  readonly [CallOps, readonly CallOps[]]
>;

/** What an adapter that states no `programStarts` knows. */
export const NO_STARTS: ProgramStarts = {
  startOf: () => null,
  isTest: () => false,
};

export function runOrder(
  files: readonly { readonly module: ModuleOps }[],
  callees: CalleesRead,
  starts: ProgramStarts = NO_STARTS,
  isDeferred: (site: string) => boolean = () => false,
): RunOrder {
  const inBody = inBodyOrder(isDeferred);
  const fileOrder = new Map(
    files.map(({ module }, position) => [module.path(), position]),
  );
  let callers: ReadonlyMap<string, readonly CallOps[]> | null = null;
  const callersOf = (fn: string): readonly CallOps[] => {
    callers ??= callersByFunction(callees());
    return callers.get(fn) ?? [];
  };

  return {
    callersOf,
    runs(items, callOf, { built, inside }) {
      const bodies = new Set(items.map((item) => bodySite(callOf(item))));
      // Calls in one body need no callers to be put in order.
      const inOneBody = bodies.size === 1;
      if (built !== undefined) {
        bodies.add(bodySite(built));
      }
      const waysTo = waysFrom(
        bodies,
        (body) => (inOneBody || body === inside ? [] : callersOf(body)),
        starts,
        inBody,
      );
      const placed = items.map((item) => ({
        item,
        ways: waysTo(callOf(item)),
      }));
      const building: Ways = built === undefined ? new Map() : waysTo(built);
      const roots = rankedRoots(
        placed.map(({ ways }) => ways),
        building,
        { fileOrder, starts },
      );
      return runsOf(placed, programsOf(roots), inBody);
    },
  };
}

interface Placed<T> {
  readonly item: T;
  readonly ways: Ways;
}

/** The items each program reaches, in order, for each program that reaches one no earlier program does. */
function runsOf<T>(
  placed: readonly Placed<T>[],
  programs: readonly (readonly string[])[],
  inBody: InBody,
): Ran<T>[][] {
  const byRoot = new Map<string, Placed<T>[]>();
  for (const one of placed) {
    for (const root of one.ways.keys()) {
      const reached = byRoot.get(root) ?? [];
      reached.push(one);
      byRoot.set(root, reached);
    }
  }
  const runs: Ran<T>[][] = [];
  const seen = new Set<T>();
  for (const program of programs) {
    const addsAny = program.some((root) =>
      byRoot.get(root)?.some(({ item }) => !seen.has(item)),
    );
    if (!addsAny) {
      continue;
    }

    const inRun = new Set<T>();
    const run = program.flatMap((root) => {
      const first = (byRoot.get(root) ?? []).filter(
        ({ item }) => !inRun.has(item),
      );
      for (const { item } of first) {
        inRun.add(item);
      }
      return first
        .map(({ item, ways }) => ({ item, steps: ways.get(root) ?? [] }))
        .sort((a, b) => compareSteps(a.steps, b.steps, inBody))
        .map(({ item, steps }) => ({
          item,
          again: seen.has(item),
          at: { root, steps },
        }));
    });
    runs.push(run);
    for (const item of inRun) {
      seen.add(item);
    }
  }
  return runs;
}

/**
 * The roots each program runs, in order, the first program the one whose
 * routes the table lists first. Every production program starts with what
 * runs before any of them. A function nothing calls goes at the end of
 * the first, and what else builds the value is a program by itself. A
 * test runs what is before the program, and then only itself.
 */
function programsOf(roots: readonly RankedRoot[]): string[][] {
  const [builder, ...builders] = roots.filter((root) => root.builds);
  const rest = roots.filter((root) => !root.builds);
  const production = rest.filter((root) => !root.isTest);
  const tests = rest.filter((root) => root.isTest);
  const before = [
    ...(builder === undefined ? [] : [builder]),
    ...production.filter(({ stage }) => stage <= STAGES.setup),
  ];
  const [main, ...mains] = production.filter(
    ({ stage }) => stage === STAGES.program,
  );
  const uncalled = production.filter(({ stage }) => stage === STAGES.uncalled);
  const beforeTests = [
    ...before,
    ...tests.filter(({ stage }) => stage <= STAGES.setup),
  ];
  const eachTest = tests.filter(({ stage }) => stage > STAGES.setup);
  const programs = [
    [...before, ...(main === undefined ? [] : [main]), ...uncalled],
    ...mains.map((one) => [...before, one]),
    ...builders.map((one) => [one]),
    beforeTests,
    ...eachTest.map((one) => [...beforeTests, one]),
  ];
  return programs.map((program) => program.map(({ root }) => root));
}

/** Whether a function is called by a name rather than handed in place, as a callback is. */
export function calledByName(fn: ValueOps): boolean {
  return (fn.passedTo?.() ?? null) === null;
}

/** Whether a function is the other one or is written around it. */
export function encloses(fn: ValueOps, other: ValueOps): boolean {
  const site = fn.site?.();
  for (
    let at: ValueOps | null = other;
    at !== null;
    at = at.enclosingBody?.() ?? null
  ) {
    if (at.site?.() === site) {
      return true;
    }
  }
  return false;
}

/** The function a call or another function runs in, past the callbacks around it, or null at the top of a file. */
export function bodyRunIn(inner: CallOps | ValueOps): ValueOps | null {
  let at = inner.enclosingBody?.() ?? null;
  while (at !== null && !calledByName(at)) {
    at = at.enclosingBody?.() ?? null;
  }
  return at;
}

/** Where the body a call runs in is written, or its file at the top of one. */
function bodySite(call: CallOps): string {
  return bodyRunIn(call)?.site?.() ?? call.file?.() ?? "";
}

/** The calls that reach each function, by the function's site. */
function callersByFunction(
  callees: ReturnType<CalleesRead>,
): Map<string, CallOps[]> {
  const callers = new Map<string, CallOps[]>();
  const known = new Map<string, string | null>();
  const writing = (inner: readonly CallOps[]): string | null => {
    const key = `${inner[0]?.site?.() ?? ""} ${inner.length}`;
    const reached = known.get(key) ?? functionWriting(inner);
    known.set(key, reached);
    return reached;
  };
  for (const [call, inner] of callees) {
    const called = call.functionCalled?.();
    const reached =
      called === undefined ? writing(inner) : (called?.site?.() ?? null);
    if (reached !== null) {
      const known = callers.get(reached) ?? [];
      known.push(call);
      callers.set(reached, known);
    }
  }
  return callers;
}

/** The site of the function that writes all of the calls, nested functions included. */
function functionWriting(calls: readonly CallOps[]): string | null {
  const bodies = new Map<string, ValueOps>();
  for (const call of calls) {
    const body = bodyRunIn(call);
    const site = body?.site?.();
    if (body !== null && site !== undefined) {
      bodies.set(site, body);
    }
  }
  const all = [...bodies.values()];
  const outermost = all.find((fn) => all.every((other) => encloses(fn, other)));
  return outermost?.site?.() ?? null;
}

/** A call written in a body, and the body it runs. */
interface Runs {
  readonly at: string;
  readonly body: string;
}

/**
 * Finds the ways down to calls in the bodies, by going through what each
 * root runs, in order, and into each other body once. A function that
 * runs twice counts where it runs first.
 */
function waysFrom(
  bodies: ReadonlySet<string>,
  callersOf: (fn: string) => readonly CallOps[],
  starts: ProgramStarts,
  inBody: InBody,
): (call: CallOps) => Ways {
  const { runsIn, roots } = bodiesAbove(bodies, callersOf, starts);
  const ways = new Map<string, Map<string, Steps>>();
  const enter = (root: string, body: string, steps: Steps): void => {
    const toBody = ways.get(body) ?? new Map<string, Steps>();
    ways.set(body, toBody);
    if (toBody.has(root)) {
      return;
    }
    toBody.set(root, steps);
    const run = [...(runsIn.get(body) ?? [])];
    for (const { at, body: next } of run.sort((a, b) => inBody(a.at, b.at))) {
      enter(root, next, [...steps, at]);
    }
  };
  const enterAll = (inTests: boolean): void => {
    const isAmong = (body: string): boolean =>
      starts.isTest(fileOfSite(body)) === inTests;
    for (const root of roots.filter(isAmong)) {
      enter(root, root, []);
    }

    // What is left is only called from inside itself, or for production code, from a test.
    for (const body of [...bodies].filter(isAmong)) {
      if (!ways.has(body)) {
        enter(body, body, []);
      }
    }
  };
  enterAll(false);
  enterAll(true);
  return (call) =>
    new Map(
      [...(ways.get(bodySite(call)) ?? [])].map(([root, steps]) => [
        root,
        [...steps, call.site?.() ?? ""],
      ]),
    );
}

/**
 * The bodies the project reaches these from: what each of them runs on
 * the way, and the roots, which the language runs or nothing calls. A
 * production function only tests call is a root too.
 */
function bodiesAbove(
  bodies: ReadonlySet<string>,
  callersOf: (fn: string) => readonly CallOps[],
  { startOf, isTest }: ProgramStarts,
): { runsIn: ReadonlyMap<string, readonly Runs[]>; roots: string[] } {
  const runsIn = new Map<string, Runs[]>();
  const roots: string[] = [];
  const above = new Set(bodies);
  for (const body of above) {
    const callers = callersOf(body);
    const inTests = isTest(fileOfSite(body));
    const isCalled = callers.some(
      (caller) => inTests || !isTest(fileOfSite(bodySite(caller))),
    );
    if (!isCalled || startOf(body) !== null) {
      roots.push(body);
    }
    for (const caller of callers) {
      const from = bodySite(caller);
      above.add(from);
      const run = runsIn.get(from) ?? [];
      run.push({ at: caller.site?.() ?? "", body });
      runsIn.set(from, run);
    }
  }
  return { runsIn, roots };
}

/** The file a body is written in, or the file whose top it is. */
function fileOfSite(site: string): string {
  return spanOfKey(site)?.file ?? site;
}

/** When a root runs: with its file, before the program, as the program, or at a time suss can't tell. */
const STAGES = { top: 0, setup: 1, program: 2, uncalled: 3 };

interface RankedRoot {
  readonly root: string;
  readonly stage: number;
  readonly isTest: boolean;
  /** Whether it builds the value the items are made on. */
  readonly builds: boolean;
}

/**
 * The roots in the order to read them: production code first, the ones
 * that build the value before the others, by when each runs, and then
 * the functions that reach the most of the items.
 */
function rankedRoots(
  items: readonly Ways[],
  building: Ways,
  {
    fileOrder,
    starts,
  }: {
    readonly fileOrder: ReadonlyMap<string, number>;
    readonly starts: ProgramStarts;
  },
): RankedRoot[] {
  const reached = new Map<string, number>();
  for (const root of items.flatMap((ways) => [...ways.keys()])) {
    reached.set(root, (reached.get(root) ?? 0) + 1);
  }
  const ranked = [...reached].map(([root, count]) => {
    const span = spanOfKey(root);
    const stage =
      span === null ? STAGES.top : STAGES[starts.startOf(root) ?? "uncalled"];
    const isTest = starts.isTest(fileOfSite(root));
    const builds = building.has(root);
    const keys = [
      Number(isTest),
      Number(!builds),
      stage,
      stage === STAGES.uncalled ? -count : 0,
      fileOrder.get(fileOfSite(root)) ?? 0,
      span?.start ?? 0,
    ];
    return { root, stage, isTest, builds, keys };
  });
  return ranked.sort((a, b) => firstDifference(a.keys, b.keys));
}

function firstDifference(a: readonly number[], b: readonly number[]): number {
  return a.map((one, at) => one - (b[at] ?? 0)).find((by) => by !== 0) ?? 0;
}

/** Orders two calls written in one body, by their sites. */
type InBody = (a: string, b: string) => number;

/** By where they end, with the calls that wait for the body to return after the rest, the last one written first. */
function inBodyOrder(isDeferred: (site: string) => boolean): InBody {
  return (a, b) => {
    const waits = isDeferred(a);
    return waits === isDeferred(b)
      ? byEnd(a, b) * (waits ? -1 : 1)
      : Number(waits) - Number(!waits);
  };
}

function compareSteps(a: Steps, b: Steps, inBody: InBody): number {
  const at = a.findIndex((step, position) => step !== b[position]);
  const left = a[at];
  const right = b[at];
  return left === undefined || right === undefined
    ? a.length - b.length
    : inBody(left, right);
}

/** Orders calls in one body, by their sites, by where they end, since a call runs after its receiver and its arguments have. */
export function byEnd(a: string, b: string): number {
  const left = spanOfKey(a);
  const right = spanOfKey(b);
  return left === null || right === null
    ? 0
    : left.end - right.end || right.start - left.start;
}
