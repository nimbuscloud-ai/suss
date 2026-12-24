/** Writes a program in JavaScript. The files end in `.ts`, which is how most projects write it. */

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

const TOOLKIT = ["check", "flag", "later", "pause", "touch"];

const STORE: Record<Keeper, (jobs: string, job: string) => string> = {
  list: (jobs, job) => `${jobs}.push(${job});`,
  timer: (_jobs, job) => `setTimeout(${job}, 0);`,
  library: (_jobs, job) => `later(${job});`,
};

class JavaScriptWriter extends Writer {
  constructor(program: Program) {
    super(program, "  ");
  }

  private get isClass(): boolean {
    return this.program.style === "class";
  }

  /** The jobs of `main` are its file's own when the rest has another file. */
  private get jobs(): string {
    const { inMain } = this.around;
    return this.isClass && !(inMain && this.program.isSplit)
      ? "this.jobs"
      : "jobs";
  }

  files(): Files {
    const { isSplit, functions, main } = this.program;
    if (!isSplit) {
      return {
        "main.ts": this.file(() => this.whole(), ""),
      };
    }

    const state = this.file(() => this.state(), "");
    const names = functions.map(({ name }) => name).join(", ");
    const from = this.isClass ? "State" : names;
    const rest = this.file(() => {
      if (this.isClass) {
        this.line("const state = new State();");
      }

      if (this.isUsed("list", main.body)) {
        this.line("const jobs = [];");
      }

      this.line();
      this.mainFunction();
    }, `import { ${from} } from "./state.js";\n`);
    return { "state.ts": state, "main.ts": rest };
  }

  private file(work: () => void, imports: string): string {
    const text = this.captured(work);
    const used = TOOLKIT.filter((one) => text.includes(`${one}(`));
    const toolkit =
      used.length === 0
        ? ""
        : `import { ${used.join(", ")} } from "toolkit";\n`;
    const head = toolkit + imports;
    return `${head}${head === "" ? "" : "\n"}${text.trim()}\n`;
  }

  private whole(): void {
    const { functions, main, startsItself } = this.program;
    if (!this.isClass) {
      this.variables([...functions.flatMap(({ body }) => body), ...main.body]);
      functions.forEach((one) => this.topLevelFunction(one, ""));
      this.mainFunction();
      return;
    }

    this.classOf("Worker", [...functions, main]);
    if (startsItself) {
      this.line();
      this.line("new Worker().main();");
    }
  }

  private state(): void {
    const { functions } = this.program;
    if (this.isClass) {
      this.classOf("State", functions);
      return;
    }

    this.variables(functions.flatMap(({ body }) => body));
    functions.forEach((one) => this.topLevelFunction(one, "export "));
  }

  private variables(users: readonly Statement[]): void {
    for (const { name, starts } of this.program.outer) {
      const keyword = this.written.has(name) ? "let" : "const";
      this.line(`${keyword} ${name} = ${this.starting(starts, "null")};`);
    }
    if (this.isUsed("list", users)) {
      this.line("const jobs = [];");
    }

    this.line();
  }

  private topLevelFunction(func: Func, before: string): void {
    this.line(`${before}${this.header(func, "function ")}`);
    this.rest(func, "}");
    this.line();
  }

  private mainFunction(): void {
    const { main, startsItself } = this.program;
    this.within({ inMain: true }, () =>
      this.topLevelFunction(main, startsItself ? "" : "export "),
    );
    if (startsItself) {
      this.line("main();");
    }
  }

  private classOf(name: string, methods: readonly Func[]): void {
    const { startsItself, isSplit, outer } = this.program;
    this.line(`${startsItself && !isSplit ? "" : "export "}class ${name} {`);
    this.deeper(() => {
      for (const { name: field, starts } of outer) {
        this.line(`${field} = ${this.starting(starts, "null")};`);
      }
      if (
        this.isUsed(
          "list",
          methods.flatMap(({ body }) => body),
        )
      ) {
        this.line("jobs = [];");
      }

      for (const method of methods) {
        this.line();
        this.line(this.header(method, ""));
        this.rest(method, "}");
      }
    });
    this.line("}");
  }

  private header(func: Func, keyword: string): string {
    const params = this.params(func, (name) => name);
    return `${func.isAsync ? "async " : ""}${keyword}${func.name}(${params}) {`;
  }

  /** A function's body and what closes it. */
  private rest({ isAsync, body }: Func, end: string): void {
    this.within({ isAsync }, () => this.deeper(() => this.body(body)));
    this.line(end);
  }

  private arrow(body: readonly Statement[]): string {
    return this.captured(() => {
      this.line("() => {");
      this.within({ isAsync: false }, () => this.deeper(() => this.body(body)));
      this.line("}");
    });
  }

  private block(header: string, body: () => void, end = "}"): void {
    this.line(header);
    this.deeper(body);
    this.line(end);
  }

  protected sharedName(name: string): string {
    return this.isClass ? `this.${name}` : name;
  }

  protected topLevelCall(name: string): string {
    if (!this.isClass) {
      return name;
    }

    return this.around.inMain && this.program.isSplit
      ? `state.${name}`
      : `this.${name}`;
  }

  protected innerCall(name: string): string {
    return name;
  }

  protected callOf(
    { isAsync }: Func,
    called: string,
    { waits }: Call,
    args: readonly string[],
    job: Job | null,
  ): string {
    const all = job === null ? args : [...args, this.arrow(job.body)];
    return `${isAsync && waits ? "await " : ""}${called}(${all.join(", ")})`;
  }

  protected object(url: string): string {
    return `{ url: ${url} }`;
  }

  protected copy(thing: string): string {
    return `{ ...${thing.startsWith("await ") ? `(${thing})` : thing} }`;
  }

  protected field(thing: string): string {
    return /^await |^\{/.test(thing) ? `(${thing}).url` : `${thing}.url`;
  }

  protected either(one: string, other: string): string {
    return `(flag() ? ${one} : ${other})`;
  }

  protected test(test: Test): string {
    return test.kind === "flag" ? "flag()" : `!${this.name(test.name)}`;
  }

  protected declare(name: string, value: string): void {
    this.line(
      `${this.written.has(name) ? "let" : "const"} ${name} = ${value};`,
    );
  }

  protected set(target: string, value: string): void {
    this.line(`${target} = ${value};`);
  }

  protected send(path: string): void {
    const method = this.httpMethod().toUpperCase();
    const options = method === "GET" ? "" : `, { method: "${method}" }`;
    this.line(
      `${this.around.isAsync ? "await " : ""}fetch(${path}${options});`,
    );
  }

  protected callAlone(call: string): void {
    this.line(`${call};`);
  }

  protected runJob(name: string): void {
    this.line(`${name}();`);
  }

  protected branch(
    test: Test,
    body: () => void,
    otherwise: (() => void) | null,
  ): void {
    this.line(`if (${this.test(test)}) {`);
    this.deeper(body);
    if (otherwise !== null) {
      this.line("} else {");
      this.deeper(otherwise);
    }

    this.line("}");
  }

  protected loop(body: () => void): void {
    this.block("while (flag()) {", body);
  }

  protected guard(body: () => void, caught: () => void): void {
    this.block("try {", body, "} catch {");
    this.deeper(caught);
    this.line("}");
  }

  protected fail(): void {
    this.line('throw new Error("stop");');
  }

  protected check(): void {
    this.line("check();");
  }

  protected wait(): void {
    this.line("await pause();");
  }

  protected giveBack(value: string): void {
    this.line(`return ${value};`);
  }

  protected define(made: Func): void {
    const params = this.params(made, (name) => name);
    this.line(
      `const ${made.name} = ${made.isAsync ? "async " : ""}(${params}) => {`,
    );
    this.rest(made, "};");
  }

  protected store(keeper: Keeper, body: readonly Statement[]): void {
    this.line(STORE[keeper](this.jobs, this.arrow(body)));
  }

  protected runStored(): void {
    this.line(`${this.jobs}.forEach((job) => job());`);
  }

  protected handOver(name: string): void {
    this.line(`touch(${name});`);
  }
}

export const inJavaScript = (program: Program): Files =>
  new JavaScriptWriter(program).files();
