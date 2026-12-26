// What a Go function runs when that depends on what its callers pass it,
// or on a variable or a field that a function is stored in later.

import { afterEach, describe, expect, it } from "vitest";

import { goFixture } from "../__fixtures__/goProject.js";
import { GO_MOD, MAIN_FILE, shownReach } from "../__fixtures__/shownReach.js";

import type { GoFixture } from "../__fixtures__/goProject.js";
import type { ShownBody, ShownCall } from "../__fixtures__/shownReach.js";

let fixture: GoFixture | null = null;

afterEach(() => {
  fixture?.remove();
  fixture = null;
});

type Reached = Record<string, ShownBody>;

/** What these functions of `main.go` reach. */
async function reach(
  from: readonly string[],
  source: string,
  others: Record<string, string> = {},
): Promise<Reached> {
  fixture?.remove();
  fixture = await goFixture({
    "go.mod": GO_MOD,
    [MAIN_FILE]: `package main\n${source}`,
    ...others,
  });
  return shownReach(fixture, from);
}

function callIn(reached: Reached, body: string, call: string): ShownCall {
  const found = reached[body]?.calls.find((one) => one.call === call);
  if (found === undefined) {
    throw new Error(`${body} makes no call ${call}`);
  }
  return found;
}

describe("a function variable", () => {
  const WALK = "func(n int) { write(); walk(n - 1) }";

  it("runs the literal it is given after it is declared, and so does the literal itself", async () => {
    for (const declared of ["var walk func(int)", "var walk func(int) = nil"]) {
      const reached = await reach(
        ["handle"],
        `func handle() {
          ${declared}
          walk = ${WALK}
          walk(3)
        }
        func write() {}`,
      );
      expect(callIn(reached, "handle", "walk(3)").runs).toEqual([WALK]);
      expect(callIn(reached, WALK, "walk(n - 1)").runs).toEqual([WALK]);
      expect(Object.keys(reached)).toContain("write");
    }
  });

  it("runs the literal when its type has a name, here or in another package", async () => {
    const steps = { "steps/steps.go": "package steps\n\ntype Step func(int)" };
    for (const [type, imports] of [
      ["Step", "type Step func(int)"],
      ["steps.Step", 'import "example.com/app/steps"'],
    ]) {
      const reached = await reach(
        ["handle"],
        `${imports}
        func handle() {
          var walk ${type}
          walk = ${WALK}
          walk(3)
        }
        func write() {}`,
        steps,
      );
      expect(callIn(reached, "handle", "walk(3)").runs).toEqual([WALK]);
    }
  });

  it("may run any literal that a branch gives it", async () => {
    const reached = await reach(
      ["handle"],
      `func handle(quick bool) {
        var f func()
        if quick {
          f = func() { write() }
        } else {
          f = func() { other() }
        }
        f()
      }
      func write() {}
      func other() {}`,
    );
    expect(callIn(reached, "handle", "f()").runs).toEqual([
      "func() { write() }",
      "func() { other() }",
    ]);
  });

  it("runs what another package assigned to it, beside what its own did", async () => {
    const reached = await reach(
      ["main"],
      `import "example.com/app/hooks"
      func init() { hooks.OnSave = mine }
      func mine() {}
      func main() { hooks.Fire() }`,
      {
        "hooks/hooks.go": `package hooks
          var OnSave func()
          func init() { OnSave = own }
          func own() {}
          func Fire() { OnSave() }`,
      },
    );
    expect(callIn(reached, "Fire", "OnSave()").runs).toHaveLength(2);
    expect(Object.keys(reached)).toEqual(
      expect.arrayContaining(["own", "mine"]),
    );
  });

  it("doesn't run what only a test assigned to it", async () => {
    const reached = await reach(
      ["main"],
      `import "example.com/app/hooks"
      func main() { hooks.Fire() }`,
      {
        "hooks/hooks.go": `package hooks
          var OnSave func()
          func init() { OnSave = own }
          func own() {}
          func Fire() { OnSave() }`,
        "main_test.go": `package main
          import "example.com/app/hooks"
          func fake() {}
          func setUp() { hooks.OnSave = fake }`,
      },
    );
    expect(callIn(reached, "Fire", "OnSave()").runs).toEqual(["own"]);
  });

  it("is marked when it is taken out of an any that has a literal the rules don't follow", async () => {
    const reached = await reach(
      ["handle"],
      `func handle() {
        var f any
        f = func() { write() }
        f.(func())()
      }
      func write() {}`,
    );
    const call = callIn(reached, "handle", "f.(func())()");
    expect(call.runs.length > 0 || call.kept).toBe(true);
  });
});

describe("a function a caller passes in a field of a struct", () => {
  const CALLERS = `
    type Opts struct{ before func() }
    func one() { run(Opts{before: check}) }
    func two() { run(Opts{}) }
    func check() {}`;

  it("is one the call may run, since another caller passes none", async () => {
    const reached = await reach(
      ["two"],
      `func run(o Opts) { o.before() }${CALLERS}`,
    );
    expect(callIn(reached, "run", "o.before()")).toMatchObject({
      runs: ["check"],
      mayVary: true,
    });
  });

  it("is certain where the struct is made in the function that calls it", async () => {
    const reached = await reach(
      ["here"],
      `func here() {
        o := Opts{before: check}
        o.before()
      }${CALLERS}`,
    );
    expect(callIn(reached, "here", "o.before()")).toMatchObject({
      runs: ["check"],
      mayVary: false,
    });
  });

  it("is one of two when the function that is passed the struct sets the field too", async () => {
    const reached = await reach(
      ["two"],
      `func run(o Opts) {
        if o.before == nil { o.before = own }
        o.before()
      }
      func own() {}${CALLERS}`,
    );
    expect(callIn(reached, "run", "o.before()")).toMatchObject({
      runs: expect.arrayContaining(["check", "own"]),
      mayVary: true,
      kept: false,
    });
  });
});

describe("a function in a field that another function writes to", () => {
  const SERVER = `
    type Server struct{ hook func() }
    func check() {}
    func own() {}`;

  it("is one the call may run, beside what a helper that is passed the value puts there", async () => {
    const reached = await reach(
      ["main"],
      `func setup(s *Server) { s.hook = own }
      func main() {
        s := &Server{hook: check}
        setup(s)
        s.hook()
      }${SERVER}`,
    );
    expect(callIn(reached, "main", "s.hook()")).toMatchObject({
      runs: ["check", "own"],
      mayVary: true,
      kept: false,
    });
  });

  it("is one the call may run, and the rest is marked, when a method writes it through its receiver", async () => {
    const reached = await reach(
      ["main"],
      `func (s *Server) Set(fn func()) { s.hook = fn }
      func main() {
        s := &Server{hook: check}
        s.Set(own)
        s.hook()
      }${SERVER}`,
    );
    expect(callIn(reached, "main", "s.hook()")).toMatchObject({
      runs: ["check"],
      mayVary: true,
      kept: true,
    });
  });

  it("is certain when only a nil is written there, or nothing is", async () => {
    for (const close of ["", "func (s *Server) Close() { s.hook = nil }"]) {
      const reached = await reach(
        ["main"],
        `${close}
        func main() {
          s := &Server{hook: check}
          s.hook()
        }${SERVER}`,
      );
      expect(callIn(reached, "main", "s.hook()")).toMatchObject({
        runs: ["check"],
        mayVary: false,
        kept: false,
      });
    }
  });
});

describe("a function that a library's replaces some of the time", () => {
  const PROJECT = `
    func check() {}
    func within(run func()) { run() }`;
  const EITHER = `func pick(verbose bool) func() {
      if verbose { return lib.Trace }
      return check
    }`;
  const possible = { runs: ["check"], mayVary: true, kept: true };

  it("is one the call may run, and the rest is marked, for a variable written twice", async () => {
    for (const other of ["lib.Trace", "lib.Tracer(1)"]) {
      const reached = await reach(
        ["main"],
        `import "example.com/lib"
        func main() {
          step := check
          if len(lib.Args) > 1 { step = ${other} }
          step()
        }${PROJECT}`,
      );
      expect(callIn(reached, "main", "step()")).toMatchObject(possible);
    }
  });

  it("is one the call may run when a helper gives back either", async () => {
    const reached = await reach(
      ["main"],
      `import "example.com/lib"
      ${EITHER}
      func main() { pick(true)() }${PROJECT}`,
    );
    expect(callIn(reached, "main", "pick(true)()")).toMatchObject(possible);
  });

  it("is one a call may pass, and the call of the parameter leaves it to that call", async () => {
    const reached = await reach(
      ["main"],
      `import "example.com/lib"
      ${EITHER}
      func main() { within(pick(true)) }${PROJECT}`,
    );
    expect(callIn(reached, "main", "within(pick(true))")).toMatchObject({
      hands: [[0, ["check"]]],
      mayVary: true,
      kept: false,
    });
    expect(callIn(reached, "within", "run()")).toMatchObject({
      runs: [],
      kept: false,
    });
  });

  it("is certain when the other return is a nil with an error", async () => {
    const reached = await reach(
      ["main"],
      `import "example.com/lib"
      func pick(n int) (func(), error) {
        if n > 1 { return nil, lib.Failed }
        return check, nil
      }
      func main() {
        step, err := pick(1)
        if err != nil { return }
        step()
      }${PROJECT}`,
    );
    expect(callIn(reached, "main", "step()")).toMatchObject({
      runs: ["check"],
      mayVary: false,
      kept: false,
    });
  });

  it("is one the call may run when the other return passes on two results of a library's", async () => {
    for (const other of ["lib.Open()", "s.open()"]) {
      const reached = await reach(
        ["main"],
        `import "example.com/lib"
        type Source struct{ open func() (func(), error) }
        func pick(s Source, fast bool) (func(), error) {
          if fast { return ${other} }
          return check, nil
        }
        func main() {
          step, _ := pick(Source{}, true)
          step()
        }${PROJECT}`,
      );
      expect(callIn(reached, "main", "step()")).toMatchObject(possible);
    }
  });

  it("is one the call may run when a named result is set to either", async () => {
    const pickedBy = async (set: string): Promise<ShownCall> => {
      const reached = await reach(
        ["main"],
        `import "example.com/lib"
        func pick(n int) (step func(), err error) {
          if n > 1 { ${set} }
          return check, nil
        }
        func main() {
          step, _ := pick(1)
          step()
        }${PROJECT}`,
      );
      return callIn(reached, "main", "step()");
    };
    expect(await pickedBy("step = lib.Trace; return")).toMatchObject(possible);
    expect(await pickedBy("return nil, err")).toMatchObject({
      runs: ["check"],
      mayVary: false,
      kept: false,
    });
  });
});

describe("a function used when a field or a parameter has none", () => {
  const SERVER = `
    type Server struct{ hook func() }
    func New() *Server { return &Server{hook: other} }
    func other() {}
    func load() {}`;
  const possible = { runs: ["load"], mayVary: true, kept: true };

  it("is one the call may run for a field, which the constructor can set", async () => {
    for (const body of [
      "step := s.hook; if step == nil { step = load }; step()",
      "step := load; if s.hook != nil { step = s.hook }; step()",
    ]) {
      const reached = await reach(
        ["Server.run"],
        `func (s *Server) run() { ${body} }
        func main() { New().run() }${SERVER}`,
      );
      expect(callIn(reached, "Server.run", "step()")).toMatchObject(possible);
    }
  });

  it("is one the call may run for a struct that is replaced, along with its fields", async () => {
    const reached = await reach(
      ["run"],
      `func run(given Server, replace bool) {
        s := Server{hook: load}
        if replace { s = given }
        s.hook()
      }${SERVER}`,
    );
    expect(callIn(reached, "run", "s.hook()")).toMatchObject({
      runs: ["load"],
      mayVary: true,
    });
  });

  it("is marked for a parameter, whose callers' functions are at their own calls", async () => {
    const defaulted = "if step == nil { step = load }";
    for (const [body, call, expected] of [
      ["step()", "step()", { runs: [], leftToCaller: true, kept: true }],
      ["lib.Do(step)", "lib.Do(step)", { hands: [[0, []]], mayVary: true }],
      [
        "lib.Run(lib.Server{Handler: step})",
        "lib.Server{Handler: step}",
        { hands: [["Handler", []]], mayVary: true },
      ],
    ] as const) {
      const reached = await reach(
        ["one", "two"],
        `import "example.com/lib"
        func run(step func()) { ${defaulted}; ${body} }
        func one() { run(other) }
        func two() { run(nil) }${SERVER}`,
      );
      expect(callIn(reached, "run", call)).toMatchObject(expected);
    }
  });

  it("isn't certain in a variable that can have the parameter too", async () => {
    const reached = await reach(
      ["one"],
      `import "example.com/lib"
      func run(step func()) {
        s := load
        if step != nil { s = step }
        s()
        lib.Do(s)
      }
      func one() { run(other) }${SERVER}`,
    );
    expect(callIn(reached, "run", "s()")).toMatchObject({
      runs: ["load"],
      mayVary: true,
      leftToCaller: true,
    });
    expect(callIn(reached, "run", "lib.Do(s)")).toMatchObject({
      hands: [[0, ["load"]]],
      mayVary: true,
    });
  });

  it("may be passed on from a field that a helper writes to", async () => {
    const reached = await reach(
      ["main"],
      `import "example.com/lib"
      func setup(s *Server) { s.hook = other }
      func main() {
        s := &Server{hook: load}
        setup(s)
        lib.Do(s.hook)
      }${SERVER}`,
    );
    expect(callIn(reached, "main", "lib.Do(s.hook)")).toMatchObject({
      hands: [[0, ["load"]]],
      mayVary: true,
    });
  });

  it("is certain to be passed on when a method or a package's function shares the name of a field written elsewhere", async () => {
    const reached = await reach(
      ["main"],
      `import (
        "example.com/lib"
        "example.com/app/steps"
      )
      type Task struct{ Load func() }
      func setup(t *Task) { t.Load = other }
      type Loader struct{}
      func (l *Loader) Load() {}
      func main() {
        l := &Loader{}
        lib.Do(l.Load)
        lib.Do(steps.Load)
      }${SERVER}`,
      { "steps/steps.go": "package steps\n\nfunc Load() {}" },
    );
    for (const call of ["lib.Do(l.Load)", "lib.Do(steps.Load)"]) {
      expect(callIn(reached, "main", call).mayVary, call).toBe(false);
    }
  });
});

describe("a table or a list with more than the project's named functions in it", () => {
  const PROJECT = `
    func load() {}
    func own() {}
    func auth(next func()) func() { return func() { next() } }`;
  const CLOSURE = "func() { next() }";
  const TABLE = "var table = map[string]func()";

  it("runs the closure a call in it gives back, wherever the call reads it", async () => {
    for (const [table, body, call] of [
      [`${TABLE}{"a": auth(load)}`, "table[key]()", "table[key]()"],
      [
        "var list = []func(){auth(load)}",
        "for _, f := range list { f() }",
        "f()",
      ],
    ] as const) {
      const reached = await reach(
        ["run"],
        `${table}
        func run(key string) { ${body} }${PROJECT}`,
      );
      expect(callIn(reached, "run", call).runs).toContain(CLOSURE);
      expect(callIn(reached, CLOSURE, "next()").runs).toEqual(["load"]);
    }
  });

  it("is marked when an entry is a library's, however it got there", async () => {
    for (const [table, added] of [
      ['{"a": lib.Help, "b": load}', ""],
      ['{"b": load}', 'table["b"] = lib.Help'],
      ['{"b": load}', "table[key] = lib.Help"],
    ]) {
      const reached = await reach(
        ["run"],
        `import "example.com/lib"
        ${TABLE}${table}
        func run(key string) { ${added}; table[key]() }${PROJECT}`,
      );
      expect(callIn(reached, "run", "table[key]()")).toMatchObject({
        runs: ["load"],
        mayVary: true,
        kept: true,
      });
    }
  });

  it("has what is appended to it", async () => {
    const inLoop = async (appended: string, more = ""): Promise<ShownCall> => {
      const reached = await reach(
        ["run"],
        `import "example.com/lib"
        func run() {
          list := []func(){load}
          ${more}
          list = append(list, ${appended})
          for _, f := range list { f() }
        }${PROJECT}`,
      );
      return callIn(reached, "run", "f()");
    };
    expect(await inLoop("own")).toMatchObject({
      runs: ["load", "own"],
      mayVary: false,
      kept: false,
    });
    const possible = { runs: ["load"], mayVary: true, kept: true };
    expect(await inLoop("lib.Help")).toMatchObject(possible);
    expect(await inLoop("others...", "others := []func(){own}")).toMatchObject(
      possible,
    );
  });

  it("doesn't have what is appended to a copy of it", async () => {
    const reached = await reach(
      ["run"],
      `func run() {
        list := []func(){load}
        more := append(list, own)
        for _, f := range list { f() }
        for _, g := range more { g() }
      }${PROJECT}`,
    );
    expect(callIn(reached, "run", "f()").runs).toEqual(["load"]);
    expect(callIn(reached, "run", "g()")).toMatchObject({ kept: true });
  });

  it("may run what a caller put in a list in its struct, and may pass it on", async () => {
    const reached = await reach(
      ["one", "two"],
      `import "example.com/lib"
      type Opts struct{ steps []func() }
      func run(o Opts) {
        for _, step := range o.steps { step() }
        lib.Use(o.steps)
      }
      func one() { run(Opts{steps: []func(){load}}) }
      func two() { run(Opts{steps: []func(){own}}) }${PROJECT}`,
    );
    expect(callIn(reached, "run", "step()")).toMatchObject({
      runs: ["load", "own"],
      mayVary: true,
      kept: false,
    });
    expect(callIn(reached, "run", "lib.Use(o.steps)")).toMatchObject({
      hands: [[0, ["load", "own"]]],
      mayVary: true,
    });
  });
});

describe("what a function's value is followed through", () => {
  const LOAD = "func load() {}";

  it("is certain through a dot import, and through an interface with one implementation", async () => {
    const reached = await reach(
      ["main", "use"],
      `import (
        . "example.com/app/steps"
        "example.com/lib"
      )
      type Store interface{ Save() }
      type Pg struct{}
      func (p *Pg) Save() {}
      type Server struct{ store Store }
      func use(s Server) { lib.Do(s.store.Save) }
      func main() {
        step := Load
        step()
      }`,
      { "steps/steps.go": "package steps\n\nfunc Load() {}" },
    );
    expect(callIn(reached, "main", "step()")).toMatchObject({
      runs: ["Load"],
      mayVary: false,
      kept: false,
    });
    expect(callIn(reached, "use", "lib.Do(s.store.Save)")).toMatchObject({
      hands: [[0, ["Pg.Save"]]],
      mayVary: false,
    });
  });

  it("is one the call may run beside a method of an interface nothing here implements", async () => {
    const reached = await reach(
      ["run"],
      `type Store interface{ Save() }
      func run(s Store, save bool) {
        step := load
        if save { step = s.Save }
        step()
      }
      ${LOAD}`,
    );
    expect(callIn(reached, "run", "step()")).toMatchObject({
      runs: ["load"],
      mayVary: true,
      kept: true,
    });
  });

  it("is one the call may run when a named result also takes one of a library's two results", async () => {
    const reached = await reach(
      ["main"],
      `import "example.com/lib"
      func open(find bool) (step func(), err error) {
        step = load
        if find { step, err = lib.Find() }
        return
      }
      func main() { step, _ := open(true); step() }
      ${LOAD}`,
    );
    expect(callIn(reached, "main", "step()")).toMatchObject({
      runs: ["load"],
      mayVary: true,
      kept: true,
    });
  });

  it("is certain for a named result that a literal is written to, though it starts as nil", async () => {
    const reached = await reach(
      ["main"],
      `func open() (step func(), err error) {
        step = func() { load() }
        step()
        return
      }
      func main() { step, _ := open(); step() }
      ${LOAD}`,
    );
    for (const body of ["open", "main"]) {
      expect(callIn(reached, body, "step()"), body).toMatchObject({
        runs: ["func() { load() }"],
        mayVary: false,
        kept: false,
      });
    }
  });

  it("may be what a library's struct has, and a default in the project's own struct leaves no mark", async () => {
    const reached = await reach(
      ["main", "run"],
      `import "example.com/lib"
      type Opts struct{ before func() }
      func use(o Opts) {}
      func run(step func()) {
        if step == nil { step = load }
        use(Opts{before: step})
      }
      func main() {
        step := load
        if lib.Verbose { step = lib.Trace }
        lib.Serve(lib.Server{Handler: step})
      }
      ${LOAD}`,
    );
    expect(callIn(reached, "main", "lib.Server{Handler: step}")).toMatchObject({
      hands: [["Handler", ["load"]]],
      mayVary: true,
    });
    expect(callIn(reached, "run", "Opts{before: step}")).toMatchObject({
      hands: [],
      mayVary: false,
    });
  });
});

describe("a function a helper passes on for its caller", () => {
  const IMPORTS = 'import "example.com/lib"';
  const TWO_CALLERS = `
    func login() { check(userSecret) }
    func hook() { check(hookSecret) }
    func userSecret() {}
    func hookSecret() {}`;

  it("isn't mixed with what another caller passes when the helper wraps it", async () => {
    for (const body of [
      "lib.Parse(wrap(fn))",
      "wrapped := wrap(fn); lib.Parse(wrapped)",
    ]) {
      const reached = await reach(
        ["login"],
        `${IMPORTS}
        func wrap(fn func()) func() { return func() { fn() } }
        func check(fn func()) { ${body} }${TWO_CALLERS}`,
      );
      expect(Object.keys(reached)).toContain("userSecret");
      expect(Object.keys(reached)).not.toContain("hookSecret");
    }
  });

  it("isn't mixed when the helper puts it in a library's struct", async () => {
    for (const body of [
      "lib.Serve(&lib.Server{Handler: fn})",
      "s := &lib.Server{Handler: fn}; s.Run()",
      "s := &lib.Server{}; s.Handler = fn; s.Run()",
    ]) {
      const reached = await reach(
        ["login"],
        `${IMPORTS}
        func check(fn func()) { ${body} }${TWO_CALLERS}`,
      );
      expect(Object.keys(reached)).toContain("userSecret");
      expect(Object.keys(reached)).not.toContain("hookSecret");
    }
  });

  it("may be passed on when it comes out of a struct each caller makes", async () => {
    const reached = await reach(
      ["login"],
      `${IMPORTS}
      type Opts struct{ fn func() }
      func check(o Opts) { lib.Do(o.fn) }
      func login() { check(Opts{fn: userSecret}) }
      func hook() { check(Opts{fn: hookSecret}) }
      func userSecret() {}
      func hookSecret() {}`,
    );
    expect(callIn(reached, "check", "lib.Do(o.fn)")).toMatchObject({
      hands: [[0, ["userSecret", "hookSecret"]]],
      mayVary: true,
    });
  });
});

describe("a closure that calls what the function around it was passed", () => {
  const AUTH = `
    func auth(next func()) func() { return func() { next() } }
    func list() {}`;
  const CLOSURE = "func() { next() }";

  it("may run what any caller passed when the run starts at the closure", async () => {
    const reached = await reach(
      [CLOSURE],
      `${AUTH}
      func routes() { auth(list); auth(show) }
      func show() {}`,
    );
    expect(callIn(reached, CLOSURE, "next()")).toMatchObject({
      runs: ["list", "show"],
      mayVary: true,
      leftToCaller: false,
    });
  });

  it("says how many functions callers pass when that is more than ten", async () => {
    const names = Array.from({ length: 11 }, (_, at) => `show${at}`);
    const reached = await reach(
      [CLOSURE],
      `${AUTH}
      func routes() { ${names.map((name) => `auth(${name})`).join("; ")} }
      ${names.map((name) => `func ${name}() {}`).join("\n")}`,
    );
    expect(callIn(reached, CLOSURE, "next()")).toMatchObject({
      runs: [],
      passedByCallers: 11,
      kept: true,
    });
  });

  it("may run it when another function made the closure", async () => {
    const reached = await reach(
      ["later"],
      `var handler = auth(list)
      func later() { handler() }${AUTH}`,
    );
    expect(callIn(reached, CLOSURE, "next()")).toMatchObject({
      runs: ["list"],
      mayVary: true,
    });
  });

  it("leaves it to the function that both makes the closure and runs it", async () => {
    const reached = await reach(
      ["one"],
      `func one() { auth(list)() }
      func two() { auth(show)() }
      func show() {}${AUTH}`,
    );
    expect(callIn(reached, CLOSURE, "next()")).toMatchObject({
      runs: [],
      leftToCaller: true,
    });
    expect(Object.keys(reached)).toContain("list");
    expect(Object.keys(reached)).not.toContain("show");
  });
});

describe("a field that a helper sets on the struct it is passed", () => {
  it("is read by a later call in the function that passed it", async () => {
    const reached = await reach(
      ["main"],
      `import "example.com/lib"
      func setup(root *lib.Command) { root.Run = serve }
      func main() {
        root := &lib.Command{}
        setup(root)
        root.Execute()
      }
      func serve() {}`,
    );
    expect(callIn(reached, "main", "root.Execute()").hands).toEqual([
      ["Run", ["serve"]],
    ]);
  });
});

describe("a method that a built value's type declares over an embedded one", () => {
  it("is the only one that runs, however the value was made", async () => {
    for (const [made, call] of [
      ["b := Both{}", "b.Run()"],
      ["b := &Both{}", "b.Run()"],
      ["b := new(Both)", "b.Run()"],
      ["var b Both", "b.Run()"],
      ["", "newBoth().Run()"],
    ] as const) {
      const reached = await reach(
        ["main"],
        `type Deep struct{}
        func (Deep) Run() {}
        type Middle struct{ Deep }
        type Near struct{}
        func (Near) Run() {}
        type Both struct{ Middle; Near }
        func newBoth() *Both { return &Both{} }
        func main() { ${made}\n${call} }`,
      );
      expect(callIn(reached, "main", call).runs).toEqual(["Near.Run"]);
    }
  });
});
