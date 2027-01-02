import { afterAll, describe, expect, it } from "vitest";

import {
  formatConditions,
  linkCallsToSummaries,
  summaryIdentifier,
  unfollowedCallGap,
} from "@suss/behavioral-ir";
import { assembleSummary, reachedUnits } from "@suss/extractor";
import { stateImplementations } from "@suss/resolution";

import {
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";
import { nodeKey } from "../facts/names.js";
import { GO_ENVIRONMENT } from "../stdlib/dispatch.js";
import { goReachedCode } from "./goReachedCode.js";
import { startingBodies } from "./startingBodies.js";

import type { BehavioralSummary, Effect } from "@suss/behavioral-ir";
import type { GoPack } from "../pack.js";
import type { GoNode } from "../parser.js";

afterAll(removePackProjects);

type Invocation = Extract<Effect, { type: "invocation" }>;

/**
 * The summaries of everything a program reaches from `main`, by the name
 * of the unit. A `literal` is one more function the run starts at, by its
 * source text, the way it starts at a handler.
 */
async function reachedIn(
  files: Record<string, string>,
  literal?: string,
  packs: readonly GoPack[] = [GO_ENVIRONMENT],
): Promise<Map<string, BehavioralSummary>> {
  const project = await packProject(files);
  const { db, facts, read } = project;
  stateImplementations(db);
  const code = goReachedCode({ db, facts, read }, project.files(), {
    packs,
  });
  const literals = read.files.flatMap(({ path, root }) =>
    root
      .descendantsOfType("func_literal")
      .flatMap((node) =>
        node?.text === literal && node !== null ? [nodeKey(path, node)] : [],
      ),
  );
  const roots = [...startingBodies(read.files, db), ...literals].map(
    (body) => ({ body, units: [] }),
  );
  const summaries = reachedUnits(code, roots).map(({ structure, stops }) => {
    const summary = assembleSummary(structure);
    summary.gaps.push(...stops.map(unfollowedCallGap));
    return summary;
  });
  linkCallsToSummaries(summaries);
  return new Map(summaries.map((one) => [one.identity.name, one]));
}

function unit(
  units: ReadonlyMap<string, BehavioralSummary>,
  name: string,
): BehavioralSummary {
  const found = units.get(name);
  if (found === undefined) {
    throw new Error(`no unit ${name} among ${[...units.keys()].join(", ")}`);
  }
  return found;
}

function calls(summary: BehavioralSummary): Invocation[] {
  return summary.transitions.flatMap((transition) =>
    transition.effects.filter(
      (effect): effect is Invocation => effect.type === "invocation",
    ),
  );
}

/** The conditions of each environment read in a unit, by the variable. */
function readConditions(summary: BehavioralSummary): Record<string, string> {
  return Object.fromEntries(
    summary.transitions
      .flatMap(({ effects }) => effects)
      .flatMap((effect) =>
        effect.type === "interaction" &&
        effect.interaction.class === "config-read"
          ? [
              [
                effect.interaction.name ?? "",
                formatConditions(effect.preconditions ?? []),
              ],
            ]
          : [],
      ),
  );
}

function callOf(summary: BehavioralSummary, callee: string): Invocation {
  const found = calls(summary).find((effect) => effect.callee === callee);
  if (found === undefined) {
    throw new Error(`no call to ${callee} in ${summary.identity.name}`);
  }
  return found;
}

const STORE = `package main

type Store interface { Save(id int) }

type Pg struct{}
func (p *Pg) Save(id int) { writeRow(id) }

type Server struct { store Store }
func (s *Server) save() { s.store.Save(1) }

func writeRow(id int) {}
`;

const TWO_STORES = `${STORE}
type Mem struct{}
func (m *Mem) Save(id int) {}
`;

describe("the functions a Go program reaches", () => {
  it("gives each one a unit, and links the calls between them", async () => {
    const units = await reachedIn({
      "main.go": `package main

func main() { run(3) }

func run(n int) { step(n) }

func step(n int) {}

func unused() {}
`,
    });
    expect([...units.keys()]).toEqual(["main", "run", "step"]);
    expect(callOf(unit(units, "main"), "run").summary).toBe(
      summaryIdentifier(unit(units, "run")),
    );
    expect(callOf(unit(units, "run"), "step").summary).toBe(
      summaryIdentifier(unit(units, "step")),
    );
  });

  it("starts at init functions and at the calls that set package variables", async () => {
    const units = await reachedIn({
      "main.go": "package main\n\nfunc main() {}\n",
      "config.go": `package main

var settings = load()

func init() { register() }

func load() int { return 1 }

func register() {}
`,
    });
    expect([...units.keys()].sort()).toEqual([
      "config.go",
      "init",
      "load",
      "main",
      "register",
    ]);
    expect(callOf(unit(units, "config.go"), "load").summary).toBe(
      summaryIdentifier(unit(units, "load")),
    );
  });

  it("leaves out conversions and what the language has built in", async () => {
    const units = await reachedIn({
      "main.go": `package main

type ID int

func main() {
	xs := []int{1}
	show(len(xs), ID(7))
}

func show(n int, id ID) {}
`,
    });
    expect(calls(unit(units, "main")).map((effect) => effect.callee)).toEqual([
      "show",
    ]);
  });
});

describe("a method called through an interface", () => {
  it("runs the one type that implements it", async () => {
    const units = await reachedIn({
      "store.go": STORE,
      "main.go":
        "package main\n\nfunc main() { (&Server{store: &Pg{}}).save() }\n",
    });
    const call = callOf(unit(units, "Server.save"), "s.store.Save");
    expect(call.summary).toBe(summaryIdentifier(unit(units, "Pg.Save")));
    expect(call.possibleSummaries).toBeUndefined();
    expect(call.receiverTypes).toBeUndefined();
  });

  it("may run any of the types that implement it, and says how many there are", async () => {
    const units = await reachedIn({
      "store.go": TWO_STORES,
      "main.go": `package main

func main() {
	pick(true).save()
}

func pick(durable bool) *Server {
	if durable {
		return &Server{store: &Pg{}}
	}
	return &Server{store: &Mem{}}
}
`,
    });
    const save = unit(units, "Server.save");
    const call = callOf(save, "s.store.Save");
    expect(call.summary).toBeUndefined();
    expect(call.possibleSummaries).toEqual(
      [unit(units, "Mem.Save"), unit(units, "Pg.Save")].map(summaryIdentifier),
    );
    expect(call.receiverTypes).toBe(2);
    expect(save.gaps).toEqual([]);
  });

  it("says why it stopped when more types implement it than suss follows", async () => {
    const types = Array.from({ length: 11 }, (_, at) => `T${at}`);
    const units = await reachedIn({
      "store.go": STORE,
      "types.go": `package main

${types.map((name) => `type ${name} struct{}\nfunc (t *${name}) Save(id int) {}\n`).join("\n")}
func choose(at int) Store {
	switch at {
${types.map((name, at) => `	case ${at}:\n		return &${name}{}`).join("\n")}
	}
	return &Pg{}
}
`,
      "main.go":
        "package main\n\nfunc main() { (&Server{store: choose(3)}).save() }\n",
    });
    const save = unit(units, "Server.save");
    expect(callOf(save, "s.store.Save").possibleSummaries).toBeUndefined();
    expect(save.gaps.map((gap) => gap.description)).toEqual([
      "The call to s.store.Save may run a method of any of 12 types, and suss follows up to 10. What runs there is missing from this summary",
    ]);
  });
});

describe("work a function starts", () => {
  it("marks the call and gives the literal it runs a unit", async () => {
    const units = await reachedIn({
      "main.go": `package main

func main() {
	go refresh()
	go func() { sync() }()
	report()
}

func refresh() {}
func sync() {}
func report() {}
`,
    });
    const main = unit(units, "main");
    expect(callOf(main, "refresh")).toMatchObject({
      summary: summaryIdentifier(unit(units, "refresh")),
      startsTask: true,
    });
    expect(callOf(main, "main.func1")).toMatchObject({
      summary: summaryIdentifier(unit(units, "main.func1")),
      startsTask: true,
    });
    expect(callOf(main, "report").startsTask).toBeUndefined();
    expect(calls(main).map((effect) => effect.callee)).not.toContain("sync");
    expect(unit(units, "main.func1").kind).toBe("scheduled-callback");
    expect(callOf(unit(units, "main.func1"), "sync").summary).toBe(
      summaryIdentifier(unit(units, "sync")),
    );
  });
});

describe("a function literal that runs as part of the function around it", () => {
  it("gets no unit, and its calls count toward that function", async () => {
    const units = await reachedIn({
      "main.go": `package main

import "sort"

func main() {
	xs := []int{2, 1}
	sort.Slice(xs, func(i, j int) bool { return less(xs[i], xs[j]) })
}

func less(a, b int) bool { return a < b }
`,
    });
    expect([...units.keys()]).toEqual(["main", "less"]);
    expect(callOf(unit(units, "main"), "less").summary).toBe(
      summaryIdentifier(unit(units, "less")),
    );
  });

  it("puts a call under the guards around the literal and the ones inside it", async () => {
    const units = await reachedIn({
      "main.go": `package main

func main() { work(true, 2) }

func work(on bool, n int) {
	if !on {
		return
	}
	each(func(i int) {
		if i > n {
			log(i)
		}
	})
}

func each(fn func(int)) { fn(1) }
func log(i int) {}
`,
    });
    const work = unit(units, "work");
    const logging = work.transitions.map((transition) =>
      transition.effects.some(
        (effect) => effect.type === "invocation" && effect.callee === "log",
      ),
    );
    expect(logging).toEqual([false, true]);
  });
});

describe("a function passed to another", () => {
  it("is reached through the parameter that is called", async () => {
    const units = await reachedIn({
      "main.go": `package main

func main() { within(save) }

func within(fn func()) { fn() }

func save() {}
`,
    });
    expect(callOf(unit(units, "main"), "within").argsSummary).toEqual({
      "0": summaryIdentifier(unit(units, "save")),
    });
    const within = unit(units, "within");
    expect(callOf(within, "fn").calleeParameter).toBe(0);
    expect(within.gaps).toEqual([]);
  });

  it("leaves a gap where the parameter is replaced by a function suss can't follow", async () => {
    const units = await reachedIn({
      "main.go": `package main

import "example.com/lib"

func main() { within(save) }

func within(fn func()) {
	if lib.Quiet() {
		fn = lib.Nothing()
	}
	fn()
}

func save() {}
`,
    });
    const { gaps } = unit(units, "within");
    expect(gaps.map((gap) => gap.callee)).toEqual(["fn"]);
    expect(gaps[0]?.description).toContain("a value suss couldn't work out");
  });

  it("leaves a gap at a call that passes on a parameter with a default", async () => {
    const units = await reachedIn({
      "main.go": `package main

import "example.com/lib"

func main() { start(nil) }

func start(fn func()) {
	if fn == nil {
		fn = save
	}
	lib.Do(fn)
}

func save() {}
`,
    });
    const { gaps } = unit(units, "start");
    expect(gaps.map((gap) => gap.callee)).toEqual(["lib.Do"]);
    expect(gaps[0]?.description).toContain(
      "passes on a function suss couldn't work out",
    );
  });

  it("leaves a gap where callers pass more functions than suss follows", async () => {
    const names = Array.from({ length: 11 }, (_, at) => `show${at}`);
    const closure = "func() { next() }";
    const units = await reachedIn(
      {
        "main.go": `package main

func main() {
${names.map((name) => `	auth(${name})`).join("\n")}
}

func auth(next func()) func() { return ${closure} }

${names.map((name) => `func ${name}() {}`).join("\n")}
`,
      },
      closure,
    );
    expect(
      unit(units, "auth.func1").gaps.map((gap) => gap.description),
    ).toEqual([
      "The call to next may run any of the 11 functions callers pass in, and suss follows up to 10. What runs there is missing from this summary",
    ]);
  });

  it("is one the call may pass, when it passes something else at other times", async () => {
    const units = await reachedIn({
      "main.go": `package main

import "example.com/lib"

func main() {
	fn := save
	if lib.Quiet() {
		fn = lib.Nothing()
	}
	within(fn)
}

func within(fn func()) { fn() }

func save() {}
`,
    });
    const call = callOf(unit(units, "main"), "within");
    expect(call.argsSummary).toBeUndefined();
    expect(call.possibleSummaries).toEqual([
      summaryIdentifier(unit(units, "save")),
    ]);
  });
});

describe("a function kept somewhere before it runs", () => {
  /** The units a call may run, by name. */
  function mayRun(
    units: ReadonlyMap<string, BehavioralSummary>,
    call: Invocation,
  ): string[] {
    const nameOf = new Map(
      [...units].map(([name, one]) => [summaryIdentifier(one), name]),
    );
    return (call.possibleSummaries ?? []).map((id) => nameOf.get(id) ?? id);
  }

  it("is one the library may run, for a function in a library's struct", async () => {
    const units = await reachedIn({
      "main.go": `package main

import "example.com/cli"

func main() {
	root := &cli.Command{Run: serve, Stop: func() { save() }}
	root.Execute()
}

func serve() {}
func save() {}
`,
    });
    const command = callOf(unit(units, "main"), "cli.Command");
    expect(mayRun(units, command)).toEqual(["main.func1", "serve"]);
    expect(command.summary).toBeUndefined();
    expect(callOf(unit(units, "main.func1"), "save").summary).toBe(
      summaryIdentifier(unit(units, "save")),
    );
  });

  it("is one the call may run, for each function in a list it passes", async () => {
    const units = await reachedIn({
      "main.go": `package main

func main() { runAll([]func(){load, save}) }

func runAll(steps []func()) {
	for _, step := range steps {
		step()
	}
}

func load() {}
func save() {}
`,
    });
    const call = callOf(unit(units, "main"), "runAll");
    expect(call.summary).toBe(summaryIdentifier(unit(units, "runAll")));
    expect(mayRun(units, call)).toEqual(["load", "save"]);
    expect(unit(units, "runAll").gaps).toEqual([]);
  });

  it("leaves a gap when the call can't be followed to it", async () => {
    const units = await reachedIn({
      "main.go": `package main

type command struct{ run func() }

func main() {
	for _, one := range []command{{run: load}} {
		one.run()
	}
}

func load() {}
`,
    });
    expect(unit(units, "main").gaps.map((gap) => gap.callee)).toEqual([
      "one.run",
    ]);
  });

  it("is one the call may run, for the only function put in a variable that starts empty", async () => {
    const units = await reachedIn({
      "main.go": `package main

var onSave func()

func main() {
	setOnSave(load)
	fire()
}

func setOnSave(f func()) { onSave = f }
func fire() { onSave() }
func load() {}
`,
    });
    const call = callOf(unit(units, "fire"), "onSave");
    expect(call.summary).toBeUndefined();
    expect(mayRun(units, call)).toEqual(["load"]);
  });

  it("is one the call may run, when suss can't read another entry of the table it is in", async () => {
    const units = await reachedIn({
      "main.go": `package main

import (
	"os"

	"example.com/cli"
)

var commands = map[string]func(){"load": load, "help": cli.Help}

func main() { commands[os.Args[1]]() }

func load() {}
`,
    });
    const main = unit(units, "main");
    const call = callOf(main, "commands[os.Args[1]]");
    expect(call.summary).toBeUndefined();
    expect(mayRun(units, call)).toEqual(["load"]);
    expect(main.gaps.map((gap) => gap.callee)).toEqual([
      "commands[os.Args[1]]",
    ]);
  });

  it("runs the function a loop goes over", async () => {
    const units = await reachedIn({
      "main.go": `package main

func main() {
	for range walk {
	}
}

func walk(yield func() bool) {}
`,
    });
    expect(callOf(unit(units, "main"), "walk").summary).toBe(
      summaryIdentifier(unit(units, "walk")),
    );
  });
});

describe("a deferred call", () => {
  const units = () =>
    reachedIn({
      "main.go": `package main

import "os"

func main() { run(1) }

func run(n int) {
	defer first()
	defer second()
	work()
	if n > 2 {
		os.Exit(3)
	}
}

func first() {}
func second() {}
func work() {}
`,
    });

  it("runs after the rest of the function, the last deferred first", async () => {
    const run = unit(await units(), "run");
    const returning = run.transitions.filter(
      (transition) => transition.output.type === "return",
    );
    expect(returning).toHaveLength(1);
    expect(
      returning[0]?.effects.flatMap((effect) =>
        effect.type === "invocation" ? [effect.callee] : [],
      ),
    ).toEqual(["work", "second", "first"]);
  });

  it("doesn't run when the function ends the process", async () => {
    const run = unit(await units(), "run");
    const ending = run.transitions.filter(
      (transition) => transition.output.type !== "return",
    );
    expect(ending).toHaveLength(1);
    expect(
      ending[0]?.effects.flatMap((effect) =>
        effect.type === "invocation" ? [effect.callee] : [],
      ),
    ).not.toContain("first");
  });
});

describe("what packs recognize in a reached function", () => {
  it("puts an environment read on the unit whose body makes it", async () => {
    const units = await reachedIn({
      "main.go": `package main

import "os"

func main() { connect() }

func connect() string { return os.Getenv("DATABASE_URL") }
`,
    });
    const effects = unit(units, "connect").transitions.flatMap(
      (transition) => transition.effects,
    );
    expect(effects.filter((effect) => effect.type === "interaction")).toEqual([
      expect.objectContaining({
        interaction: expect.objectContaining({ class: "config-read" }),
      }),
    ]);
  });

  it("writes the conditions that an environment read runs under", async () => {
    const units = await reachedIn({
      "main.go": `package main

import "os"

func main() { connect() }

func connect() {
	kind := os.Getenv("KIND")
	if kind == "s3" {
		use(os.Getenv("BUCKET"))
	} else {
		use(os.Getenv("FOLDER"))
	}
	if place, ok := os.LookupEnv("PLACE"); ok && place != "" && use(os.Getenv("REGION")) {
		use(place)
	}
	switch os.Getenv("MODE") {
	case "fast":
		use(os.Getenv("CACHE"))
	}
	func() {
		use(os.Getenv("INNER"))
	}()
}

func use(value string) bool { return value != "" }
`,
    });
    expect(readConditions(unit(units, "connect"))).toMatchObject({
      KIND: "",
      BUCKET: 'os.Getenv.KIND === "s3"',
      FOLDER: '!(os.Getenv.KIND === "s3")',
      CACHE: 'os.Getenv.MODE === "fast"',
      REGION: 'os.LookupEnv.PLACE && os.LookupEnv.PLACE !== ""',
      INNER: "",
    });
  });

  it("doesn't take a name for the variable once the name may be set again", async () => {
    const connect = (between: string): string => `package main

import "os"

func main() { connect() }

func connect() {
	_, ok := os.LookupEnv("PLACE")
${between}	if ok {
		use(os.Getenv("REGION"))
	}
}

func use(value string) bool { return value != "" }
`;
    const conditionsWith = async (between: string) =>
      readConditions(
        unit(await reachedIn({ "main.go": connect(between) }), "connect"),
      ).REGION;
    expect(await conditionsWith("")).toBe("os.LookupEnv.PLACE");
    expect(await conditionsWith('\tok = use("always")\n')).not.toContain(
      "PLACE",
    );
  });

  it("leaves every other effect as the pack wrote it", async () => {
    const save: Effect = {
      type: "mutation",
      target: "orders",
      operation: "create",
    };
    const store: GoPack = {
      name: "store",
      protocol: "in-process",
      accessRecognizers: [
        (node) => ((node as GoNode).text === 'save("order")' ? [save] : null),
      ],
    };
    const units = await reachedIn(
      {
        "main.go": `package main

import "os"

func main() { connect() }

func connect() {
	if os.Getenv("KIND") == "s3" {
		save("order")
	}
}

func save(name string) {}
`,
      },
      undefined,
      [GO_ENVIRONMENT, store],
    );
    const effects = unit(units, "connect").transitions.flatMap(
      (transition) => transition.effects,
    );
    expect(effects).toContainEqual(save);
  });
});
