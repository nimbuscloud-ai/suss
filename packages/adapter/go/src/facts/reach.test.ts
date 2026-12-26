// What Go's facts let the shared rules reach from a function or a file:
// function literals, package variables set by a call, goroutines, and
// methods an embedding type declares again.

import { afterEach, describe, expect, it } from "vitest";

import { goFixture } from "../__fixtures__/goProject.js";
import {
  MAIN_FILE as FILE,
  GO_MOD,
  shownReach,
  THE_FILE,
} from "../__fixtures__/shownReach.js";
import { nodeKey } from "./names.js";

import type { GoFixture } from "../__fixtures__/goProject.js";
import type { ShownBody, ShownCall } from "../__fixtures__/shownReach.js";

let fixture: GoFixture | null = null;

afterEach(() => {
  fixture?.remove();
  fixture = null;
});

/** What `main.go` reaches from the function named `from`, or from the file itself. */
function reachedFrom(
  from: string,
  ...lines: readonly string[]
): Promise<Record<string, ShownBody>> {
  return reachedIn(
    { [FILE]: ["package main", "", ...lines, ""].join("\n") },
    from,
  );
}

/** The same over several files, from each of these functions. */
async function reachedIn(
  files: Record<string, string>,
  ...from: readonly string[]
): Promise<Record<string, ShownBody>> {
  fixture = await goFixture({ "go.mod": GO_MOD, ...files });
  return shownReach(fixture, from);
}

/** Each call of a body with what it runs. */
function runsOf(body: ShownBody | undefined): [string, readonly string[]][] {
  return (body?.calls ?? []).map(({ call, runs }) => [call, runs]);
}

/** Each call of a body, with whether it starts work that runs beside the body. */
function tasksOf(body: ShownBody | undefined): [string, boolean][] {
  return (body?.calls ?? []).map(({ call, startsWork }) => [call, startsWork]);
}

/** Each call of a body that hands functions on, with where it passes each one. */
function handsOf(body: ShownBody | undefined): [string, ShownCall["hands"]][] {
  return (body?.calls ?? [])
    .filter(({ hands }) => hands.length > 0)
    .map(({ call, hands }) => [call, hands]);
}

describe("a call that sets a package variable", () => {
  it("runs as its file loads", async () => {
    const reached = await reachedFrom(
      THE_FILE,
      "var db = open()",
      "",
      "func open() int { return dial() }",
      "",
      "func dial() int { return 1 }",
    );
    expect(Object.keys(reached)).toEqual(["open", "dial", THE_FILE]);
    expect(runsOf(reached[THE_FILE])).toEqual([["open()", ["open"]]]);
  });

  it("is written in no function, so nothing else makes it", async () => {
    await reachedFrom(
      THE_FILE,
      "var db = open()",
      "",
      "func open() int { return 1 }",
    );
    expect(fixture?.db.facts("makesCall")).toEqual([]);
    expect(fixture?.db.facts("callAtLoad")).toHaveLength(1);
  });

  it("leaves a literal it is assigned until something calls it", async () => {
    const reached = await reachedFrom(
      THE_FILE,
      "var later = func() { unused() }",
      "",
      "var now = func() int { return dial() }()",
      "",
      "func dial() int { return 1 }",
      "",
      "func unused() {}",
    );
    expect(Object.keys(reached)).toEqual([
      "func() int { return dial() }",
      "dial",
      THE_FILE,
    ]);
  });
});

describe("a function literal", () => {
  const RETRY = ["", "func retry(run func()) { run() }", "", "func save() {}"];

  it("runs as part of the function it is written in", async () => {
    const reached = await reachedFrom(
      "main",
      "func main() {",
      "\tretry(func() { save() })",
      "}",
      ...RETRY,
    );
    expect(runsOf(reached.main)).toEqual([
      ["retry(func() { save() })", ["retry"]],
      ["save()", ["save"]],
    ]);
    expect(reached["func() { save() }"]?.hasUnit).toBe(false);
    expect(reached.save?.hasUnit).toBe(true);
  });

  it("is a task when a go statement calls it, and a deferred one is not", async () => {
    const reached = await reachedFrom(
      "main",
      "func main() {",
      "\tgo func() { save() }()",
      "\tdefer func() { retry(save) }()",
      "}",
      ...RETRY,
    );
    expect(tasksOf(reached.main)).toEqual([
      ["func() { save() }()", true],
      ["func() { retry(save) }()", false],
      ["retry(save)", false],
    ]);
    expect(reached["func() { save() }"]?.hasUnit).toBe(true);
    expect(reached["func() { retry(save) }"]?.hasUnit).toBe(false);
  });

  it("is a task when it is started by name, or passed to a call that is started", async () => {
    const reached = await reachedFrom(
      "main",
      "func main() {",
      "\twork := func() { save() }",
      "\tgo work()",
      "\tgo retry(func() { retry(save) })",
      "}",
      ...RETRY,
    );
    expect(tasksOf(reached.main)).toEqual([
      ["work()", true],
      ["retry(func() { retry(save) })", true],
    ]);
    expect(runsOf(reached["func() { save() }"])).toEqual([
      ["save()", ["save"]],
    ]);
    expect(reached["func() { retry(save) }"]?.hasUnit).toBe(true);
  });

  it("is a task when a helper in another package starts it, however it does", async () => {
    const reached = await reachedIn(
      {
        "background/background.go": `package background

func Go(fn func()) {
	go func() {
		defer func() { recover() }()
		fn()
	}()
}

func Forward(fn func()) { Go(fn) }

type Pool struct{}

func (p *Pool) Submit(fn func()) { go fn() }
`,
        [FILE]: `package main

import "example.com/app/background"

func main() {
	background.Go(func() { first() })
	background.Forward(func() { second() })
	pool := &background.Pool{}
	pool.Submit(func() { third() })
}

func first() {}

func second() {}

func third() {}
`,
      },
      "main",
    );
    expect(tasksOf(reached.main)).toEqual([
      ["background.Go(func() { first() })", true],
      ["background.Forward(func() { second() })", true],
      ["background.Pool{}", false],
      ["pool.Submit(func() { third() })", true],
    ]);
    expect(Object.keys(reached)).toEqual(
      expect.arrayContaining(["first", "second", "third"]),
    );
  });

  it("is a function of its own when it is stored or returned", async () => {
    const reached = await reachedFrom(
      "main",
      "type job struct{ run func() }",
      "",
      "var jobs []func()",
      "",
      "func main() {",
      "\twork := func() { inName() }",
      "\twork()",
      "\tjobs = append(jobs, func() { inList() })",
      "\tstart(job{run: func() { inField() }})",
      "\thandler()()",
      "}",
      "",
      "func start(j job) { j.run() }",
      "",
      "func handler() func() { return func() { returned() } }",
      "",
      "func inName() {}",
      "",
      "func inList() {}",
      "",
      "func inField() {}",
      "",
      "func returned() {}",
    );
    expect(runsOf(reached.main)).toEqual([
      ["work()", ["func() { inName() }"]],
      ["append(jobs, func() { inList() })", []],
      ["start(job{run: func() { inField() }})", ["start"]],
      ["job{run: func() { inField() }}", []],
      ["handler()()", ["func() { returned() }"]],
      ["handler()", ["handler"]],
    ]);
    expect(runsOf(reached.start)).toEqual([
      ["j.run()", ["func() { inField() }"]],
    ]);
  });

  it("is returned, and not passed on, when it is converted to a function type", async () => {
    const files = {
      "web/web.go": `package web

import (
	"net/http"

	"example.com/app/types"
	"example.com/lib"
)

type Local func()

func Library() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {})
}

func Mine() any { return Local(func() {}) }

func Other() any { return types.Handler(func() {}) }

func Outside() lib.Handler { return lib.Handler(func() {}) }

func Runs() error { return lib.Retry(func() {}) }

func RunsMine() any { return types.Run(func() {}) }

func Passes(mux *http.ServeMux) {
	mux.Handle("/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
}

type Generic[T any] func(T)

func each[T any](fn func(T)) any { return nil }

func MineGeneric() any { return Generic[int](func(int) {}) }

func PassesGeneric() { lib.Use(Generic[int](func(int) {})) }

func RunsGeneric() any { return each[int](func(int) {}) }

func InParens() any { return (func() {}) }

func RunsInParens() { (func() {})() }
`,
      "types/types.go":
        "package types\n\ntype Handler func()\n\nfunc Run(fn func()) any { return nil }\n",
    };
    fixture = await goFixture({ "go.mod": GO_MOD, ...files });
    const inline = [
      "Library",
      "Mine",
      "Other",
      "Outside",
      "Runs",
      "RunsMine",
      "Passes",
      "MineGeneric",
      "PassesGeneric",
      "RunsGeneric",
      "InParens",
      "RunsInParens",
    ].filter((name) => {
      const fn = fixture?.node(
        "web/web.go",
        `func ${name}(`,
        "function_declaration",
      );
      const literal = fn?.descendantsOfType("func_literal")[0];
      return (
        literal !== undefined &&
        literal !== null &&
        fixture?.db.has("inlineFn", [
          nodeKey(fixture.path("web/web.go"), literal),
        ])
      );
    });
    expect(inline).toEqual([
      "Runs",
      "RunsMine",
      "Passes",
      "PassesGeneric",
      "RunsGeneric",
      "RunsInParens",
    ]);
  });
});

describe("a named function a go statement starts", () => {
  it("is reached through a call that is a task, and its argument is read in place", async () => {
    const reached = await reachedFrom(
      "main",
      "func main() {",
      "\tgo worker(load())",
      "\tworker(1)",
      "}",
      "",
      "func worker(jobs int) { save() }",
      "",
      "func load() int { return 1 }",
      "",
      "func save() {}",
    );
    expect(tasksOf(reached.main)).toEqual([
      ["worker(load())", true],
      ["load()", false],
      ["worker(1)", false],
    ]);
    expect(tasksOf(reached.worker)).toEqual([["save()", false]]);
  });

  it("is reached when its type arguments are written out", async () => {
    const reached = await reachedFrom(
      "main",
      "func main() { go work[int](1) }",
      "",
      "func work[T any](jobs T) { save() }",
      "",
      "func save() {}",
    );
    expect(runsOf(reached.main)).toEqual([["work[int](1)", ["work"]]]);
    expect(tasksOf(reached.main)).toEqual([["work[int](1)", true]]);
  });
});

describe("a method an embedding type declares again", () => {
  const TYPES = [
    "type Base struct{}",
    "",
    "func (b Base) Run() { inBase() }",
    "",
    "type Mid struct{ Base }",
    "",
    "type Sub struct{ Mid }",
    "",
    "func (s Sub) Run() { inSub() }",
    "",
    "func inBase() {}",
    "",
    "func inSub() {}",
    "",
  ];

  it("hides the embedded one, one level down", async () => {
    const reached = await reachedFrom(
      "main",
      "type Near struct{ Base }",
      "",
      "func (n *Near) Run() { inNear() }",
      "",
      "func inNear() {}",
      "",
      ...TYPES,
      "func main() {",
      "\tn := &Near{}",
      "\tn.Run()",
      "}",
    );
    expect(Object.keys(reached)).toEqual(["Near.Run", "inNear", "main"]);
  });

  it("hides the embedded one, two levels down", async () => {
    const reached = await reachedFrom(
      "main",
      ...TYPES,
      "func main() {",
      "\ts := Sub{}",
      "\ts.Run()",
      "}",
    );
    expect(Object.keys(reached)).toEqual(["Sub.Run", "inSub", "main"]);
  });

  it("is still reached when the call writes the embedded field", async () => {
    const reached = await reachedFrom(
      "main",
      ...TYPES,
      "func main() {",
      "\ts := Sub{}",
      "\ts.Base.Run()",
      "\ts.Mid.Run()",
      "}",
    );
    expect(runsOf(reached.main)).toEqual([
      ["Sub{}", []],
      ["s.Base.Run()", ["Base.Run"]],
      ["s.Mid.Run()", ["Base.Run"]],
    ]);
    expect(Object.keys(reached)).toEqual(["Base.Run", "inBase", "main"]);
  });

  it("is promoted through a type that declares none", async () => {
    const reached = await reachedFrom(
      "main",
      ...TYPES,
      "func main() {",
      "\tm := Mid{}",
      "\tm.Run()",
      "}",
    );
    expect(Object.keys(reached)).toEqual(["Base.Run", "inBase", "main"]);
  });

  it("isn't passed on when the method is an argument", async () => {
    const reached = await reachedFrom(
      "main",
      ...TYPES,
      "func main() {",
      "\ts := Sub{}",
      "\tlater(s.Run)",
      "}",
      "",
      "func later(run func()) {}",
    );
    expect(Object.keys(reached)).toEqual(["Sub.Run", "inSub", "main", "later"]);
  });

  it("isn't what a method of the embedded type calls on its own receiver", async () => {
    const reached = await reachedFrom(
      "main",
      ...TYPES,
      "func (b Base) Start() { b.Run() }",
      "",
      "func main() {",
      "\ts := Sub{}",
      "\ts.Start()",
      "}",
    );
    expect(runsOf(reached["Base.Start"])).toEqual([["b.Run()", ["Base.Run"]]]);
    expect(Object.keys(reached)).not.toContain("Sub.Run");
  });
});

describe("a method two embedded types have", () => {
  const TYPES = [
    "type Deep struct{}",
    "",
    "func (d Deep) Run() {}",
    "",
    "type Mid struct{ Deep }",
    "",
    "type Near struct{}",
    "",
    "func (n Near) Run() {}",
    "",
    "type Both struct { Mid; Near }",
    "",
  ];

  it("is the one from fewer steps away", async () => {
    const reached = await reachedFrom(
      "main",
      ...TYPES,
      "type Outer struct{ Both }",
      "",
      "func main() {",
      "\tvar b Both",
      "\tb.Run()",
      "\tvar o Outer",
      "\to.Run()",
      "\tb.Mid.Run()",
      "}",
    );
    expect(runsOf(reached.main)).toEqual([
      ["b.Run()", ["Near.Run"]],
      ["o.Run()", ["Near.Run"]],
      ["b.Mid.Run()", ["Deep.Run"]],
    ]);
  });

  it("is that one through an interface too", async () => {
    const reached = await reachedFrom(
      "start",
      ...TYPES,
      "func (n Near) Stop() {}",
      "",
      "type Other struct{}",
      "",
      "func (o Other) Run() {}",
      "",
      "func (o Other) Stop() {}",
      "",
      "type Runner interface { Run(); Stop() }",
      "",
      "func start(r Runner) { r.Run() }",
    );
    expect(runsOf(reached.start)).toEqual([
      ["r.Run()", ["Near.Run", "Other.Run"]],
    ]);
  });

  it("doesn't count toward an interface when a field nearer has its name", async () => {
    const reached = await reachedFrom(
      "start",
      "type Pg struct{}",
      "",
      "func (p Pg) Run(id int) {}",
      "",
      "type Hiding struct { Pg; Run string }",
      "",
      "func (h Hiding) Stop() {}",
      "",
      "type Runner interface { Run(id int) }",
      "",
      "func start(r Runner) { r.Run(1) }",
    );
    expect(reached.start?.calls).toMatchObject([
      { runs: ["Pg.Run"], inDoubt: false },
    ]);
  });
});

describe("a call that may run several functions", () => {
  it("runs each entry of a table, and what a factory returns", async () => {
    const reached = await reachedFrom(
      "main",
      'var steps = map[string]func(){"save": save, "stop": stop}',
      "",
      "func save() {}",
      "",
      "func stop() {}",
      "",
      "func listed() {}",
      "",
      "func handler() func() { return listed }",
      "",
      "func main() {",
      '\tkind := "save"',
      "\tsteps[kind]()",
      "\thandler()()",
      "}",
    );
    expect(runsOf(reached.main)).toEqual([
      ["steps[kind]()", ["save", "stop"]],
      ["handler()()", ["listed"]],
      ["handler()", ["handler"]],
    ]);
  });
});

/** Each call suss found nothing for, with whether the project keeps a function there. */
function unreadCalls(body: ShownBody | undefined): [string, boolean][] {
  return (body?.calls ?? [])
    .filter(({ runs }) => runs.length === 0)
    .map(({ call, kept }) => [call, kept]);
}

describe("a function kept in a slice, a map or a channel", () => {
  const STEPS = [
    "var steps = []func(){load, save}",
    "",
    "func load() {}",
    "",
    "func save() {}",
    "",
  ];

  it("runs where a loop or a computed key takes it out", async () => {
    const reached = await reachedFrom(
      "main",
      ...STEPS,
      "type table map[string]func()",
      "",
      'var named = table{"load": load, "save": save}',
      "",
      "func main() {",
      "\tfor _, step := range steps {",
      "\t\tstep()",
      "\t}",
      '\tkey := "load"',
      "\tnamed[key]()",
      "\tjobs := make(chan func(), 1)",
      "\tjobs <- save",
      "\tjob := <-jobs",
      "\tjob()",
      "}",
    );
    expect(runsOf(reached.main)).toEqual([
      ["step()", ["load", "save"]],
      ["named[key]()", ["load", "save"]],
      ["make(chan func(), 1)", []],
      ["job()", ["save"]],
    ]);
  });

  it("is handed on by a call that is given the list, and not by one that reads its length", async () => {
    const reached = await reachedFrom(
      "main",
      ...STEPS,
      "func main() {",
      "\trunAll(steps)",
      "\tprintln(len(steps))",
      "}",
      "",
      "func runAll(all []func()) {",
      "\tfor _, one := range all {",
      "\t\tone()",
      "\t}",
      "}",
    );
    expect(handsOf(reached.main)).toEqual([
      ["runAll(steps)", [[0, ["load", "save"]]]],
    ]);
    expect(reached.runAll?.calls).toMatchObject([
      { call: "one()", runs: [], leftToCaller: true, kept: false },
    ]);
  });

  it("isn't followed out of a list of structs, or out of a channel a caller made", async () => {
    const reached = await reachedFrom(
      "main",
      ...STEPS,
      "type command struct{ run func() }",
      "",
      "var commands = []command{{run: load}, {run: save}}",
      "",
      "func main() {",
      "\tcommands[0].run()",
      "\twork(nil)",
      "}",
      "",
      "func work(jobs chan func()) {",
      "\tjob := <-jobs",
      "\tjob()",
      "}",
    );
    expect(unreadCalls(reached.main)).toEqual([["commands[0].run()", true]]);
    expect(unreadCalls(reached.work)).toEqual([["job()", true]]);
  });
});

describe("a loop over a function", () => {
  const WALK = [
    "func walk(yield func(int) bool) { yield(1) }",
    "",
    "func each() func(func(int) bool) { return walk }",
    "",
  ];

  it("calls it, whether it is named or a call returns it", async () => {
    const reached = await reachedFrom(
      "main",
      ...WALK,
      "func main() {",
      "\tfor range walk {",
      "\t}",
      "\tfor i := range each() {",
      "\t\tprintln(i)",
      "\t}",
      "}",
    );
    expect(runsOf(reached.main)).toEqual([
      ["range walk", ["walk"]],
      ["i := range each()", ["walk"]],
      ["each()", ["each"]],
      ["println(i)", []],
    ]);
  });

  it("is no call when it goes over a number or a value of some other type", async () => {
    const reached = await reachedFrom(
      "main",
      "func orders() []int { return nil }",
      "",
      "func main() {",
      "\tfor range 3 {",
      "\t}",
      "\tfor range orders() {",
      "\t}",
      "}",
    );
    expect(runsOf(reached.main)).toEqual([["orders()", ["orders"]]]);
  });
});

describe("a function in a struct given to a library", () => {
  const files = {
    [FILE]: `package main

import (
	"example.com/app/run"
	"example.com/cli"
)

var root = &cli.Command{Use: "tool", Run: check}

func newMigrate() *cli.Command { return &cli.Command{Run: migrate} }

func main() {
	root.Add(&cli.Command{Run: func() { serve() }})
	root.Add(newMigrate())
	root.After = report
	root.Execute()
	run.Do(run.Job{Work: mine})
}

func check() {}

func migrate() {}

func serve() {}

func report() {}

func mine() {}
`,
    "run/run.go": `package run

type Job struct{ Work func() }

func Do(job Job) { job.Work() }
`,
  };

  it("is handed on where the struct is written, or by a call on it once a field is set", async () => {
    const reached = await reachedIn(files, THE_FILE, "main");
    expect(handsOf(reached[THE_FILE])).toEqual([
      ['cli.Command{Use: "tool", Run: check}', [["Run", ["check"]]]],
    ]);
    expect(handsOf(reached.newMigrate)).toEqual([
      ["cli.Command{Run: migrate}", [["Run", ["migrate"]]]],
    ]);
    expect(handsOf(reached.main)).toEqual([
      [
        "root.Add(&cli.Command{Run: func() { serve() }})",
        [["After", ["report"]]],
      ],
      [
        "cli.Command{Run: func() { serve() }}",
        [["Run", ["func() { serve() }"]]],
      ],
      ["root.Add(newMigrate())", [["After", ["report"]]]],
      ["root.Execute()", [["After", ["report"]]]],
    ]);
    expect(reached["func() { serve() }"]?.hasUnit).toBe(true);
    expect(Object.keys(reached)).toContain("serve");
  });

  it("isn't when the struct is the project's own, and the call that reads the field runs it", async () => {
    const reached = await reachedIn(files, "main");
    expect(
      handsOf(reached.main).filter(([call]) => call.startsWith("run.")),
    ).toEqual([]);
    expect(runsOf(reached.Do)).toEqual([["job.Work()", ["mine"]]]);
  });
});

describe("a call through an interface that several types implement", () => {
  const STORES = [
    "type Store interface { Save(id int) error }",
    "",
    "type Server struct{ store Store }",
    "",
    "func (s *Server) handle() { s.store.Save(1) }",
    "",
    "type Pg struct{}",
    "",
    "func (p *Pg) Save(id int) error { return written() }",
    "",
    "type Mem struct{}",
    "",
    "func (m Mem) Save(id int) error { return nil }",
    "",
    "func written() error { return nil }",
    "",
  ];

  it("may run the method of each type, and reaches what each one calls", async () => {
    const reached = await reachedFrom("Server.handle", ...STORES);
    expect(runsOf(reached["Server.handle"])).toEqual([
      ["s.store.Save(1)", ["Pg.Save", "Mem.Save"]],
    ]);
    expect(Object.keys(reached)).toContain("written");
  });

  it("leaves out a type whose method takes something else", async () => {
    const reached = await reachedFrom(
      "Server.handle",
      ...STORES,
      "type Files struct{}",
      "",
      "func (f Files) Save(path string) error { return nil }",
    );
    expect(runsOf(reached["Server.handle"])).toEqual([
      ["s.store.Save(1)", ["Pg.Save", "Mem.Save"]],
    ]);
  });

  it("runs the embedding type's own method and not the one it hides", async () => {
    const reached = await reachedFrom(
      "main",
      "type Store interface { Save() }",
      "",
      "type base struct{}",
      "",
      "func (b base) Save() {}",
      "",
      "type Pg struct{ base }",
      "",
      "func (p Pg) Save() {}",
      "",
      "type Mem struct{ Pg }",
      "",
      "func (m Mem) Save() {}",
      "",
      "func open() Store { return nil }",
      "",
      "func main() {",
      "\tvar s Store = open()",
      "\ts.Save()",
      "}",
    );
    expect(runsOf(reached.main)).toEqual([
      ["open()", ["open"]],
      ["s.Save()", ["base.Save", "Pg.Save", "Mem.Save"]],
    ]);
  });
});

describe("a call through an interface that one type implements", () => {
  it("may run something else when that type wraps the interface", async () => {
    const wrapper = (fields: string, call: string): string[] => [
      "type API interface { GetItem(id string) error }",
      "",
      `type traced struct { ${fields} }`,
      "",
      `func (t traced) GetItem(id string) error { return ${call} }`,
      "",
      "func handle(api API) { api.GetItem(id) }",
    ];
    for (const [fields, call] of [
      ["API", "t.API.GetItem(id)"],
      ["inner API", "t.inner.GetItem(id)"],
    ] as const) {
      const reached = await reachedFrom("handle", ...wrapper(fields, call));

      expect(reached.handle?.calls).toMatchObject([
        { runs: ["traced.GetItem"], inDoubt: true },
      ]);
      expect(reached["traced.GetItem"]?.calls).toMatchObject([
        { call, runs: ["traced.GetItem"], inDoubt: true },
      ]);
      fixture?.remove();
    }
  });

  it("may run something else when a type in the method depends on a type argument", async () => {
    const reached = await reachedFrom(
      "publish",
      "type Handler[E any] interface { HandleEvent(e E) error }",
      "",
      "type Created struct{}",
      "",
      "type Deleted struct{}",
      "",
      "type cleanup struct{}",
      "",
      "func (cleanup) HandleEvent(e Deleted) error { return nil }",
      "",
      "func publish(h Handler[Created]) { h.HandleEvent(Created{}) }",
    );
    expect(reached.publish?.calls[0]).toMatchObject({
      runs: ["cleanup.HandleEvent"],
      inDoubt: true,
    });
  });
});

describe("a method promoted from an embedded interface", () => {
  const STORE = [
    "type Store interface { Put(); Get() }",
    "",
    "type Pg struct{}",
    "",
    "func (p Pg) Put() { write() }",
    "",
    "func (p Pg) Get() {}",
    "",
    "func write() {}",
    "",
    "type Server struct{ Store }",
    "",
    "func (s Server) handle() { s.Put() }",
    "",
  ];

  it("runs what the embedded value's method runs", async () => {
    const one = await reachedFrom("Server.handle", ...STORE);
    expect(one["Server.handle"]?.calls).toMatchObject([
      { runs: ["Pg.Put"], inDoubt: false },
    ]);
    expect(Object.keys(one)).toContain("write");
    fixture?.remove();

    const several = await reachedFrom(
      "Server.handle",
      ...STORE,
      "type Mem struct{}",
      "",
      "func (m Mem) Put() {}",
      "",
      "func (m Mem) Get() {}",
    );
    expect(several["Server.handle"]?.calls).toMatchObject([
      { runs: ["Pg.Put", "Mem.Put"], inDoubt: false },
    ]);
  });

  it("is hidden by one the type declares, or gets from fewer steps away", async () => {
    const reached = await reachedFrom(
      "main",
      ...STORE,
      "type Counted struct{ Store }",
      "",
      "func (c Counted) Put() {}",
      "",
      "type Mid struct{ Store }",
      "",
      "type Logged struct{}",
      "",
      "func (l Logged) Put() {}",
      "",
      "type Both struct { Mid; Logged }",
      "",
      "func main() {",
      "\tvar c Counted",
      "\tc.Put()",
      "\tvar b Both",
      "\tb.Put()",
      "}",
    );
    expect(runsOf(reached.main)).toEqual([
      ["c.Put()", ["Counted.Put"]],
      ["b.Put()", ["Logged.Put"]],
    ]);
  });

  it("is a type of the interface that embeds it, and not of the one that is embedded", async () => {
    const reached = await reachedFrom(
      "main",
      ...STORE,
      "type Wide interface { Store; Drop() }",
      "",
      "type Full struct{}",
      "",
      "func (f Full) Put() {}",
      "",
      "func (f Full) Get() {}",
      "",
      "func (f Full) Drop() {}",
      "",
      "type Admin struct{ Wide }",
      "",
      "func main() {",
      "\tvar a Admin",
      "\ta.Put()",
      "}",
    );
    expect(runsOf(reached.main)).toEqual([["a.Put()", ["Full.Put"]]]);
  });
});

describe("a function declared with no body", () => {
  it("isn't a body to read", async () => {
    const reached = await reachedFrom(
      "main",
      "func sum(xs []byte) uint32",
      "",
      "func main() { sum(nil) }",
    );
    expect(runsOf(reached.main)).toEqual([["sum(nil)", []]]);
    expect(Object.keys(reached)).toEqual(["main"]);
  });
});
