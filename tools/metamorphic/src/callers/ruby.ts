/** Writes the programs in Ruby, with Sidekiq jobs or controller actions as the callers. */

import { indented } from "../indirection/language.js";
import { CALLERS, callerPath, programId, valuesOf } from "./program.js";

import type { CallerName, Helper, Thing, Values, Way } from "./program.js";

type Use = (key: string) => string;

/** Rails registers its routes in one file, so no helper takes a route's path. */
type RubyThing = Exclude<Thing, "route">;

const USES: Record<RubyThing, Use> = {
  url: (key) => `Net::HTTP.get(URI("https://api.example.com/#{${key}}"))`,
  table: (key) => `CONN.exec("SELECT id FROM #{${key}}")`,
  queue: (key) => `${key}.perform_async(1)`,
  env: (key) => `ENV[${key}]`,
  status: (key) => `render(json: {}, status: ${key})`,
};

export function rubyConstant(id: string): string {
  return id.replace(/(?:^|_)([a-z])/g, (_match, letter: string) =>
    letter.toUpperCase(),
  );
}

export function jobName(id: string, caller: CallerName): string {
  return `${rubyConstant(id)}${rubyConstant(caller)}Job`;
}

function block(before: string, ...body: readonly string[]): string {
  return `${before}\n${indented(body.join("\n\n"), "  ")}\nend`;
}

/** The helper as a method of the program's own module, whose name is `name`. */
type Writer = (use: Use, values: Values, name: string) => Helper;

function inModule(
  name: string,
  before: string,
  body: string,
  ...more: readonly string[]
): string {
  return block(`module ${name}`, block(`def self.${before}`, body), ...more);
}

function client(name: string, before: string, use: Use, key = "@key"): string {
  return block(`class ${name}Client`, before, block("def pull", use(key)));
}

function subclasses(
  name: string,
  member: (value: string) => string,
  values: Values,
): string {
  return [
    block(`class ${name}First < ${name}Client`, member(values.first)),
    block(`class ${name}Second < ${name}Client`, member(values.second)),
  ].join("\n\n");
}

const WRITERS: Record<Way, Writer> = {
  argument: (use, { first, second }, name) => ({
    definitions: inModule(name, "pull(key)", use("key")),
    calls: [`${name}.pull(${first})`, `${name}.pull(${second})`],
  }),
  leftOut: (use, { first, second }, name) => ({
    definitions: inModule(name, `pull(key = ${first})`, use("key")),
    calls: [`${name}.pull`, `${name}.pull(${second})`],
  }),
  field: (use, { first, second }, name) => ({
    definitions: inModule(name, "pull(options)", use("options[:key]")),
    calls: [
      `${name}.pull({ key: ${first} })`,
      `${name}.pull({ key: ${second} })`,
    ],
  }),
  passedOn: (use, { first, second }, name) => ({
    definitions: inModule(
      name,
      "pull(key)",
      use("key"),
      block("def self.forward(key)", "pull(key)"),
    ),
    calls: [`${name}.forward(${first})`, `${name}.forward(${second})`],
  }),
  rest: (use, { first, second }, name) => ({
    definitions: inModule(name, "pull(*keys)", use("keys[0]")),
    calls: [`${name}.pull(${first})`, `${name}.pull(${second})`],
  }),
  restPassedOn: (use, { first, second }, name) => ({
    definitions: inModule(
      name,
      "pull(key)",
      use("key"),
      block("def self.forward(*keys)", "pull(*keys)"),
    ),
    calls: [`${name}.forward(${first})`, `${name}.forward(${second})`],
  }),
  option: (use, { first, second }, name) => ({
    definitions: inModule(name, "pull(**options)", use("options[:key]")),
    calls: [`${name}.pull(key: ${first})`, `${name}.pull(key: ${second})`],
  }),
  optionsPassedOn: (use, { first, second }, name) => ({
    definitions: inModule(
      name,
      "pull(key:)",
      use("key"),
      block("def self.forward(**options)", "pull(**options)"),
    ),
    calls: [
      `${name}.forward(key: ${first})`,
      `${name}.forward(key: ${second})`,
    ],
  }),
  compared: (use, { first, second }, name) => ({
    definitions: inModule(name, "pull(kind)", eitherOf(use, first, second)),
    calls: [`${name}.pull("x")`, `${name}.pull("y")`],
  }),
  loop: (use, { first, second }, name) => ({
    definitions: inModule(name, "pull(key)", use("key")),
    calls: [`[${first}, ${second}].each { |key| ${name}.pull(key) }`],
  }),
  closure: (use, { first, second }, name) => ({
    definitions: inModule(
      name,
      "puller(key)",
      `-> { ${use("key")} }`,
      `FIRST = puller(${first})\nSECOND = puller(${second})`,
    ),
    calls: [`${name}::FIRST.call`, `${name}::SECOND.call`],
  }),
  constructed: (use, { first, second }, name) => ({
    definitions: client(name, block("def initialize(key)", "@key = key"), use),
    calls: [
      `${name}Client.new(${first}).pull`,
      `${name}Client.new(${second}).pull`,
    ],
  }),
  written: (use, { first, second, never }, name) => ({
    definitions: client(
      name,
      `attr_writer :key\n\n${block("def initialize", `@key = ${never}`)}`,
      use,
    ),
    calls: [first, second].map(
      (value) =>
        `client = ${name}Client.new\nclient.key = ${value}\nclient.pull`,
    ) as [string, string],
  }),
  subclassField: (use, values, name) => ({
    definitions: `${client(name, `KEY = ${values.never}`, use, "self.class::KEY")}\n\n${subclasses(name, (value) => `KEY = ${value}`, values)}`,
    calls: [`${name}First.new.pull`, `${name}Second.new.pull`],
  }),
  subclassMethod: (use, values, name) => ({
    definitions: `${client(name, block("def key", "raise NotImplementedError"), use, "key")}\n\n${subclasses(name, (value) => block("def key", value), values)}`,
    calls: [`${name}First.new.pull`, `${name}Second.new.pull`],
  }),
};

function eitherOf(use: Use, first: string, second: string): string {
  return `if kind == "x"\n  ${use(first)}\nelse\n  ${use(second)}\nend`;
}

/**
 * The ways a controller can have. It renders with its own methods, so the
 * helper is a private method, and the other ways would need an object
 * that is given the controller.
 */
const IN_A_CONTROLLER: Partial<
  Record<Way, (use: Use, values: Values) => Helper>
> = {
  argument: (use, { first, second }) => ({
    definitions: block("def pull(key)", use("key")),
    calls: [`pull(${first})`, `pull(${second})`],
  }),
  leftOut: (use, { first, second }) => ({
    definitions: block(`def pull(key = ${first})`, use("key")),
    calls: ["pull", `pull(${second})`],
  }),
  field: (use, { first, second }) => ({
    definitions: block("def pull(options)", use("options[:key]")),
    calls: [`pull({ key: ${first} })`, `pull({ key: ${second} })`],
  }),
  passedOn: (use, { first, second }) => ({
    definitions: `${block("def pull(key)", use("key"))}\n\n${block("def forward(key)", "pull(key)")}`,
    calls: [`forward(${first})`, `forward(${second})`],
  }),
  rest: (use, { first, second }) => ({
    definitions: block("def pull(*keys)", use("keys[0]")),
    calls: [`pull(${first})`, `pull(${second})`],
  }),
  restPassedOn: (use, { first, second }) => ({
    definitions: `${block("def pull(key)", use("key"))}\n\n${block("def forward(*keys)", "pull(*keys)")}`,
    calls: [`forward(${first})`, `forward(${second})`],
  }),
  option: (use, { first, second }) => ({
    definitions: block("def pull(**options)", use("options[:key]")),
    calls: [`pull(key: ${first})`, `pull(key: ${second})`],
  }),
  optionsPassedOn: (use, { first, second }) => ({
    definitions: `${block("def pull(key:)", use("key"))}\n\n${block("def forward(**options)", "pull(**options)")}`,
    calls: [`forward(key: ${first})`, `forward(key: ${second})`],
  }),
  compared: (use, { first, second }) => ({
    definitions: block("def pull(kind)", eitherOf(use, first, second)),
    calls: ['pull("x")', 'pull("y")'],
  }),
  written: (use, { first, second }) => ({
    definitions: block("def pull", use("@key")),
    calls: [`@key = ${first}\npull`, `@key = ${second}\npull`],
  }),
};

function controllerText(id: string, { definitions, calls }: Helper): string {
  const actions = calls.map((call, index) =>
    block(`def ${CALLERS[index]}`, call),
  );
  return `${block(
    `class ${rubyConstant(id)}Controller < ApplicationController`,
    ...actions,
    "private",
    definitions,
  )}\n`;
}

function jobsText(id: string, { definitions, calls }: Helper): string {
  const jobs = calls.map((call, index) =>
    block(
      `class ${jobName(id, CALLERS[index] ?? "first")}`,
      "include Sidekiq::Job",
      block("def perform", call),
    ),
  );
  return `${[definitions, ...jobs].join("\n\n")}\n`;
}

const WORKERS: Values = {
  first: "AaaWorker",
  second: "BbbWorker",
  never: "ZzzWorker",
};

export interface RubyProgram {
  readonly file: string;
  readonly text: string;
}

/** The program, or null where Ruby has no such program. */
export function rubyProgram(way: Way, thing: Thing): RubyProgram | null {
  if (thing === "route") {
    return null;
  }

  const id = programId(way, thing);
  const values = thing === "queue" ? WORKERS : valuesOf(thing, id);
  if (thing === "status") {
    const helper = IN_A_CONTROLLER[way]?.(USES.status, values);
    return helper === undefined
      ? null
      : {
          file: `app/controllers/${id}_controller.rb`,
          text: controllerText(id, helper),
        };
  }

  const helper = WRITERS[way](USES[thing], values, rubyConstant(id));
  return { file: `app/jobs/${id}.rb`, text: jobsText(id, helper) };
}

/** The files the programs share: the routes, the connection and the workers. */
export function rubyFilesFor(
  statusIds: readonly string[],
): Record<string, string> {
  const routes = statusIds.flatMap((id) =>
    CALLERS.map((name) => `get "${callerPath(id, name)}", to: "${id}#${name}"`),
  );
  const workers = Object.values(WORKERS).map((name) =>
    block(`class ${name}`, "include Sidekiq::Job", "def perform(id) = nil"),
  );
  return {
    "config/routes.rb": `${block("Rails.application.routes.draw do", routes.join("\n"))}\n`,
    "app/controllers/application_controller.rb":
      "class ApplicationController < ActionController::API\nend\n",
    "app/jobs/workers.rb": `CONN = PG.connect(dbname: "shop")\n\n${workers.join("\n\n")}\n`,
  };
}
