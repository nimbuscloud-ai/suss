/** Writes a program in Python, where a function that is passed on needs a `def` of its own first. */

import { type Files, ownStatements, Writer } from "./writer.js";

import type {
  Call,
  Func,
  Job,
  Keeper,
  Program,
  Statement,
  Test,
} from "./program.js";

const TOOLKIT = ["check", "flag", "later", "pause", "touch"];

class PythonWriter extends Writer {
  private jobsMade = 0;

  constructor(program: Program) {
    super(program, "    ");
  }

  private get isClass(): boolean {
    return this.program.style === "class";
  }

  private get jobs(): string {
    const { inMain } = this.around;
    return this.isClass && !(inMain && this.program.isSplit)
      ? "self.jobs"
      : "jobs";
  }

  files(): Files {
    const { isSplit, functions, main } = this.program;
    if (!isSplit) {
      return { "main.py": this.file(() => this.whole(), "") };
    }

    const state = this.file(() => this.state(), "");
    const names = functions.map(({ name }) => name).join(", ");
    const from = this.isClass ? "State" : names;
    const rest = this.file(() => {
      if (this.isClass) {
        this.line("state = State()");
      }

      if (this.isUsed("list", main.body)) {
        this.line("jobs = []");
      }

      this.mainFunction();
    }, `from state import ${from}\n`);
    return { "state.py": state, "main.py": rest };
  }

  private file(work: () => void, imports: string): string {
    const text = this.captured(work);
    const used = TOOLKIT.filter((one) => text.includes(`${one}(`));
    const head = [
      text.includes("asyncio.") ? "import asyncio\n" : "",
      text.includes("httpx.") ? "import httpx\n" : "",
      used.length === 0 ? "" : `from toolkit import ${used.join(", ")}\n`,
      imports,
    ].join("");
    return `${head}${head === "" ? "" : "\n"}${text.trim()}\n`;
  }

  private whole(): void {
    const { functions, main, startsItself } = this.program;
    if (!this.isClass) {
      this.variables([...functions.flatMap(({ body }) => body), ...main.body]);
      functions.forEach((one) => this.topLevelFunction(one));
      this.mainFunction();
      return;
    }

    this.classOf("Worker", [...functions, main]);
    if (startsItself) {
      this.start("Worker().main()");
    }
  }

  private start(call: string): void {
    this.line();
    this.line();
    this.line(this.program.main.isAsync ? `asyncio.run(${call})` : call);
  }

  private state(): void {
    const { functions } = this.program;
    if (this.isClass) {
      this.classOf("State", functions);
      return;
    }

    this.variables(functions.flatMap(({ body }) => body));
    functions.forEach((one) => this.topLevelFunction(one));
  }

  private variables(users: readonly Statement[]): void {
    for (const { name, starts } of this.program.outer) {
      this.line(`${name} = ${this.starting(starts, "None")}`);
    }
    if (this.isUsed("list", users)) {
      this.line("jobs = []");
    }
  }

  private topLevelFunction(func: Func): void {
    this.line();
    this.line();
    this.function(func, []);
  }

  private mainFunction(): void {
    const { main, startsItself } = this.program;
    this.within({ inMain: true }, () => this.topLevelFunction(main));
    if (startsItself) {
      this.start("main()");
    }
  }

  private classOf(name: string, methods: readonly Func[]): void {
    this.line(`class ${name}:`);
    this.deeper(() => {
      this.line("def __init__(self):");
      this.deeper(() => {
        for (const { name: field, starts } of this.program.outer) {
          this.line(`self.${field} = ${this.starting(starts, "None")}`);
        }
        if (
          this.isUsed(
            "list",
            methods.flatMap(({ body }) => body),
          )
        ) {
          this.line("self.jobs = []");
        }
      });
      for (const method of methods) {
        this.line();
        this.function(method, ["self"]);
      }
    });
  }

  private function(func: Func, first: readonly string[]): void {
    const params = [...first, this.params(func, (name) => name)]
      .filter((one) => one !== "")
      .join(", ");
    this.line(`${func.isAsync ? "async " : ""}def ${func.name}(${params}):`);
    this.functionBody(
      func.body,
      func.params.map(({ name }) => name),
      func.isAsync,
    );
  }

  /** A function has to say which of the names it writes belong to the code around it. */
  private functionBody(
    body: readonly Statement[],
    params: readonly string[],
    isAsync: boolean,
  ): void {
    const own = ownStatements(body);
    const declared = new Set([
      ...params,
      ...own.flatMap((one) => (one.kind === "declare" ? [one.name] : [])),
    ]);
    const written = new Set(
      own.flatMap((one) => (one.kind === "write" ? [one.name] : [])),
    );
    const foreign = [...written].filter((name) => !declared.has(name));
    const shared = new Set(this.program.outer.map(({ name }) => name));
    this.within({ isAsync }, () =>
      this.deeper(() => {
        const globals = foreign.filter((name) => shared.has(name));
        const locals = foreign.filter((name) => !shared.has(name));
        if (globals.length > 0 && !this.isClass) {
          this.line(`global ${globals.join(", ")}`);
        }

        if (locals.length > 0) {
          this.line(`nonlocal ${locals.join(", ")}`);
        }

        this.bodyOrPass(() => this.body(body));
      }),
    );
  }

  private bodyOrPass(work: () => void): void {
    const text = this.captured(work);
    this.line(text === "" ? "pass" : text);
  }

  private inner(body: () => void): void {
    this.deeper(() => this.bodyOrPass(body));
  }

  /** Writes the function, and gives its name. */
  private jobFunction(body: readonly Statement[]): string {
    this.jobsMade += 1;
    const name = `job${this.jobsMade}`;
    this.line(`def ${name}():`);
    this.functionBody(body, [], false);
    return name;
  }

  protected sharedName(name: string): string {
    return this.isClass ? `self.${name}` : name;
  }

  protected topLevelCall(name: string): string {
    if (!this.isClass) {
      return name;
    }

    return this.around.inMain && this.program.isSplit
      ? `state.${name}`
      : `self.${name}`;
  }

  protected innerCall(name: string): string {
    return name;
  }

  /** Without a task around it, an async call that nobody waits for never runs in Python. */
  protected callOf(
    { isAsync }: Func,
    called: string,
    { waits }: Call,
    args: readonly string[],
    job: Job | null,
  ): string {
    const all = job === null ? args : [...args, this.jobFunction(job.body)];
    const call = `${called}(${all.join(", ")})`;
    if (!isAsync || !this.around.isAsync) {
      return call;
    }

    return waits ? `await ${call}` : `asyncio.create_task(${call})`;
  }

  protected object(url: string): string {
    return `{"url": ${url}}`;
  }

  protected copy(thing: string): string {
    return `dict(${thing})`;
  }

  protected field(thing: string): string {
    return `${thing.startsWith("await ") ? `(${thing})` : thing}["url"]`;
  }

  protected either(one: string, other: string): string {
    return `(${one} if flag() else ${other})`;
  }

  protected test(test: Test): string {
    return test.kind === "flag" ? "flag()" : `${this.name(test.name)} is None`;
  }

  protected declare(name: string, value: string): void {
    this.line(`${name} = ${value}`);
  }

  protected set(target: string, value: string): void {
    this.line(`${target} = ${value}`);
  }

  protected send(path: string): void {
    this.line(`httpx.${this.httpMethod()}(${path})`);
  }

  protected callAlone(call: string): void {
    this.line(call);
  }

  protected runJob(name: string): void {
    this.line(`${name}()`);
  }

  protected branch(
    test: Test,
    body: () => void,
    otherwise: (() => void) | null,
  ): void {
    this.line(`if ${this.test(test)}:`);
    this.inner(body);
    if (otherwise !== null) {
      this.line("else:");
      this.inner(otherwise);
    }
  }

  protected loop(body: () => void): void {
    this.line("while flag():");
    this.inner(body);
  }

  protected guard(body: () => void, caught: () => void): void {
    this.line("try:");
    this.inner(body);
    this.line("except Exception:");
    this.inner(caught);
  }

  protected fail(): void {
    this.line('raise RuntimeError("stop")');
  }

  protected check(): void {
    this.line("check()");
  }

  protected wait(): void {
    this.line("await pause()");
  }

  protected giveBack(value: string): void {
    this.line(`return ${value}`);
  }

  protected define(made: Func): void {
    this.function(made, []);
  }

  /** A timer needs the running loop, which only an async function has for sure. */
  protected store(keeper: Keeper, body: readonly Statement[]): void {
    const job = this.jobFunction(body);
    if (keeper === "list") {
      this.line(`${this.jobs}.append(${job})`);
      return;
    }

    this.line(
      keeper === "timer" && this.around.isAsync
        ? `asyncio.get_running_loop().call_soon(${job})`
        : `later(${job})`,
    );
  }

  protected runStored(): void {
    this.line(`for job in ${this.jobs}:`);
    this.deeper(() => this.line("job()"));
  }

  protected handOver(name: string): void {
    this.line(`touch(${name})`);
  }
}

export const inPython = (program: Program): Files =>
  new PythonWriter(program).files();
