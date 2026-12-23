/**
 * A Python route reaching the database two calls away, through the
 * pipeline a user runs: extract with a FastAPI-shaped pack that also
 * knows SQLAlchemy, write the summaries out, then ask what the route
 * reaches. The answer has to come from the summaries alone, so the
 * helpers the route calls need summaries of their own and each call
 * has to say which summary it lands on.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { extractPythonProject, findPythonFiles } from "@suss/adapter-python";
import { functionOf, readCallFacts, touchesOfUnits } from "@suss/checker";
import fastapiFramework from "@suss/packs/fastapi";
import sqlalchemyFramework from "@suss/packs/sqlalchemy";

import { answerQuestion } from "./ask.js";
import { preloadWhySessions } from "./askWhy.js";
import { relativizeSummaryPaths } from "./extract.js";

import type { DeclaredRoutes, PythonPack } from "@suss/adapter-python";
import type { BehavioralSummary } from "@suss/behavioral-ir";

/** The routes the shipped FastAPI pack declares, read here with fewer of its conventions. */
function fastapiRoutes(): DeclaredRoutes {
  const [pattern] = fastapiFramework().discovery;
  if (pattern?.type !== "decoratedFunctionRoute") {
    throw new Error("the FastAPI pack declares its routes first");
  }
  return pattern.routes;
}

const fastapiLike: PythonPack = {
  name: "fastapi",
  protocol: "http",
  discovery: [
    {
      type: "decoratedFunctionRoute",
      importModule: ["fastapi"],
      routes: fastapiRoutes(),
      pathParamSyntax: "braces",
      defaultStatusCode: 200,
    },
  ],
};

let dir: string;

beforeAll(async () => {
  await preloadWhySessions();
});

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-python-reach-cli-"));
  write("app/store.py", [
    "from sqlalchemy import select",
    "",
    "def read_orders():",
    "    return select(Orders.id).all()",
  ]);
  write("app/service.py", [
    "from app.store import read_orders",
    "",
    "def orders_for(user):",
    "    return read_orders()",
  ]);
  write("app/main.py", [
    "from fastapi import FastAPI",
    "from app.service import orders_for",
    "",
    "app = FastAPI()",
    "",
    '@app.get("/orders")',
    "def list_orders():",
    "    return orders_for(1)",
  ]);
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function write(relPath: string, lines: string[]): void {
  const full = path.join(dir, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, `${lines.join("\n")}\n`);
}

async function extracted(): Promise<BehavioralSummary[]> {
  const { summaries } = await extractPythonProject({
    files: findPythonFiles(dir),
    packs: [fastapiLike, sqlalchemyFramework({ storageSystem: "postgresql" })],
    roots: [dir],
    projectRoot: dir,
  });
  for (const summary of summaries) {
    relativizeSummaryPaths(summary, dir);
  }
  return summaries;
}

describe("what a Python route reaches", () => {
  it("finds the database two calls below the route through the call facts", async () => {
    const summaries = await extracted();
    const route = summaries.find((summary) => summary.kind === "handler");
    expect(route).toBeDefined();

    const facts = readCallFacts(summaries);
    const reached = facts.reachedFrom([functionOf(route as BehavioralSummary)]);
    const paths = [...reached.values()].map((hops) =>
      hops.map((hop) => hop.callee),
    );
    expect(paths).toContainEqual(["orders_for", "read_orders"]);

    const touched = [...reached.keys()].flatMap((fn) =>
      touchesOfUnits(facts.units.get(fn) ?? []),
    );
    const store = summaries.find(
      (summary) => summary.identity.name === "read_orders",
    );
    expect(store?.kind).toBe("library");
    expect(
      touched
        .filter((touch) => touch.summary === store)
        .map((touch) => touch.touched.label),
    ).toEqual(["function-call:reachable", "postgresql:Orders"]);
  });

  it("answers the question the way a user asks it", async () => {
    const summaries = await extracted();
    const out = path.join(dir, "summaries");
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, "code.json"), JSON.stringify(summaries));

    const { exitCode, answer } = answerQuestion({
      question: "what does GET /orders reach",
      dir: out,
      output: path.join(dir, "answer.txt"),
    });

    expect(exitCode).toBe(0);
    const text = fs.readFileSync(path.join(dir, "answer.txt"), "utf8");
    expect(answer?.headline).toContain("reaches 1 boundary");
    expect(text).toContain("reads postgresql:Orders");
  });

  it("walks the chain for a why question without asking TypeScript to prove a Python hop", async () => {
    const summaries = await extracted();
    const out = path.join(dir, "summaries");
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, "code.json"), JSON.stringify(summaries));

    const { exitCode } = answerQuestion({
      question: "why does GET /orders reach read_orders",
      dir: out,
      project: dir,
      output: path.join(dir, "answer.txt"),
    });

    expect(exitCode).toBe(0);
    const text = fs.readFileSync(path.join(dir, "answer.txt"), "utf8");
    expect(text).toContain("list_orders -> orders_for -> read_orders");
    expect(text).toContain("calls orders_for, and that call runs orders_for");
    expect(text).not.toContain("without their resolution steps");
  });

  it("says the database read happens in the helper it calls, not in the route's own body", async () => {
    const summaries = await extracted();
    const out = path.join(dir, "summaries");
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, "code.json"), JSON.stringify(summaries));

    const { exitCode } = answerQuestion({
      question: "why does GET /orders reach postgresql:Orders",
      dir: out,
      project: dir,
      output: path.join(dir, "answer.txt"),
    });

    expect(exitCode).toBe(0);
    const text = fs.readFileSync(path.join(dir, "answer.txt"), "utf8");
    expect(text).toContain("list_orders -> orders_for -> read_orders");
    expect(text).toContain(
      "read_orders reads postgresql:Orders through select(Orders.id).all (app/store.py:3)",
    );
    expect(text).not.toContain("in its own body");
  });
});

describe("what a Python route reaches through a function passed by name", () => {
  beforeEach(() => {
    write("app/register.py", [
      "from sqlalchemy import select",
      "",
      "def build_index():",
      "    return select(Orders.id).all()",
      "",
      "def register(handler):",
      "    handler()",
    ]);
    write("app/build.py", [
      "from fastapi import FastAPI",
      "from app.register import build_index, register",
      "",
      "app = FastAPI()",
      "",
      '@app.get("/build")',
      "def run_build():",
      "    register(build_index)",
    ]);
  });

  it("finds the caller of build_index through register, not just the route", async () => {
    const summaries = await extracted();
    const out = path.join(dir, "summaries");
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, "code.json"), JSON.stringify(summaries));

    const { exitCode, answer } = answerQuestion({
      question: "what calls build_index",
      dir: out,
      output: path.join(dir, "answer.txt"),
    });

    expect(exitCode).toBe(0);
    expect(answer?.headline).toContain("1 unit calls");
    const text = fs.readFileSync(path.join(dir, "answer.txt"), "utf8");
    expect(text).toContain("register");
  });

  it("no longer ends at the parameter: register's own gap is gone, and the route reaches the boundary through it", async () => {
    const summaries = await extracted();
    const register = summaries.find(
      (summary) => summary.identity.name === "register",
    );
    expect(
      register?.gaps.filter((gap) => gap.type === "unfollowedCall"),
    ).toEqual([]);

    const out = path.join(dir, "summaries");
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, "code.json"), JSON.stringify(summaries));

    const { exitCode, answer } = answerQuestion({
      question: "what does GET /build reach",
      dir: out,
      output: path.join(dir, "answer.txt"),
    });

    expect(exitCode).toBe(0);
    expect(answer?.headline).toContain("reaches 1 boundary");
    const text = fs.readFileSync(path.join(dir, "answer.txt"), "utf8");
    expect(text).toContain("reads postgresql:Orders");
    expect(text).not.toContain("unfollowedCall");
  });
});

describe("what a Python route reaches through a project's own guard", () => {
  beforeEach(() => {
    write("app/guards.py", [
      "def require_admin(handler):",
      "    def checked(*args):",
      "        return handler(*args)",
      "    return checked",
    ]);
    write("app/main.py", [
      "from fastapi import FastAPI",
      "from app.guards import require_admin",
      "from app.store import read_orders",
      "",
      "app = FastAPI()",
      "guarded_read = require_admin(read_orders)",
      "",
      '@app.get("/orders")',
      "def list_orders():",
      "    return guarded_read()",
    ]);
  });

  it("reaches the database through the function the guard was given", async () => {
    const summaries = await extracted();
    const out = path.join(dir, "summaries");
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, "code.json"), JSON.stringify(summaries));

    const { exitCode } = answerQuestion({
      question: "why does GET /orders reach postgresql:Orders",
      dir: out,
      project: dir,
      output: path.join(dir, "answer.txt"),
    });

    expect(exitCode).toBe(0);
    const text = fs.readFileSync(path.join(dir, "answer.txt"), "utf8");
    expect(text).toContain("that call runs read_orders");
    expect(text).toContain(
      "calls require_admin (app/guards.py:1), a factory that passes its argument through",
    );
  });
});
