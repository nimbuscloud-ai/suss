/**
 * What a handler sends must not depend on which handler was read before
 * it. The reads of a helper are shared between handlers, so a file added
 * to a project would otherwise show up as a change in a handler that
 * didn't change. Each program here is read in several orders over one
 * project, and each handler alone.
 */

import { afterAll, describe, expect, it } from "vitest";

import { packProject, removePackProjects } from "./__fixtures__/packProject.js";
import { diceFrom } from "./__fixtures__/randomHandlers.js";
import {
  branchesOf,
  NET_HTTP,
  sent,
  WRITER,
} from "./__fixtures__/responseUnits.js";

import type { Dice } from "./__fixtures__/randomHandlers.js";

afterAll(removePackProjects);

/** The condition a branch gets where its other ones don't say all of when it is taken. */
const MERGED =
  "unmodeled control flow (several paths of a function were made into one)";

type Sent = Record<string, string[]>;

/** What each handler sends, reading them in the order given over one project. */
async function sentInOrder(
  source: string,
  handlers: readonly string[],
): Promise<Sent> {
  const project = await packProject({ "app/app.go": source });
  const read: Sent = {};
  for (const handler of handlers) {
    read[handler] = sent(
      await branchesOf(
        project,
        "app/app.go",
        `func ${handler}(`,
        NET_HTTP,
        WRITER,
      ),
    );
  }
  return read;
}

/** What each handler sends when it is the only one read. */
async function sentAlone(
  source: string,
  handlers: readonly string[],
): Promise<Sent> {
  const each = await Promise.all(
    handlers.map((handler) => sentInOrder(source, [handler])),
  );
  return Object.assign({}, ...each);
}

function programOf(...functions: readonly string[]): string {
  return `package app\n\nimport "net/http"\n\n${functions.join("\n\n")}\n`;
}

const upTo = (count: number) => Array.from({ length: count }, (_, at) => at);

/** Functions that each call all the others, which is the circle with the most ways round it. */
function circleOf(count: number): string[] {
  return upTo(count).map((at) => {
    const calls = upTo(count)
      .filter((one) => one !== at)
      .map(
        (one) => `	if n > ${one} {\n		step${one}(w, n-1)\n		return\n	}`,
      );
    return `func step${at}(w http.ResponseWriter, n int) {
	if n == ${at} {
		w.WriteHeader(${400 + at})
		return
	}
${calls.join("\n")}
}`;
  });
}

describe("handlers that share helpers", () => {
  it("get the same responses in any order, where helpers call each other or go past the depth", async () => {
    const source = programOf(
      `func attempt(w http.ResponseWriter, left int) {
	if left == 0 {
		http.Error(w, "no", 503)
		return
	}
	again(w, left)
}`,
      `func again(w http.ResponseWriter, left int) {
	if left > 5 {
		http.Error(w, "busy", 429)
		return
	}
	attempt(w, left-1)
}`,
      "func start(w http.ResponseWriter, r *http.Request) { attempt(w, 3) }",
      "func resume(w http.ResponseWriter, r *http.Request) { again(w, 3) }",
      ...upTo(7).map(
        (at) => `func call${at}(w http.ResponseWriter) { call${at + 1}(w) }`,
      ),
      `func call7(w http.ResponseWriter) { http.Error(w, "no", 400) }`,
      "func deep(w http.ResponseWriter) { call0(w) }",
      "func eight(w http.ResponseWriter, r *http.Request) { call0(w) }",
      "func nine(w http.ResponseWriter, r *http.Request) { deep(w) }",
    );
    const handlers = ["start", "resume", "eight", "nine"];
    const alone = await sentAlone(source, handlers);

    expect(alone).toEqual({
      start: [`429 when ${MERGED}`, `503 when ${MERGED}`],
      resume: [`503 when ${MERGED}`, `429 when not left == 0, ${MERGED}`],
      eight: ["400 when always"],
      nine: ["unread deep(w) (unread) when always"],
    });
    expect(await sentInOrder(source, handlers)).toEqual(alone);
    expect(await sentInOrder(source, [...handlers].reverse())).toEqual(alone);
  });

  it("get the same responses in any order, where one handler enters a circle of helpers in two places", async () => {
    const source = programOf(
      ...circleOf(3),
      `func many(w http.ResponseWriter, r *http.Request) {
	n := len(r.Method)
	if n == 0 {
		step0(w, n)
		return
	}
	step1(w, n)
}`,
      "func one(w http.ResponseWriter, r *http.Request) { step1(w, len(r.Method)) }",
    );
    const alone = await sentAlone(source, ["many", "one"]);

    expect(alone.many?.filter((one) => one.startsWith("unread"))).toEqual([]);
    expect(await sentInOrder(source, ["many", "one"])).toEqual(alone);
    expect(await sentInOrder(source, ["one", "many"])).toEqual(alone);
  });

  // One test for each program, so the time limit covers one program and a
  // slow machine doesn't run out of it partway through all thirty.
  it.each(upTo(30))(
    "get the same responses in any order, over random helpers from seed %i",
    async (seed) => {
      const orders = [
        [0, 1, 2],
        [2, 1, 0],
        [1, 2, 0],
      ].map((order) => order.map((at) => `serve${at}`));
      const source = randomCircles(diceFrom(seed));
      const alone = await sentAlone(source, ["serve0", "serve1", "serve2"]);
      for (const order of orders) {
        const found = await sentInOrder(source, order);
        expect(found, `${order.join()}\n${source}`).toEqual(alone);
      }
      removePackProjects();
    },
  );
});

const HELPERS = 5;

/** Three handlers over helpers that call any of the others, themselves included, straight or through a function literal. */
function randomCircles(dice: Dice): string {
  const call = (code: string) =>
    `step${dice(HELPERS)}(w, b, ${dice(2) === 0 ? code : 500 + dice(5)}, n)`;
  const statements: readonly ((code: string) => string)[] = [
    (code) => `w.WriteHeader(${code})`,
    (code) => `http.Error(w, "no", ${code})\nreturn`,
    (code) => `b.status = ${code}`,
    () => "b.send()",
    () => `run(func() { ${call("503")} }, w)`,
    call,
    call,
    call,
  ];
  const statement = (code: string): string =>
    statements[dice(statements.length)]?.(code) ?? "";
  const body = (code: string) =>
    upTo(1 + dice(3))
      .map(() =>
        dice(2) === 0
          ? statement(code)
          : `if n == ${dice(4)} {\n${statement(code)}\n}`,
      )
      .join("\n");
  return programOf(
    "type reply struct {\n	w      http.ResponseWriter\n	status int\n}",
    "func (b *reply) send() { b.w.WriteHeader(b.status) }",
    "func run(then func(), w http.ResponseWriter) { then() }",
    ...upTo(HELPERS).map(
      (at) =>
        `func step${at}(w http.ResponseWriter, b *reply, code int, n int) {\n${body("code")}\n}`,
    ),
    ...upTo(3).map(
      (at) =>
        `func serve${at}(w http.ResponseWriter, r *http.Request) {\nn := len(r.Method)\nb := &reply{w: w, status: 299}\n${body("418")}\n}`,
    ),
  );
}
