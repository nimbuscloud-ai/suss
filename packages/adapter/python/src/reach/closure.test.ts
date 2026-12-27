import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { summaryIdentifier } from "@suss/behavioral-ir";

import { fastapiTestRoutes } from "../__fixtures__/fastapiPattern.js";
import { storageChains } from "../__fixtures__/storageChains.js";
import { extractPythonProject, findPythonFiles } from "../project.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { PythonPack } from "../pack.js";

const fastapiLike: PythonPack = {
  name: "fastapi",
  protocol: "http",
  discovery: [
    {
      type: "decoratedFunctionRoute",
      importModule: ["fastapi"],
      routes: fastapiTestRoutes(),
      pathParamSyntax: "braces",
      defaultStatusCode: 200,
    },
  ],
  invocationRecognizers: storageChains([
    {
      module: "sqlalchemy",
      types: ["Select"],
      functions: ["select"],
      writes: ["update", "delete"],
    },
  ]),
};

const APP_HEADER = ["from fastapi import FastAPI", "", "app = FastAPI()", ""];

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-python-reach-"));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function write(relPath: string, lines: string[]): void {
  const full = path.join(tmpDir, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, `${lines.join("\n")}\n`);
}

async function extract(): Promise<BehavioralSummary[]> {
  const { summaries } = await extractPythonProject({
    files: findPythonFiles(tmpDir),
    packs: [fastapiLike],
    roots: [tmpDir],
    workspaceRoot: tmpDir,
  });
  return summaries;
}

/** The summary of a function on the class it is written in. */
function unitNamed(
  summaries: BehavioralSummary[],
  name: string,
): BehavioralSummary {
  return unitOn(summaries, name, undefined);
}

/** The summary of a method running on a subclass that inherits it, or on its own class when `subclass` is undefined. */
function unitOn(
  summaries: BehavioralSummary[],
  name: string,
  subclass: string | undefined,
): BehavioralSummary {
  const found = summaries.find(
    (summary) =>
      summary.identity.name === name &&
      summary.receiverClass?.name === subclass,
  );
  if (found === undefined) {
    throw new Error(
      `no summary is named ${name} on ${subclass ?? "its class"}`,
    );
  }
  return found;
}

function calls(
  summary: BehavioralSummary,
): Array<[string, string | undefined]> {
  return summary.transitions.flatMap((transition) =>
    transition.effects.flatMap((effect) =>
      effect.type === "invocation"
        ? [[effect.callee, effect.summary] as [string, string | undefined]]
        : [],
    ),
  );
}

describe("the functions a route reaches", () => {
  it("reads a call on what a call on self gave back against the subclass the method runs on", async () => {
    write("app/main.py", [
      ...APP_HEADER,
      "class CreateLedger:",
      "    def post(self):",
      "        return 1",
      "",
      "class VoidLedger:",
      "    def post(self):",
      "        return 2",
      "",
      "class BaseJob:",
      "    def finish(self):",
      "        return self.ledger().post()",
      "",
      "class CreateJob(BaseJob):",
      "    def ledger(self):",
      "        return CreateLedger()",
      "",
      "class VoidJob(BaseJob):",
      "    def ledger(self):",
      "        return VoidLedger()",
      "",
      '@app.post("/create")',
      "def create():",
      "    return CreateJob().finish()",
      "",
      '@app.post("/any")',
      "def any_job():",
      "    return BaseJob().finish()",
    ]);

    const summaries = await extract();
    const posted = summaries.find(
      (summary) =>
        summary.identity.name === "post" &&
        summary.identity.exportPath?.[0] === "CreateLedger",
    );
    const onCreate = unitOn(summaries, "finish", "CreateJob");
    expect(calls(onCreate)).toContainEqual([
      "self.ledger().post",
      summaryIdentifier(posted as BehavioralSummary),
    ]);
    expect(onCreate.gaps).toEqual([]);
    // On its own class `ledger` is declared by neither BaseJob nor its bases.
    const own = unitNamed(summaries, "finish");
    expect(own.gaps.map((gap) => [gap.callee, gap.description])).toEqual([
      ["self.ledger", expect.stringContaining("in a mixin")],
    ]);
  });

  /**
   * The gaps for `callee` in `finish`, written in `BaseJob` (declared as
   * `base`) as `self.ledger().post()` and then `callee`, run on CreateJob,
   * which keeps a summary since it links the ledger, and on its own class.
   */
  async function finishGapsFor(
    base: string,
    callee: string,
  ): Promise<{ onCreate: string[]; own: string[] }> {
    write("app/main.py", [
      ...APP_HEADER,
      "from somelib import Worker",
      "",
      "class CreateLedger:",
      "    def post(self):",
      "        return 1",
      "",
      `${base}:`,
      "    def finish(self):",
      "        self.ledger().post()",
      `        return ${callee}("done")`,
      "",
      "class CreateJob(BaseJob):",
      "    def ledger(self):",
      "        return CreateLedger()",
      "",
      '@app.post("/create")',
      "def create():",
      "    return CreateJob().finish()",
    ]);

    const summaries = await extract();
    const onCreate = unitOn(summaries, "finish", "CreateJob");
    expect(calls(onCreate)).toContainEqual([
      "self.ledger().post",
      summaryIdentifier(unitNamed(summaries, "post")),
    ]);
    const described = (summary: BehavioralSummary) =>
      summary.gaps
        .filter((gap) => gap.callee === callee)
        .map((gap) => gap.description ?? "");
    return {
      onCreate: described(onCreate),
      own: described(unitOn(summaries, "finish", undefined)),
    };
  }

  it("reads a call on what a library method returned as its own class does, on a subclass", async () => {
    const gaps = await finishGapsFor(
      "class BaseJob(Worker)",
      "self.client().publish",
    );
    expect(gaps.onCreate).toEqual(gaps.own);
  });

  it("reads a call on what a method no class declares returned as its mixin does, on a subclass", async () => {
    const gaps = await finishGapsFor("class BaseJob", "self.redis().publish");
    expect(gaps.onCreate).toEqual(gaps.own);
  });

  it("gives a helper the route calls a library summary and links the call to it", async () => {
    write("app/store.py", ["def read_orders():", "    return fetch_all()"]);
    write("app/main.py", [
      ...APP_HEADER,
      "from app.store import read_orders",
      "",
      '@app.get("/orders")',
      "def list_orders():",
      "    return read_orders()",
    ]);

    const summaries = await extract();
    const helper = unitNamed(summaries, "read_orders");
    expect(helper.kind).toBe("library");
    expect(helper.location.file).toBe("app/store.py");
    expect(helper.identity.exportPath).toEqual(["read_orders"]);
    expect(helper.identity.boundaryBinding).toMatchObject({
      transport: "in-process",
      semantics: { name: "function-call" },
      recognition: "reachable",
    });

    const route = unitNamed(summaries, "list_orders");
    expect(calls(route)).toEqual([["read_orders", summaryIdentifier(helper)]]);
    expect(
      calls(route).every(([, id]) => id === "app/store.py::read_orders"),
    ).toBe(true);
  });

  it("follows a helper into the helper it calls", async () => {
    write("app/store.py", [
      "from sqlalchemy import select",
      "",
      "def read_orders():",
      "    return select(Orders.id).all()",
    ]);
    write("app/service.py", [
      "from app import store",
      "",
      "def orders_for(user):",
      "    return store.read_orders()",
    ]);
    write("app/main.py", [
      ...APP_HEADER,
      "from app.service import orders_for",
      "",
      '@app.get("/orders")',
      "def list_orders():",
      "    return orders_for(1)",
    ]);

    const summaries = await extract();
    const service = unitNamed(summaries, "orders_for");
    const store = unitNamed(summaries, "read_orders");
    expect(service.kind).toBe("library");
    expect(store.kind).toBe("library");
    expect(calls(unitNamed(summaries, "list_orders"))).toEqual([
      ["orders_for", summaryIdentifier(service)],
    ]);
    expect(calls(service)).toEqual([
      ["store.read_orders", summaryIdentifier(store)],
    ]);

    const storage = store.transitions.flatMap((transition) =>
      transition.effects.filter(
        (effect) =>
          effect.type === "interaction" &&
          effect.interaction.class === "storage-access",
      ),
    );
    expect(storage).toHaveLength(1);
  });

  it("follows a name two wildcard imports bring in to the later one", async () => {
    write("app/first.py", ["def load():", "    return 1"]);
    write("app/second.py", ["def load():", "    return 2"]);
    write("app/main.py", [
      ...APP_HEADER,
      "from app.first import *",
      "from app.second import *",
      "",
      '@app.get("/things")',
      "def list_things():",
      "    return load()",
    ]);

    const load = unitNamed(await extract(), "load");
    expect(load.location.file).toMatch(/second\.py$/);
  });

  it("leaves a name two wildcard imports could each define as an unfollowed call", async () => {
    write("app/first.py", ["def load():", "    return 1"]);
    write("app/second.py", ["def load():", "    return 2"]);
    write("app/main.py", [
      ...APP_HEADER,
      "try:",
      "    from app.first import *",
      "except ImportError:",
      "    from app.second import *",
      "",
      '@app.get("/things")',
      "def list_things():",
      "    return load()",
    ]);

    const summaries = await extract();
    expect(summaries.filter((summary) => summary.kind === "library")).toEqual(
      [],
    );
    const route = unitNamed(summaries, "list_things");
    expect(calls(route)).toEqual([["load", undefined]]);
    expect(route.gaps).toContainEqual(
      expect.objectContaining({
        type: "unfollowedCall",
        callee: "load",
        description: expect.stringContaining("more than one possible source"),
      }),
    );
  });

  it("records a call to a method on the route's own class through self", async () => {
    write("app/main.py", [
      ...APP_HEADER,
      "class Orders:",
      "    def total(self):",
      "        return tally()",
      "",
      "    @app.get('/orders/total')",
      "    def show(self):",
      "        return self.total()",
    ]);

    const summaries = await extract();
    const method = unitNamed(summaries, "total");
    expect(method.identity.exportPath).toEqual(["Orders", "total"]);
    expect(method.inputs).toEqual([]);
    expect(calls(unitNamed(summaries, "show"))).toEqual([
      ["self.total", summaryIdentifier(method)],
    ]);
  });

  it("gaps a call on self in a mixin that leaves the method to the class that mixes it in", async () => {
    write("app/main.py", [
      ...APP_HEADER,
      "class AuthMixin:",
      "    def check(self, token):",
      "        if not token:",
      "            self.deny('no token')",
      "        return token",
      "",
      "class Service(AuthMixin):",
      "    def deny(self, message):",
      "        raise ValueError(message)",
      "",
      '@app.get("/items")',
      "def items(token: str):",
      "    return Service().check(token)",
    ]);

    const summaries = await extract();
    expect(unitNamed(summaries, "check").gaps).toContainEqual(
      expect.objectContaining({
        type: "unfollowedCall",
        callee: "self.deny",
        description: expect.stringContaining("is made on self in a mixin"),
      }),
    );
    // Run on Service, the mixin's method finds the `deny` Service writes.
    const onService = unitOn(summaries, "check", "Service");
    expect(calls(onService)).toEqual([
      ["self.deny", summaryIdentifier(unitNamed(summaries, "deny"))],
    ]);
    expect(calls(unitNamed(summaries, "items"))).toContainEqual([
      "Service().check",
      summaryIdentifier(onService),
    ]);
  });

  it("marks a mixin call whose result the method uses as a value", async () => {
    write("app/main.py", [
      ...APP_HEADER,
      "class AuthMixin:",
      "    def check(self, token):",
      "        account = self.current_account()",
      "        if self.load_user(token) is None:",
      "            raise ValueError(token)",
      "        self.record_visit(account)",
      "        allowed = self.verify(token)",
      "        self.verify(token)",
      "        return allowed",
      "",
      "class Service(AuthMixin):",
      "    pass",
      "",
      '@app.get("/items")',
      "def items(token: str):",
      "    return Service().check(token)",
    ]);

    const summaries = await extract();
    const gaps = unitNamed(summaries, "check").gaps;
    const gapFor = (callee: string) =>
      gaps.find(
        (gap) => gap.type === "unfollowedCall" && gap.callee === callee,
      );
    expect(gapFor("self.current_account")?.usedAsValue).toBe(true);
    expect(gapFor("self.load_user")?.usedAsValue).toBe(true);
    // A statement can be where the method responds, so it stays unmarked.
    expect(gapFor("self.record_visit")).toBeDefined();
    expect(gapFor("self.record_visit")?.usedAsValue).toBeUndefined();
    expect(gapFor("self.verify")).toBeDefined();
    expect(gapFor("self.verify")?.usedAsValue).toBeUndefined();
  });

  it("leaves a call on self alone when the class assigns that attribute", async () => {
    write("app/main.py", [
      ...APP_HEADER,
      "class Notifier:",
      "    def __init__(self, send):",
      "        self.send = send",
      "",
      "    def notify(self, message):",
      "        self.send(message)",
      "",
      '@app.get("/notify")',
      "def notify_route(message: str):",
      "    return Notifier(print).notify(message)",
    ]);

    const summaries = await extract();
    expect(
      unitNamed(summaries, "notify").gaps.filter((gap) =>
        gap.description.includes("in a mixin"),
      ),
    ).toEqual([]);
  });

  it("leaves a call on self alone when the class defines __getattr__", async () => {
    write("app/main.py", [
      ...APP_HEADER,
      "class Proxy:",
      "    def __getattr__(self, name):",
      "        return name",
      "",
      "    def forward(self, message):",
      "        self.deliver(message)",
      "",
      '@app.get("/forward")',
      "def forward_route(message: str):",
      "    return Proxy().forward(message)",
    ]);

    const summaries = await extract();
    expect(
      unitNamed(summaries, "forward").gaps.filter((gap) =>
        gap.description.includes("in a mixin"),
      ),
    ).toEqual([]);
  });

  it("leaves a call on self alone in a class with a base, which may define it", async () => {
    write("app/main.py", [
      ...APP_HEADER,
      "from django.views import View",
      "",
      "class Page(View):",
      "    def render(self):",
      "        return self.http_method_not_allowed()",
      "",
      '@app.get("/page")',
      "def page():",
      "    return Page().render()",
    ]);

    const summaries = await extract();
    expect(
      unitNamed(summaries, "render").gaps.filter(
        (gap) => gap.type === "unfollowedCall",
      ),
    ).toEqual([]);
  });

  it("stops at a call on a parameter and on a name a loop rebinds, saying which", async () => {
    write("app/main.py", [
      ...APP_HEADER,
      "def step():",
      "    return 1",
      "",
      '@app.get("/run")',
      "def run(callback):",
      "    for step in callbacks:",
      "        step()",
      "    callback()",
    ]);

    const summaries = await extract();
    const route = unitNamed(summaries, "run");
    expect(summaries.filter((summary) => summary.kind === "library")).toEqual(
      [],
    );
    expect(calls(route)).toEqual([
      ["step", undefined],
      ["callback", undefined],
    ]);
    expect(route.gaps.filter((gap) => gap.type === "unfollowedCall")).toEqual([
      expect.objectContaining({ callee: "step" }),
      expect.objectContaining({ callee: "callback" }),
    ]);
  });

  it("reaches a function passed by name to a helper that calls it through a parameter", async () => {
    write("app/main.py", [
      ...APP_HEADER,
      "def build_index():",
      "    return 1",
      "",
      "def register(handler):",
      "    handler()",
      "",
      '@app.get("/run")',
      "def run():",
      "    register(build_index)",
    ]);

    const summaries = await extract();
    const buildIndex = unitNamed(summaries, "build_index");
    expect(buildIndex.kind).toBe("library");

    const run = unitNamed(summaries, "run");
    const passing = run.transitions
      .flatMap((t) => t.effects)
      .find((e) => e.type === "invocation" && e.callee === "register");
    expect(
      passing?.type === "invocation" ? passing.argsSummary : undefined,
    ).toEqual({ "0": buildIndex.identity.id });

    const register = unitNamed(summaries, "register");
    const called = register.transitions
      .flatMap((t) => t.effects)
      .find((e) => e.type === "invocation" && e.callee === "handler");
    expect(
      called?.type === "invocation" ? called.calleeParameter : undefined,
    ).toBe(0);
    expect(
      register.gaps.filter(
        (gap) => gap.type === "unfollowedCall" && gap.callee === "handler",
      ),
    ).toHaveLength(0);
  });

  it("leaves an argument passed into an unresolved callee harmless", async () => {
    write("app/main.py", [
      ...APP_HEADER,
      "def double(x):",
      "    return x * 2",
      "",
      '@app.get("/run")',
      "def run(items):",
      "    return list(map(double, items))",
    ]);

    const summaries = await extract();
    const doubled = unitNamed(summaries, "double");
    expect(doubled.kind).toBe("library");

    const run = unitNamed(summaries, "run");
    const mapCall = run.transitions
      .flatMap((t) => t.effects)
      .find((e) => e.type === "invocation" && e.callee === "map");
    expect(
      mapCall?.type === "invocation" ? mapCall.argsSummary : undefined,
    ).toEqual({ "0": doubled.identity.id });
    expect(mapCall?.type === "invocation" ? mapCall.summary : undefined).toBe(
      undefined,
    );
  });

  it("leaves a variable bound to a function out of the passed-by-name join", async () => {
    write("app/main.py", [
      ...APP_HEADER,
      "def build_index():",
      "    return 1",
      "",
      "def register(handler):",
      "    handler()",
      "",
      '@app.get("/run")',
      "def run():",
      "    alias = build_index",
      "    register(alias)",
    ]);

    const summaries = await extract();
    expect(
      summaries.filter((summary) => summary.identity.name === "alias"),
    ).toEqual([]);
    const run = unitNamed(summaries, "run");
    const passing = run.transitions
      .flatMap((t) => t.effects)
      .find((e) => e.type === "invocation" && e.callee === "register");
    expect(
      passing?.type === "invocation" ? passing.argsSummary : undefined,
    ).toBeUndefined();
  });

  it("leaves a name a loop rebinds out of the passed-by-name join", async () => {
    write("app/main.py", [
      ...APP_HEADER,
      "def register(handler):",
      "    handler()",
      "",
      '@app.get("/run")',
      "def run(handlers):",
      "    for handler in handlers:",
      "        register(handler)",
    ]);

    const summaries = await extract();
    const run = unitNamed(summaries, "run");
    const passing = run.transitions
      .flatMap((t) => t.effects)
      .find((e) => e.type === "invocation" && e.callee === "register");
    expect(
      passing?.type === "invocation" ? passing.argsSummary : undefined,
    ).toBeUndefined();
  });

  it("drops an argument position whose name is imported from two modules", async () => {
    write("app/first.py", ["def build_index():", "    return 1"]);
    write("app/second.py", ["def build_index():", "    return 2"]);
    write("app/main.py", [
      ...APP_HEADER,
      "from app.first import build_index",
      "",
      "def register(handler):",
      "    handler()",
      "",
      '@app.get("/both")',
      "def both():",
      "    class Fallback:",
      "        from app.second import build_index",
      "        register(build_index)",
      "    register(build_index)",
    ]);

    const summaries = await extract();
    const route = unitNamed(summaries, "both");
    expect(
      summaries.filter((summary) => summary.identity.name === "build_index"),
    ).toEqual([]);
    const passing = route.transitions
      .flatMap((t) => t.effects)
      .find((e) => e.type === "invocation" && e.callee === "register");
    expect(
      passing?.type === "invocation" ? passing.argsSummary : undefined,
    ).toBeUndefined();
  });

  it("gaps a call through a parameter nothing here passes a function into", async () => {
    write("app/main.py", [
      ...APP_HEADER,
      "def apply(handler):",
      "    handler()",
      "",
      '@app.get("/run")',
      "def run(handlers):",
      "    apply(handlers.default)",
    ]);

    const summaries = await extract();
    const apply = unitNamed(summaries, "apply");
    const gap = apply.gaps.find(
      (g) => g.type === "unfollowedCall" && g.callee === "handler",
    );
    expect(gap).toBeDefined();
    expect(gap?.description).toContain(
      "the callers in this run don't pass it a function by name",
    );
  });

  it("leaves no gap on a call through a parameter a caller passes a lambda it writes", async () => {
    write("app/main.py", [
      ...APP_HEADER,
      "def apply(handler):",
      "    handler()",
      "",
      '@app.get("/run")',
      "def run():",
      "    apply(lambda: 1)",
    ]);

    const summaries = await extract();
    expect(unitNamed(summaries, "apply").gaps).toEqual([]);
  });

  it("keeps a nested def and a lambda inside the body apart from the names outside", async () => {
    write("app/main.py", [
      ...APP_HEADER,
      "def helper():",
      "    return 1",
      "",
      '@app.get("/nested")',
      "def outer():",
      "    def inner():",
      "        return helper()",
      "    run = lambda helper: helper()",
      "    return inner(), run(helper)",
    ]);

    const summaries = await extract();
    const route = unitNamed(summaries, "outer");
    const inner = unitNamed(summaries, "inner");
    const helper = unitNamed(summaries, "helper");
    expect(inner.kind).toBe("library");
    expect(calls(route)).toEqual([
      ["helper", undefined],
      ["inner", summaryIdentifier(inner)],
      ["run", undefined],
    ]);
    expect(calls(inner)).toEqual([["helper", summaryIdentifier(helper)]]);
    expect(
      route.gaps
        .filter((gap) => gap.type === "unfollowedCall")
        .map((gap) => gap.callee),
    ).toEqual(["helper", "run"]);
  });

  it("links no method call nothing declares to a function of the same name in the file", async () => {
    write("app/main.py", [
      ...APP_HEADER,
      "class ReportJob:",
      '    table = "orders"',
      "",
      "def get(key):",
      "    return key",
      "",
      '@app.get("/jobs")',
      "def jobs():",
      "    job = ReportJob()",
      '    return job.lookup.get("region"), get("table")',
    ]);

    const summaries = await extract();
    expect(calls(unitNamed(summaries, "jobs"))).toEqual([
      ["ReportJob", undefined],
      ["job.lookup.get", undefined],
      ["get", summaryIdentifier(unitNamed(summaries, "get"))],
    ]);
  });

  it("links neither of two method calls written the same way to a function of the same name in the file", async () => {
    write("app/main.py", [
      ...APP_HEADER,
      "def get(key):",
      "    return key",
      "",
      '@app.get("/jobs")',
      "def jobs(lookup):",
      '    lookup.get("region")',
      '    lookup.get("zone")',
      '    return get("table")',
    ]);

    const summaries = await extract();
    expect(calls(unitNamed(summaries, "jobs"))).toEqual([
      ["lookup.get", undefined],
      ["lookup.get", undefined],
      ["get", summaryIdentifier(unitNamed(summaries, "get"))],
    ]);
  });

  it("stops when one name in a file is imported from two modules", async () => {
    write("app/first.py", ["def load():", "    return 1"]);
    write("app/other.py", ["def load():", "    return 2"]);
    write("app/main.py", [
      ...APP_HEADER,
      "from app.first import load",
      "",
      '@app.get("/both")',
      "def both():",
      "    class Fallback:",
      "        from app.other import load",
      "        value = load()",
      "    return load() + Fallback.value",
    ]);

    const summaries = await extract();
    const route = unitNamed(summaries, "both");
    expect(
      summaries.filter((summary) => summary.identity.name === "load"),
    ).toEqual([]);
    expect(calls(route)).toEqual([["load", undefined]]);
    expect(route.gaps).toContainEqual(
      expect.objectContaining({
        type: "unfollowedCall",
        callee: "load",
        description: expect.stringContaining("more than one possible source"),
      }),
    );
  });

  it("lists a reached function's parameters by position, whatever their spelling", async () => {
    write("app/main.py", [
      ...APP_HEADER,
      "def helper(user, /, limit: int, offset=0, *, order, *rest, **extra):",
      "    return user",
      "",
      "class Service:",
      "    def __init__(self, dsn: str):",
      "        self.dsn = dsn",
      "",
      '@app.get("/params")',
      "def params():",
      "    return helper(1, 2), Service('x')",
    ]);

    const summaries = await extract();
    const parameterNames = (summary: BehavioralSummary) =>
      summary.inputs.flatMap((input) =>
        input.type === "parameter" ? [input.name] : [],
      );
    expect(parameterNames(unitNamed(summaries, "helper"))).toEqual([
      "user",
      "limit",
      "offset",
      "order",
      "rest",
      "extra",
    ]);
    const init = unitNamed(summaries, "__init__");
    expect(init.identity.exportPath).toEqual(["Service", "__init__"]);
    expect(parameterNames(init)).toEqual(["dsn"]);
    expect(calls(unitNamed(summaries, "params"))).toEqual([
      ["helper", "app/main.py::helper"],
      ["Service", summaryIdentifier(init)],
    ]);
  });

  it("mints one summary for a helper two routes both reach", async () => {
    write("app/main.py", [
      ...APP_HEADER,
      "def shared():",
      "    return 1",
      "",
      '@app.get("/a")',
      "def a():",
      "    return shared()",
      "",
      '@app.get("/b")',
      "def b():",
      "    return shared()",
    ]);

    const summaries = await extract();
    expect(
      summaries.filter((summary) => summary.identity.name === "shared"),
    ).toHaveLength(1);
  });

  it("links the calls of a function registered on two paths on both of its summaries", async () => {
    write("app/main.py", [
      ...APP_HEADER,
      "def shared():",
      "    return 1",
      "",
      '@app.get("/a")',
      '@app.get("/b")',
      "def either():",
      "    return shared()",
    ]);

    const summaries = await extract();
    const shared = unitNamed(summaries, "shared");
    const routes = summaries.filter(
      (summary) => summary.identity.name === "either",
    );
    expect(routes).toHaveLength(2);
    for (const route of routes) {
      expect(calls(route)).toEqual([["shared", summaryIdentifier(shared)]]);
    }
  });

  it("numbers two nested helpers of one name by their order in the file, since their boundary has no key", async () => {
    write("app/main.py", [
      ...APP_HEADER,
      "def first():",
      "    def helper():",
      "        return 1",
      "    return helper()",
      "",
      "def second():",
      "    def helper():",
      "        return 2",
      "    return helper()",
      "",
      '@app.get("/a")',
      "def a():",
      "    second()",
      "    return first()",
    ]);

    const summaries = await extract();
    expect(calls(unitNamed(summaries, "first"))).toEqual([
      ["helper", "app/main.py::helper"],
    ]);
    expect(calls(unitNamed(summaries, "second"))).toEqual([
      ["helper", "app/main.py::helper@2"],
    ]);
  });

  it("keeps the ids it gave when another file starts to call the first of two functions with one name", async () => {
    write("app/readers.py", [
      "class Orders:",
      "    def read(self):",
      "        return 0",
      "",
      "def first():",
      "    def read():",
      "        return 1",
      "    return read()",
      "",
      "def second():",
      "    def read():",
      "        return 2",
      "    return read()",
    ]);
    write("app/main.py", [
      "from app.readers import second",
      ...APP_HEADER,
      '@app.get("/a")',
      "def a():",
      "    return second()",
    ]);
    const before = await extract();
    write("app/about.py", [
      "from app.readers import first",
      ...APP_HEADER,
      '@app.get("/about")',
      "def about():",
      "    return first()",
    ]);
    const after = await extract();

    const idsIn = (summaries: BehavioralSummary[]) =>
      summaries.map((summary) => summary.identity.id);
    expect(calls(unitNamed(before, "second"))).toEqual([
      ["read", "app/readers.py::read@2"],
    ]);
    expect(calls(unitNamed(after, "second"))).toEqual(
      calls(unitNamed(before, "second")),
    );
    expect(idsIn(after)).toEqual(expect.arrayContaining(idsIn(before)));
  });

  it("doesn't count the signatures that overload states", async () => {
    write("app/main.py", [
      "import typing",
      "from typing import overload",
      ...APP_HEADER,
      "@overload",
      "def read(key: int) -> int: ...",
      "",
      "@typing.overload",
      "def read(key: str) -> str: ...",
      "",
      "def read(key):",
      "    return key",
      "",
      '@app.get("/a")',
      "def a():",
      "    return read(1)",
    ]);

    expect(calls(unitNamed(await extract(), "a"))).toEqual([
      ["read", "app/main.py::read"],
    ]);
  });
});

describe("the spellings a callee can have", () => {
  it("follows a class call to its __init__ and a method called on a new or a kept instance", async () => {
    write("app/main.py", [
      ...APP_HEADER,
      "class Service:",
      "    def __init__(self):",
      "        self.ready = True",
      "",
      "    def run(self):",
      "        return 1",
      "",
      "    def missing_target(self):",
      "        return self.absent()",
      "",
      '@app.get("/svc")',
      "def svc():",
      "    kept = Service()",
      "    Service().run()",
      "    kept.run()",
      "    kept.missing_target()",
      "    return run.cache_clear()",
    ]);

    const summaries = await extract();
    const init = unitNamed(summaries, "__init__");
    const run = unitNamed(summaries, "run");
    const missing = unitNamed(summaries, "missing_target");
    expect(calls(unitNamed(summaries, "svc"))).toEqual([
      ["Service", summaryIdentifier(init)],
      ["Service().run", summaryIdentifier(run)],
      ["kept.run", summaryIdentifier(run)],
      ["kept.missing_target", summaryIdentifier(missing)],
      ["run.cache_clear", undefined],
    ]);
    expect(calls(missing)).toEqual([["self.absent", undefined]]);
  });

  it("follows an alias, a parenthesized name, and a class attribute that points at a function", async () => {
    write("app/main.py", [
      ...APP_HEADER,
      "def load():",
      "    return 1",
      "",
      "class Handlers:",
      "    on_get = load",
      "",
      "run = load",
      "counter = 0",
      "",
      '@app.get("/alias")',
      "def alias():",
      "    global counter",
      "    kept = load",
      "    named = Handlers.on_get",
      "    typed: Handlers",
      "    again = counter",
      "    if counter:",
      "        later = load",
      "    run(), (load)(), Handlers.on_get(), counter(), kept(), named()",
      "    return later(), typed.on_get(), again(), load.cache_clear()",
    ]);

    const summaries = await extract();
    const load = unitNamed(summaries, "load");
    expect(calls(unitNamed(summaries, "alias"))).toEqual([
      ["run", summaryIdentifier(load)],
      ["(load)", summaryIdentifier(load)],
      ["Handlers.on_get", summaryIdentifier(load)],
      ["counter", undefined],
      ["kept", summaryIdentifier(load)],
      ["named", summaryIdentifier(load)],
      ["later", summaryIdentifier(load)],
      ["typed.on_get", summaryIdentifier(load)],
      ["again", undefined],
      ["load.cache_clear", undefined],
    ]);
  });

  it("reaches out from a route registered inside a block the binder never entered", async () => {
    write("app/main.py", [
      ...APP_HEADER,
      "def helper():",
      "    return 1",
      "",
      "if app:",
      '    @app.get("/guarded")',
      "    def guarded():",
      "        return helper()",
    ]);

    const summaries = await extract();
    const helper = unitNamed(summaries, "helper");
    expect(calls(unitNamed(summaries, "guarded"))).toEqual([
      ["helper", summaryIdentifier(helper)],
    ]);
  });

  it("follows a module imported whole, by its dotted name or an alias, and stops at calling the module itself", async () => {
    write("app/store/__init__.py", [""]);
    write("app/store/orders.py", ["def read():", "    return 1"]);
    write("app/main.py", [
      ...APP_HEADER,
      "import app.store.orders",
      "import app.store.orders as orders",
      "from app import store",
      "",
      '@app.get("/orders")',
      "def list_orders():",
      "    app.store.orders.read()",
      "    orders.read()",
      "    store.orders.read()",
      "    return orders()",
    ]);

    const summaries = await extract();
    const read = unitNamed(summaries, "read");
    expect(read.location.file).toBe("app/store/orders.py");
    expect(calls(unitNamed(summaries, "list_orders"))).toEqual([
      ["app.store.orders.read", summaryIdentifier(read)],
      ["orders.read", summaryIdentifier(read)],
      ["store.orders.read", summaryIdentifier(read)],
      ["orders", undefined],
    ]);
  });

  it("stops at a module member nothing declares and at a call on a call's result", async () => {
    write("app/store/__init__.py", [""]);
    write("app/store/orders.py", ["def read():", "    return 1"]);
    write("app/main.py", [
      ...APP_HEADER,
      "import app.store.orders as orders",
      "",
      "def build():",
      "    return read",
      "",
      '@app.get("/orders")',
      "def list_orders():",
      "    return orders.missing(), build()()",
    ]);

    const summaries = await extract();
    expect(
      calls(unitNamed(summaries, "list_orders")).map(([callee]) => callee),
    ).toEqual(["orders.missing", "build", "build()"]);
  });

  it("gives up on a name two modules hand back and forth through wildcard imports", async () => {
    write("app/a.py", ["from app.b import *", "from os import *"]);
    write("app/b.py", ["from app.a import *"]);
    write("app/main.py", [
      ...APP_HEADER,
      "from app.a import *",
      "",
      '@app.get("/loop")',
      "def loop():",
      "    return nowhere()",
    ]);

    const summaries = await extract();
    expect(summaries.filter((summary) => summary.kind === "library")).toEqual(
      [],
    );
    const route = unitNamed(summaries, "loop");
    expect(calls(route)).toEqual([["nowhere", undefined]]);
    expect(route.gaps.filter((gap) => gap.type === "unfollowedCall")).toEqual(
      [],
    );
  });

  it("leaves no gap for a method on a value a dependency built", async () => {
    write("app/main.py", [
      ...APP_HEADER,
      "import logging",
      "from pwdlib import PasswordHash",
      "",
      "logger = logging.getLogger(__name__)",
      "hasher = PasswordHash.recommended()",
      "",
      '@app.get("/login")',
      "def login(session):",
      "    logger.info('login')",
      "    hasher.hash('x')",
      "    logging.getLogger('other').warning('x')",
      "    user = session.get(1)",
      "    user.refresh()",
      "    return 1",
    ]);

    const summaries = await extract();
    const route = unitNamed(summaries, "login");
    expect(
      calls(route)
        .map(([callee]) => callee)
        .sort(),
    ).toEqual([
      "hasher.hash",
      "logger.info",
      "logging.getLogger",
      "logging.getLogger('other').warning",
      "session.get",
      "user.refresh",
    ]);
    expect(route.gaps.filter((gap) => gap.type === "unfollowedCall")).toEqual(
      [],
    );
  });

  it("still leaves a gap for a method on what a project function returned", async () => {
    write("app/main.py", [
      ...APP_HEADER,
      "def make():",
      "    return 1",
      "",
      "thing = make()",
      "",
      '@app.get("/run")',
      "def run():",
      "    return thing.start()",
    ]);

    const summaries = await extract();
    const route = unitNamed(summaries, "run");
    expect(route.gaps.filter((gap) => gap.type === "unfollowedCall")).toEqual([
      expect.objectContaining({
        callee: "thing.start",
        description: expect.stringContaining("couldn't work out"),
      }),
    ]);
  });

  it("reads a name through parentheses, a reassignment that narrows it, and a chain of aliases", async () => {
    write("app/main.py", [
      ...APP_HEADER,
      "class Entity:",
      "    def run(self):",
      "        return 1",
      "",
      '@app.get("/q")',
      "def q(db, flag: bool):",
      "    query = (",
      "        db.query(Entity)",
      "        .filter(Entity.id == 1)",
      "    )",
      "    query = query.filter(Entity.id == 2)",
      "    if flag:",
      "        query = query.limit(1)",
      "    a = None",
      "    if flag:",
      "        a = Entity()",
      "    b = a",
      "    c = b",
      "    items = []",
      "    for i in range(3):",
      "        items.append(i)",
      "    holder.items = items",
      "    parts = [str(i) for i in items]",
      "    return query.all(), c.run(), ','.join(parts)",
    ]);

    const summaries = await extract();
    const route = unitNamed(summaries, "q");
    const run = unitNamed(summaries, "run");
    expect(calls(route)).toContainEqual(["c.run", summaryIdentifier(run)]);
    expect(route.gaps.filter((gap) => gap.type === "unfollowedCall")).toEqual(
      [],
    );
  });

  it("keeps a reassigned parameter caller-supplied, and follows the fresh value that replaces one", async () => {
    write("app/main.py", [
      ...APP_HEADER,
      "class Entity:",
      "    def run(self):",
      "        return 1",
      "",
      "def narrow(query, flag: bool):",
      "    query = query.filter(1)",
      "    if flag:",
      "        tmp = query.limit(1)",
      "        query = tmp",
      "    return query.all()",
      "",
      "def replace(thing):",
      "    thing = Entity()",
      "    return thing.run()",
      "",
      '@app.get("/p")',
      "def p(db, flag: bool):",
      "    return narrow(db.query(Entity), flag), replace(1)",
    ]);

    const summaries = await extract();
    expect(
      unitNamed(summaries, "narrow").gaps.filter(
        (gap) => gap.type === "unfollowedCall",
      ),
    ).toEqual([]);
    expect(calls(unitNamed(summaries, "replace"))).toContainEqual([
      "thing.run",
      summaryIdentifier(unitNamed(summaries, "run")),
    ]);
  });

  it("follows the one write it can read when the other write reaches no class", async () => {
    write("app/main.py", [
      ...APP_HEADER,
      "class Entity:",
      "    def run(self):",
      "        return 1",
      "",
      '@app.get("/either")',
      "def either(flag: bool):",
      "    thing = Entity()",
      "    if flag:",
      "        thing = 'text'",
      "    return thing.run()",
    ]);

    const summaries = await extract();
    // Nothing orders the two writes, so `thing` steps to each of them.
    // The string reaches no class with a `run` on it, and the run stops
    // recording that a source went unread.
    const route = unitNamed(summaries, "either");
    expect(calls(route)).toContainEqual([
      "thing.run",
      "app/main.py::Entity.run",
    ]);
    expect(route.gaps.filter((gap) => gap.type === "unfollowedCall")).toEqual(
      [],
    );
  });
});

/**
 * SQLModel's own vocabulary, the same values the pack ships. None of
 * `get`, `query`, `exec`, `filter` or `first` is written anywhere in
 * the fixtures below, and `select` comes from the library.
 */
const sqlmodelLike: PythonPack = {
  name: "sqlmodel",
  protocol: "http",
  discovery: fastapiLike.discovery,
  invocationRecognizers: storageChains([
    {
      module: "sqlmodel",
      types: ["Session"],
      writes: ["add", "commit"],
      recordsNothing: ["exec"],
    },
  ]),
  words: {
    givesBackOne: ["SQLModel", "declarative_base"].flatMap((base) =>
      ["filter", "first"].map((method) => ({ base, method })),
    ),
    givesBackOneOfArgument: ["SQLModel", "declarative_base"].flatMap((base) =>
      ["get", "query", "exec"].map((method) => ({ base, method, argument: 0 })),
    ),
    givesBackOneOfImport: [{ module: "sqlmodel", name: "select", argument: 0 }],
  },
};

async function extractWithModels(): Promise<BehavioralSummary[]> {
  const { summaries } = await extractPythonProject({
    files: findPythonFiles(tmpDir),
    packs: [sqlmodelLike],
    roots: [tmpDir],
    workspaceRoot: tmpDir,
  });
  return summaries;
}

/** The summary a call in this body was linked to, or undefined when it was left unfollowed. */
function callTo(
  summary: BehavioralSummary,
  callee: string,
): string | undefined {
  return calls(summary).find(([name]) => name === callee)?.[1];
}

/** `Item`, written the way SQLModel asks, with one method of its own. */
function writeItemModel(): void {
  write("app/models.py", [
    "from sqlmodel import SQLModel",
    "",
    "class Item(SQLModel, table=True):",
    "    def deactivate(self):",
    "        return self",
  ]);
}

describe("a call on what a model query gave back", () => {
  it("follows a method read off what a session was asked for by class", async () => {
    writeItemModel();
    write("app/main.py", [
      ...APP_HEADER,
      "from app.models import Item",
      "",
      '@app.get("/items")',
      "def read_item(session, item_id):",
      "    item = session.get(Item, item_id)",
      "    return item.deactivate()",
    ]);

    const summaries = await extractWithModels();
    const model = unitNamed(summaries, "deactivate");
    expect(model.location.file).toBe("app/models.py");
    expect(callTo(unitNamed(summaries, "read_item"), "item.deactivate")).toBe(
      summaryIdentifier(model),
    );
  });

  it("follows a method read off a query that a helper filtered", async () => {
    writeItemModel();
    write("app/main.py", [
      ...APP_HEADER,
      "from app.models import Item",
      "",
      "def filter_items(query, name=None):",
      "    if name:",
      "        query = query.filter(Item.name == name)",
      "    return query",
      "",
      "def names_of(query):",
      "    return [item.name for item in query.all()]",
      "",
      '@app.get("/items")',
      "def read_item(session, name):",
      "    query = session.query(Item)",
      "    query = filter_items(query, name)",
      "    query.first().deactivate()",
      "    names = names_of(query)",
      "    return names.deactivate()",
    ]);

    const summaries = await extractWithModels();
    const route = unitNamed(summaries, "read_item");
    expect(callTo(route, "query.first().deactivate")).toBe(
      summaryIdentifier(unitNamed(summaries, "deactivate")),
    );
    expect(callTo(route, "names.deactivate")).toBe(undefined);
  });

  it("follows a method read off what a condition or a helper looks up only sometimes", async () => {
    writeItemModel();
    write("app/main.py", [
      ...APP_HEADER,
      "from app.models import Item",
      "",
      "def find_item(session, item_id):",
      "    return session.get(Item, item_id) if item_id else None",
      "",
      '@app.get("/items")',
      "def read_item(session, item_id):",
      "    item = find_item(session, item_id)",
      "    item.deactivate()",
      "    other = session.get(Item, item_id) if item_id else None",
      "    return other.deactivate()",
    ]);

    const summaries = await extractWithModels();
    const model = summaryIdentifier(unitNamed(summaries, "deactivate"));
    const route = unitNamed(summaries, "read_item");
    expect(callTo(route, "item.deactivate")).toBe(model);
    expect(callTo(route, "other.deactivate")).toBe(model);
  });

  it("follows a query chain the pack said narrows to one of the model", async () => {
    writeItemModel();
    write("app/main.py", [
      ...APP_HEADER,
      "from app.models import Item",
      "",
      '@app.get("/items")',
      "def read_item(session, owner):",
      "    item = session.query(Item).filter(owner).first()",
      "    return item.deactivate()",
    ]);

    const summaries = await extractWithModels();
    const model = unitNamed(summaries, "deactivate");
    expect(callTo(unitNamed(summaries, "read_item"), "item.deactivate")).toBe(
      summaryIdentifier(model),
    );
  });

  it("follows a statement built by the library's own function into the call that runs it", async () => {
    writeItemModel();
    write("app/main.py", [
      ...APP_HEADER,
      "from sqlmodel import select",
      "from app.models import Item",
      "",
      '@app.get("/items")',
      "def read_item(session):",
      "    item = session.exec(select(Item)).first()",
      "    return item.deactivate()",
    ]);

    const summaries = await extractWithModels();
    const model = unitNamed(summaries, "deactivate");
    expect(callTo(unitNamed(summaries, "read_item"), "item.deactivate")).toBe(
      summaryIdentifier(model),
    );
  });

  it("follows a model two classes below a base the library built by a call", async () => {
    write("app/database.py", [
      "from sqlalchemy.orm import declarative_base",
      "",
      "Base = declarative_base()",
    ]);
    write("app/models.py", [
      "from app.database import Base",
      "",
      "class TimeStamped(Base):",
      "    pass",
      "",
      "class Item(TimeStamped):",
      "    def deactivate(self):",
      "        return self",
    ]);
    write("app/main.py", [
      ...APP_HEADER,
      "from app.models import Item",
      "",
      '@app.get("/items")',
      "def read_item(session, item_id):",
      "    item = session.get(Item, item_id)",
      "    return item.deactivate()",
    ]);

    const summaries = await extractWithModels();
    const model = unitNamed(summaries, "deactivate");
    expect(callTo(unitNamed(summaries, "read_item"), "item.deactivate")).toBe(
      summaryIdentifier(model),
    );
  });

  it("says nothing about a call the pack declared no method of that name for", async () => {
    writeItemModel();
    write("app/main.py", [
      ...APP_HEADER,
      "from app.models import Item",
      "",
      '@app.get("/items")',
      "def read_item(session, item_id):",
      "    item = session.fetch(Item, item_id)",
      "    return item.deactivate()",
    ]);

    const summaries = await extractWithModels();
    expect(
      callTo(unitNamed(summaries, "read_item"), "item.deactivate"),
    ).toBeUndefined();
  });
});

/** The summary for what a file does when it loads, or undefined when it does nothing. */
function moduleInitOf(
  summaries: BehavioralSummary[],
  file: string,
): BehavioralSummary | undefined {
  return summaries.find(
    (summary) =>
      summary.kind === "module-init" && summary.location.file === file,
  );
}

function moduleInitIn(
  summaries: BehavioralSummary[],
  file: string,
): BehavioralSummary {
  const found = moduleInitOf(summaries, file);
  if (found === undefined) {
    throw new Error(`nothing says what ${file} does when it loads`);
  }
  return found;
}

/** A job that runs its work in a project function, with no handler anywhere. */
function writeSyncWork(): void {
  write("app/work.py", [
    "def sync_accounts(pool):",
    "    return pool.run()",
    "",
    "def make_pool(settings):",
    "    return settings",
  ]);
}

describe("what a module calls when it loads", () => {
  it("follows a call written as a statement of its own", async () => {
    writeSyncWork();
    write("app/job.py", [
      "from app.work import sync_accounts",
      "",
      "sync_accounts(None)",
    ]);

    const summaries = await extract();
    const work = unitNamed(summaries, "sync_accounts");
    expect(work.kind).toBe("library");
    expect(callTo(moduleInitIn(summaries, "app/job.py"), "sync_accounts")).toBe(
      summaryIdentifier(work),
    );
  });

  it("follows a call written as an argument of another call", async () => {
    writeSyncWork();
    write("app/job.py", [
      "import asyncio",
      "",
      "from app.work import sync_accounts",
      "",
      "asyncio.run(sync_accounts(None))",
    ]);

    const summaries = await extract();
    expect(callTo(moduleInitIn(summaries, "app/job.py"), "sync_accounts")).toBe(
      summaryIdentifier(unitNamed(summaries, "sync_accounts")),
    );
  });

  it("follows a call the process exits on", async () => {
    writeSyncWork();
    write("app/job.py", [
      "import sys",
      "",
      "from app.work import sync_accounts",
      "",
      "sys.exit(sync_accounts(None))",
    ]);

    const summaries = await extract();
    expect(callTo(moduleInitIn(summaries, "app/job.py"), "sync_accounts")).toBe(
      summaryIdentifier(unitNamed(summaries, "sync_accounts")),
    );
  });

  it("follows a call written under the script guard", async () => {
    writeSyncWork();
    write("app/job.py", [
      "from app.work import sync_accounts",
      "",
      'if __name__ == "__main__":',
      "    sync_accounts(None)",
    ]);

    const summaries = await extract();
    expect(callTo(moduleInitIn(summaries, "app/job.py"), "sync_accounts")).toBe(
      summaryIdentifier(unitNamed(summaries, "sync_accounts")),
    );
  });

  it("follows a call written as a variable's initializer", async () => {
    writeSyncWork();
    write("app/job.py", [
      "from app.work import make_pool",
      "",
      "pool = make_pool({})",
    ]);

    const summaries = await extract();
    expect(callTo(moduleInitIn(summaries, "app/job.py"), "make_pool")).toBe(
      summaryIdentifier(unitNamed(summaries, "make_pool")),
    );
  });

  it("leaves the module-init summary without a boundary", async () => {
    writeSyncWork();
    write("app/job.py", [
      "from app.work import sync_accounts",
      "",
      "sync_accounts(None)",
    ]);

    const summaries = await extract();
    expect(
      moduleInitIn(summaries, "app/job.py").identity.boundaryBinding,
    ).toBeNull();
  });

  it("says nothing about a file whose only calls are inside a function", async () => {
    writeSyncWork();
    write("app/job.py", [
      "from app.work import sync_accounts",
      "",
      "def run(pool):",
      "    return sync_accounts(pool)",
    ]);

    const summaries = await extract();
    expect(moduleInitOf(summaries, "app/job.py")).toBeUndefined();
    expect(
      summaries.filter((summary) => summary.identity.name === "sync_accounts"),
    ).toEqual([]);
  });

  it("does not treat a decorator as a call the module makes", async () => {
    write("app/wrap.py", [
      "def trace():",
      "    def apply(fn):",
      "        return fn",
      "    return apply",
    ]);
    write("app/job.py", [
      "from app.wrap import trace",
      "",
      "@trace()",
      "def run():",
      "    return 1",
    ]);

    const summaries = await extract();
    expect(moduleInitOf(summaries, "app/job.py")).toBeUndefined();
  });

  it("gives a function one summary when a route and module scope both reach it", async () => {
    write("app/store.py", ["def read_orders():", "    return []"]);
    write("app/main.py", [
      ...APP_HEADER,
      "from app.store import read_orders",
      "",
      '@app.get("/orders")',
      "def list_orders():",
      "    return read_orders()",
      "",
      "read_orders()",
    ]);

    const summaries = await extract();
    const reached = summaries.filter(
      (summary) => summary.identity.name === "read_orders",
    );
    expect(reached).toHaveLength(1);
    expect(callTo(unitNamed(summaries, "list_orders"), "read_orders")).toBe(
      summaryIdentifier(reached[0]),
    );
    expect(callTo(moduleInitIn(summaries, "app/main.py"), "read_orders")).toBe(
      summaryIdentifier(reached[0]),
    );
  });

  it("keeps the load-time environment reads beside the calls", async () => {
    writeSyncWork();
    write("app/job.py", [
      "import os",
      "",
      "from app.work import sync_accounts",
      "",
      'dsn = os.environ["ORDERS_DSN"]',
      "sync_accounts(dsn)",
    ]);

    const summaries = await extract();
    const moduleInit = moduleInitIn(summaries, "app/job.py");
    expect(
      moduleInit.transitions.flatMap((transition) =>
        transition.effects.flatMap((effect) =>
          effect.type === "interaction" &&
          effect.interaction.class === "config-read"
            ? [effect.interaction.name]
            : [],
        ),
      ),
    ).toEqual(["ORDERS_DSN"]);
    expect(callTo(moduleInit, "sync_accounts")).toBe(
      summaryIdentifier(unitNamed(summaries, "sync_accounts")),
    );
  });

  it("follows calling a callable instance into its class __call__ method", async () => {
    write("app/guards.py", [
      "class BaseChecker:",
      "    def __init__(self, label):",
      "        self.label = label",
      "    def __call__(self, req):",
      "        return self.verify(req)",
      "    def verify(self, req):",
      "        return False",
      "",
      "class AdminChecker(BaseChecker):",
      "    def verify(self, req):",
      "        return True",
      "",
      "check_admin = AdminChecker('admin')",
    ]);
    write("app/main.py", [
      ...APP_HEADER,
      "from app.guards import AdminChecker, check_admin",
      "",
      '@app.get("/admin")',
      "def read_admin():",
      "    check_admin(None)",
      "    AdminChecker('inline')(None)",
      "    return {}",
    ]);

    const summaries = await extract();
    const callSummary = summaries.find(
      (s) =>
        s.identity.name === "__call__" &&
        s.receiverClass?.name === "AdminChecker",
    );
    expect(callSummary).toBeDefined();
    const verifySummary = summaries.find(
      (s) =>
        s.identity.exportPath?.join(".") === "AdminChecker.verify" ||
        s.identity.name === "verify",
    );
    expect(verifySummary).toBeDefined();
    const route = unitNamed(summaries, "read_admin");
    expect(route.gaps).toEqual([]);
  });

  it("stops when calling an instance of a class without __call__", async () => {
    write("app/main.py", [
      ...APP_HEADER,
      "from outside import ExternalBase",
      "",
      "class Plain:",
      "    pass",
      "",
      "class External(ExternalBase):",
      "    pass",
      "",
      '@app.get("/plain")',
      "def call_plain():",
      "    p = Plain()",
      "    p()",
      "    e = External()",
      "    e()",
      "    return {}",
    ]);

    const summaries = await extract();
    const route = unitNamed(summaries, "call_plain");
    expect(route.gaps).toEqual([]);
    expect(summaries.filter((s) => s.identity.name === "__call__")).toEqual([]);
  });
});
