/**
 * Writes a program in Ruby. A method can't see the variables of a file, so
 * the shared names are instance variables, of a module or of an object.
 * Ruby has no `await`: a call that nobody waits for runs in a thread.
 */

import { type Files, Writer } from "./writer.js";

import type {
  Call,
  Func,
  Job,
  Keeper,
  Program,
  Statement,
  Test,
} from "./program.js";

const STORE: Record<Keeper, (block: string) => string> = {
  list: (block) => `@jobs << lambda ${block}`,
  timer: (block) => `Thread.new ${block}`,
  library: (block) => `Toolkit.later ${block}`,
};

class RubyWriter extends Writer {
  constructor(program: Program) {
    super(program, "  ");
  }

  private get isClass(): boolean {
    return this.program.style === "class";
  }

  files(): Files {
    const { isSplit, functions, main } = this.program;
    if (!isSplit) {
      return {
        "main.rb": this.file("", () => {
          this.container("Worker", [...functions, main], true, null);
          this.start();
        }),
      };
    }

    const state = this.file("", () =>
      this.container("State", functions, true, null),
    );
    const rest = this.file('require_relative "state"\n', () => {
      this.within({ inMain: true }, () =>
        this.container(
          "Worker",
          [main],
          false,
          this.isClass ? "@state = State.new" : null,
        ),
      );
      this.start();
    });
    return { "state.rb": state, "main.rb": rest };
  }

  private start(): void {
    if (this.program.startsItself) {
      this.line();
      this.line(this.isClass ? "Worker.new.main" : "Worker.main");
    }
  }

  private file(requires: string, work: () => void): string {
    const text = this.captured(work);
    const head = [
      text.includes("Faraday.") ? 'require "faraday"\n' : "",
      text.includes("Toolkit.") ? 'require "toolkit"\n' : "",
      requires,
    ].join("");
    return `${head}${head === "" ? "" : "\n"}${text.trim()}\n`;
  }

  private container(
    name: string,
    methods: readonly Func[],
    hasShared: boolean,
    first: string | null,
  ): void {
    const fields = [
      ...(first === null ? [] : [first]),
      ...(hasShared
        ? this.program.outer.map(
            (one) => `@${one.name} = ${this.starting(one.starts, "nil")}`,
          )
        : []),
      ...(this.isUsed(
        "list",
        methods.flatMap(({ body }) => body),
      )
        ? ["@jobs = []"]
        : []),
    ];
    this.line(`${this.isClass ? "class" : "module"} ${name}`);
    this.deeper(() => {
      if (this.isClass && fields.length > 0) {
        this.block("def initialize", () =>
          fields.forEach((one) => this.line(one)),
        );
      } else {
        fields.forEach((one) => this.line(one));
      }

      methods.forEach((one, i) => {
        if (i > 0 || fields.length > 0) {
          this.line();
        }

        this.method(one);
      });
    });
    this.line("end");
  }

  private method(func: Func): void {
    const params = this.params(func, (name) => `&${name}`);
    const name = `${this.isClass ? "" : "self."}${func.name}`;
    this.block(`def ${name}${params === "" ? "" : `(${params})`}`, () =>
      this.within({ isAsync: func.isAsync }, () => this.body(func.body)),
    );
  }

  private block(header: string, body: () => void): void {
    this.line(header);
    this.deeper(body);
    this.line("end");
  }

  private braces(body: readonly Statement[], params = ""): string {
    return this.captured(() => {
      this.line(`{${params === "" ? "" : ` |${params}|`}`);
      this.within({ isAsync: false }, () => this.deeper(() => this.body(body)));
      this.line("}");
    });
  }

  protected sharedName(name: string): string {
    return `@${name}`;
  }

  protected topLevelCall(name: string): string {
    if (!this.around.inMain || !this.program.isSplit) {
      return name;
    }

    return this.isClass ? `@state.${name}` : `State.${name}`;
  }

  protected innerCall(name: string): string {
    return `${name}.call`;
  }

  protected callOf(
    { isAsync }: Func,
    called: string,
    { waits }: Call,
    args: readonly string[],
    job: Job | null,
  ): string {
    const listed = args.length === 0 ? "" : `(${args.join(", ")})`;
    const block = job === null ? "" : ` ${this.braces(job.body)}`;
    const call = `${called}${listed}${block}`;
    return isAsync && !waits ? `Thread.new { ${call} }` : call;
  }

  protected object(url: string): string {
    return `{ url: ${url} }`;
  }

  protected copy(thing: string): string {
    return `${thing}.dup`;
  }

  protected field(thing: string): string {
    return `${thing}[:url]`;
  }

  protected either(one: string, other: string): string {
    return `(Toolkit.flag ? ${one} : ${other})`;
  }

  protected test(test: Test): string {
    return test.kind === "flag"
      ? "Toolkit.flag"
      : `${this.name(test.name)}.nil?`;
  }

  protected declare(name: string, value: string): void {
    this.line(`${name} = ${value}`);
  }

  protected set(target: string, value: string): void {
    this.line(`${target} = ${value}`);
  }

  protected send(path: string): void {
    this.line(`Faraday.${this.httpMethod()}(${path})`);
  }

  protected callAlone(call: string): void {
    this.line(call);
  }

  protected runJob(name: string): void {
    this.line(`${name}.call`);
  }

  protected branch(
    test: Test,
    body: () => void,
    otherwise: (() => void) | null,
  ): void {
    this.line(`if ${this.test(test)}`);
    this.deeper(body);
    if (otherwise !== null) {
      this.line("else");
      this.deeper(otherwise);
    }

    this.line("end");
  }

  protected loop(body: () => void): void {
    this.block("while Toolkit.flag", body);
  }

  protected guard(body: () => void, caught: () => void): void {
    this.line("begin");
    this.deeper(body);
    this.line("rescue StandardError");
    this.deeper(caught);
    this.line("end");
  }

  protected fail(): void {
    this.line('raise "stop"');
  }

  protected check(): void {
    this.line("Toolkit.check");
  }

  protected wait(): void {
    this.line("Toolkit.pause");
  }

  protected giveBack(value: string): void {
    this.line(`return ${value}`);
  }

  protected define(made: Func): void {
    const params = this.params(made, (name) => name);
    this.line(`${made.name} = lambda ${this.braces(made.body, params)}`);
  }

  protected store(keeper: Keeper, body: readonly Statement[]): void {
    this.line(STORE[keeper](this.braces(body)));
  }

  protected runStored(): void {
    this.line("@jobs.each(&:call)");
  }

  protected handOver(name: string): void {
    this.line(`Toolkit.touch(${name})`);
  }
}

export const inRuby = (program: Program): Files =>
  new RubyWriter(program).files();
