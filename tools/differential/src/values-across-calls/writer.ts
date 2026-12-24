/**
 * What the writers of the three languages have in common: which path comes
 * next, how deep a line is, and which statement goes to which method.
 *
 * Every request ends up on a line of its own, since its line is how a run
 * says which request it means.
 */

import { blocksOf } from "./program.js";

import type {
  Call,
  Func,
  Job,
  Keeper,
  Program,
  Statement,
  Test,
  Text,
  Thing,
  Value,
} from "./program.js";

/** Source by file name, with a file before the ones that import it. */
export type Files = Readonly<Record<string, string>>;

/** Where the code being written is, which decides how it reaches the shared names. */
export interface Around {
  readonly inMain: boolean;
  readonly isAsync: boolean;
}

/** Names that a statement anywhere in here sets again, in functions made here too. */
export function namesWritten(statements: readonly Statement[]): Set<string> {
  const written = new Set<string>();
  JSON.stringify(statements, (_key, value: Statement | undefined) => {
    if (value?.kind === "write") {
      written.add(value.name);
    }

    return value;
  });
  return written;
}

/** Every statement of a body in order, without those of the functions made in it. */
export function ownStatements(
  statements: readonly Statement[],
): readonly Statement[] {
  return statements.flatMap((one) => [
    one,
    ...(one.kind === "store"
      ? []
      : blocksOf(one).flatMap((block) => ownStatements(block))),
  ]);
}

const LETTERS = "abcdefghijklmnopqrstuvw";

/** suss says which requests a function sends, and the method tells them apart. */
const METHODS = ["get", "post", "put", "delete", "patch", "head"] as const;

export abstract class Writer {
  protected around: Around = { inMain: false, isAsync: false };
  protected readonly written: ReadonlySet<string>;
  private readonly functions = new Map<string, Func>();
  private readonly shared: ReadonlySet<string>;
  private readonly topLevel: ReadonlySet<string>;
  private lines: string[] = [];
  private level = 0;
  private paths = 0;
  private requests = 0;

  constructor(
    protected readonly program: Program,
    private readonly indent: string,
  ) {
    this.shared = new Set(program.outer.map(({ name }) => name));
    this.topLevel = new Set(program.functions.map(({ name }) => name));
    this.written = namesWritten([
      ...program.functions.flatMap(({ body }) => body),
      ...program.main.body,
    ]);
    program.functions.forEach((one) => this.functions.set(one.name, one));
  }

  abstract files(): Files;

  protected abstract sharedName(name: string): string;
  protected abstract topLevelCall(name: string): string;
  protected abstract innerCall(name: string): string;
  protected abstract callOf(
    callee: Func,
    called: string,
    call: Call,
    args: readonly string[],
    job: Job | null,
  ): string;
  protected abstract object(url: string): string;
  protected abstract copy(thing: string): string;
  protected abstract field(thing: string): string;
  protected abstract either(one: string, other: string): string;
  protected abstract test(test: Test): string;
  protected abstract declare(name: string, value: string): void;
  protected abstract set(target: string, value: string): void;
  protected abstract send(path: string): void;
  protected abstract callAlone(call: string): void;
  protected abstract runJob(name: string): void;
  protected abstract branch(
    test: Test,
    body: () => void,
    otherwise: (() => void) | null,
  ): void;
  protected abstract loop(body: () => void): void;
  protected abstract guard(body: () => void, caught: () => void): void;
  protected abstract fail(): void;
  protected abstract check(): void;
  protected abstract wait(): void;
  protected abstract giveBack(value: string): void;
  protected abstract define(made: Func): void;
  protected abstract store(keeper: Keeper, body: readonly Statement[]): void;
  protected abstract runStored(): void;
  protected abstract handOver(name: string): void;

  /** The lines that `work` writes, as a file or as a piece of one. */
  protected captured(work: () => void): string {
    const { lines, level } = this;
    this.lines = [];
    this.level = 0;
    work();
    const written = this.lines.join("\n");
    this.lines = lines;
    this.level = level;
    return written;
  }

  /** Adds a line. A function written inside an expression makes it several. */
  protected line(text = ""): void {
    for (const one of text.split("\n")) {
      this.lines.push(one === "" ? "" : this.indent.repeat(this.level) + one);
    }
  }

  protected deeper(work: () => void): void {
    this.level += 1;
    work();
    this.level -= 1;
  }

  protected within(around: Partial<Around>, work: () => void): void {
    const before = this.around;
    this.around = { ...before, ...around };
    work();
    this.around = before;
  }

  protected path(): string {
    const at = this.paths;
    this.paths += 1;
    const round = Math.floor(at / LETTERS.length);
    return `"/${LETTERS[at % LETTERS.length]}${round === 0 ? "" : round}"`;
  }

  protected httpMethod(): string {
    const at = this.requests;
    this.requests += 1;
    return METHODS[at % METHODS.length] ?? "get";
  }

  /** `"/a"` for a path that is there from the start, and nothing for an object made later. */
  protected starting(starts: Value | null, nothing: string): string {
    return starts === null ? nothing : this.value(starts);
  }

  protected name(name: string): string {
    return this.shared.has(name) ? this.sharedName(name) : name;
  }

  protected value(value: Value): string {
    return value.for === "text"
      ? this.text(value.value)
      : this.thing(value.value);
  }

  protected text(text: Text): string {
    if (text.kind === "path") {
      return this.path();
    }

    if (text.kind === "name") {
      return this.name(text.name);
    }

    if (text.kind === "field") {
      return this.field(this.thing(text.of));
    }

    if (text.kind === "result") {
      return this.call(text.call);
    }

    if (text.kind === "longer") {
      return `${this.text(text.text)} + "/x"`;
    }

    const one = this.text(text.one);
    return this.either(one, this.text(text.other));
  }

  protected thing(thing: Thing): string {
    if (thing.kind === "object") {
      return this.object(this.text(thing.url));
    }

    if (thing.kind === "copy") {
      return this.copy(this.thing(thing.of));
    }

    return thing.kind === "name"
      ? this.name(thing.name)
      : this.call(thing.call);
  }

  protected call(call: Call): string {
    const callee = this.functions.get(call.to);
    if (callee === undefined) {
      throw new Error(`nothing here is called ${call.to}`);
    }

    const called = this.topLevel.has(call.to)
      ? this.topLevelCall(call.to)
      : this.innerCall(call.to);
    let job: Job | null = null;
    const args: string[] = [];
    for (const arg of call.args) {
      if (arg.for === "job") {
        job = arg.value;
      } else {
        args.push(this.value(arg));
      }
    }
    return this.callOf(callee, called, call, args, job);
  }

  protected params(func: Func, writeJob: (name: string) => string): string {
    return func.params
      .map((param) => {
        if (param.for === "job") {
          return writeJob(param.name);
        }

        return param.hasDefault ? `${param.name} = ${this.path()}` : param.name;
      })
      .join(", ");
  }

  protected isUsed(keeper: "list", statements: readonly Statement[]): boolean {
    const text = JSON.stringify(statements);
    return (
      text.includes(`"keeper":"${keeper}"`) || text.includes('"runStored"')
    );
  }

  protected body(statements: readonly Statement[]): void {
    for (const statement of statements) {
      const write = Writer.writes[statement.kind] as (
        writer: Writer,
        one: Statement,
      ) => void;
      write(this, statement);
    }
  }

  private static readonly writes: Writes = {
    declare: (writer, { name, value }) =>
      writer.declare(name, writer.value(value)),
    write: (writer, { name, value }) =>
      writer.set(writer.name(name), writer.value(value)),
    writeField: (writer, { of, url }) =>
      writer.set(writer.field(writer.name(of)), writer.text(url)),
    send: (writer, { path }) => writer.send(writer.text(path)),
    call: (writer, { call }) => writer.callAlone(writer.call(call)),
    runJob: (writer, { name }) => writer.runJob(name),
    branch: (writer, { test, body, otherwise }) =>
      writer.branch(
        test,
        () => writer.body(body),
        otherwise.length === 0 ? null : () => writer.body(otherwise),
      ),
    loop: (writer, { body }) => writer.loop(() => writer.body(body)),
    guard: (writer, { body, caught }) =>
      writer.guard(
        () => writer.body(body),
        () => writer.body(caught),
      ),
    fail: (writer) => writer.fail(),
    check: (writer) => writer.check(),
    wait: (writer) => writer.wait(),
    return: (writer, { value }) => writer.giveBack(writer.value(value)),
    define: (writer, { made }) => {
      writer.functions.set(made.name, made);
      writer.define(made);
    },
    store: (writer, { keeper, body }) => writer.store(keeper, body),
    runStored: (writer) => writer.runStored(),
    handOver: (writer, { name }) => writer.handOver(writer.name(name)),
  };
}

type Writes = {
  readonly [K in Statement["kind"]]: (
    writer: Writer,
    statement: Extract<Statement, { kind: K }>,
  ) => void;
};
