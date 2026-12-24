/** Writes the programs in Python, with FastAPI routes as the callers. */

import { indented } from "../indirection/language.js";
import { CALLERS, callerPath, programId, valuesOf } from "./program.js";

import type { Helper, Thing, Values, Way } from "./program.js";

type Use = (key: string) => string;

const USES: Record<Thing, Use> = {
  url: (key) => `return requests.get("https://api.example.com/" + ${key})`,
  table: (key) =>
    `return client.query("SELECT id FROM \`shop.sales." + ${key} + "\`")`,
  queue: (key) => `return worker.send_task(${key})`,
  env: (key) => `return os.environ[${key}]`,
  status: (key) => `return JSONResponse({}, status_code=${key})`,
  route: (key) => `@app.get(${key})\ndef read():\n    return {}`,
};

const HEADS: Record<Thing, string> = {
  url: "import requests\nfrom fastapi import FastAPI\n\napp = FastAPI()",
  table:
    "from fastapi import FastAPI\nfrom google.cloud import bigquery\n\napp = FastAPI()\nclient = bigquery.Client()",
  queue:
    'from celery import Celery\nfrom fastapi import FastAPI\n\napp = FastAPI()\nworker = Celery("shop")',
  env: "import os\n\nfrom fastapi import FastAPI\n\napp = FastAPI()",
  status:
    "from fastapi import FastAPI\nfrom fastapi.responses import JSONResponse\n\napp = FastAPI()",
  route: "from fastapi import FastAPI\n\napp = FastAPI()",
};

const GAP = "\n\n\n";

function block(before: string, body: string): string {
  return `${before}:\n${indented(body, "    ")}`;
}

/** The class whose `pull` uses the key, with what gives it one in front. */
function client(before: string, use: Use, key = "self.key"): string {
  return block(
    "class Client",
    `${before}\n\n${block("def pull(self)", use(key))}`,
  );
}

function subclasses(member: (value: string) => string, values: Values) {
  return [
    block("class First(Client)", member(values.first)),
    block("class Second(Client)", member(values.second)),
  ].join(GAP);
}

const WRITERS: Record<Way, (use: Use, values: Values) => Helper> = {
  argument: (use, { first, second }) => ({
    definitions: block("def pull(key)", use("key")),
    calls: [`pull(${first})`, `pull(${second})`],
  }),
  leftOut: (use, { first, second }) => ({
    definitions: block(`def pull(key=${first})`, use("key")),
    calls: ["pull()", `pull(${second})`],
  }),
  field: (use, { first, second }) => ({
    definitions: block("def pull(options)", use('options["key"]')),
    calls: [`pull({"key": ${first}})`, `pull({"key": ${second}})`],
  }),
  passedOn: (use, { first, second }) => ({
    definitions: `${block("def pull(key)", use("key"))}${GAP}${block("def forward(key)", "return pull(key)")}`,
    calls: [`forward(${first})`, `forward(${second})`],
  }),
  rest: (use, { first, second }) => ({
    definitions: block("def pull(*keys)", use("keys[0]")),
    calls: [`pull(${first})`, `pull(${second})`],
  }),
  restPassedOn: (use, { first, second }) => ({
    definitions: `${block("def pull(key)", use("key"))}${GAP}${block("def forward(*keys)", "return pull(*keys)")}`,
    calls: [`forward(${first})`, `forward(${second})`],
  }),
  option: (use, { first, second }) => ({
    definitions: block("def pull(**options)", use('options["key"]')),
    calls: [`pull(key=${first})`, `pull(key=${second})`],
  }),
  optionsPassedOn: (use, { first, second }) => ({
    definitions: `${block("def pull(key)", use("key"))}${GAP}${block("def forward(**options)", "return pull(**options)")}`,
    calls: [`forward(key=${first})`, `forward(key=${second})`],
  }),
  compared: (use, { first, second }) => ({
    definitions: block(
      "def pull(kind)",
      `${block('if kind == "x"', use(first))}\n\n${use(second)}`,
    ),
    calls: ['pull("x")', 'pull("y")'],
  }),
  loop: (use, { first, second }) => ({
    definitions: block("def pull(key)", use("key")),
    calls: [`[pull(key) for key in [${first}, ${second}]]`],
  }),
  closure: (use, { first, second }) => ({
    definitions: `${block(
      "def puller(key)",
      `${block("def pull()", use("key"))}\n\nreturn pull`,
    )}${GAP}pull_first = puller(${first})\npull_second = puller(${second})`,
    calls: ["pull_first()", "pull_second()"],
  }),
  constructed: (use, { first, second }) => ({
    definitions: client(
      block("def __init__(self, key)", "self.key = key"),
      use,
    ),
    calls: [`Client(${first}).pull()`, `Client(${second}).pull()`],
  }),
  written: (use, { first, second, never }) => ({
    definitions: `${client(
      block("def __init__(self)", `self.key = ${never}`),
      use,
    )}${GAP}first_client = Client()\nfirst_client.key = ${first}\n\nsecond_client = Client()\nsecond_client.key = ${second}`,
    calls: ["first_client.pull()", "second_client.pull()"],
  }),
  subclassField: (use, values) => ({
    definitions: `${client(`key = ${values.never}`, use)}${GAP}${subclasses(
      (value) => `key = ${value}`,
      values,
    )}`,
    calls: ["First().pull()", "Second().pull()"],
  }),
  subclassMethod: (use, values) => ({
    definitions: `${client(
      block("def key(self)", "raise NotImplementedError"),
      use,
      "self.key()",
    )}${GAP}${subclasses(
      (value) => block("def key(self)", `return ${value}`),
      values,
    )}`,
    calls: ["First().pull()", "Second().pull()"],
  }),
};

function callersText(thing: Thing, id: string, calls: Helper["calls"]): string {
  if (thing === "route") {
    return calls.join("\n");
  }

  const callers = calls.map((call, index) => {
    const name = CALLERS[index] ?? "first";
    const decorator = `@app.get("${callerPath(id, name)}")`;
    return thing === "status"
      ? `${decorator}\n${block(`def ${name}_route()`, `return ${call}`)}`
      : `${block(`def ${name}()`, `return ${call}`)}${GAP}${decorator}\n${block(`def ${name}_route()`, `${name}()\nreturn {}`)}`;
  });
  return callers.join(GAP);
}

/** The program, or null for one that wouldn't work, such as a loop that sends two responses. */
export function pythonProgram(way: Way, thing: Thing): string | null {
  if (way === "loop" && thing === "status") {
    return null;
  }

  const id = programId(way, thing);
  const { definitions, calls } = WRITERS[way](USES[thing], valuesOf(thing, id));
  return `${[HEADS[thing], definitions, callersText(thing, id, calls)].join(GAP)}\n`;
}
