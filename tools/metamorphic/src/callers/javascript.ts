/** Writes the programs in TypeScript, and in JavaScript with `require`. */

import { indented } from "../indirection/language.js";
import { CALLERS, callerPath, programId, valuesOf } from "./program.js";

import type { Helper, Thing, Values, Way } from "./program.js";

const USES: Record<Thing, (key: string) => string> = {
  url: (key) => `return fetch(\`https://api.example.com/\${${key}}\`);`,
  table: (key) => `return pool.query(\`SELECT id FROM \${${key}}\`);`,
  queue: (key) => `return new Queue(${key}).add("job", {});`,
  env: (key) => `return process.env[${key}];`,
  status: (key) => `return res.status(${key}).json({});`,
  route: (key) =>
    `return app.get(${key}, (_req, res) => {\n  res.json({});\n});`,
};

function braced(before: string, body: string): string {
  return `${before} {\n${indented(body, "  ")}\n}`;
}

/** The pieces that differ with the thing and with whether there are types. */
interface Pieces {
  readonly values: Values;
  readonly isTyped: boolean;
  readonly keyType: "string" | "number";
  readonly use: (key: string) => string;
  /** A parameter, with its type in TypeScript. */
  readonly typed: (name: string, type: string) => string;
  /** The parameters of a function that sends the response, or that does something else. */
  readonly parameters: (...more: readonly string[]) => string;
  readonly args: (...more: readonly string[]) => string;
}

function piecesFor(thing: Thing, values: Values, isTyped: boolean): Pieces {
  const typed = (name: string, type: string) =>
    isTyped ? `${name}: ${type}` : name;
  const isStatus = thing === "status";
  return {
    values,
    isTyped,
    keyType: isStatus ? "number" : "string",
    use: USES[thing],
    typed,
    parameters: (...more) =>
      [...(isStatus ? [typed("res", "Response")] : []), ...more].join(", "),
    args: (...more) => [...(isStatus ? ["res"] : []), ...more].join(", "),
  };
}

/** A helper that is called with something, once by each caller. */
function calledWith(
  definitions: string,
  name: string,
  { args }: Pieces,
  ...given: readonly [string, string]
): Helper {
  const call = (value: string) =>
    `${name}(${value === "" ? args() : args(value)})`;
  return { definitions, calls: [call(given[0]), call(given[1])] };
}

function pull(pieces: Pieces, parameter: string, key: string): string {
  return braced(
    `function pull(${pieces.parameters(parameter)})`,
    pieces.use(key),
  );
}

function classText(
  name: string,
  members: readonly string[],
  base?: string,
): string {
  return braced(
    `class ${name}${base === undefined ? "" : ` extends ${base}`}`,
    members.join("\n\n"),
  );
}

function pullMethod({ parameters, use }: Pieces, key: string): string {
  return braced(`pull(${parameters()})`, use(key));
}

/** The field with its value from the start. JavaScript sets it in the constructor. */
function keyField(
  { isTyped, keyType }: Pieces,
  value: string,
  isAgain: boolean,
): string {
  if (isTyped) {
    return `key${isAgain ? "" : `: ${keyType}`} = ${value};`;
  }

  return braced(
    "constructor()",
    `${isAgain ? "super();\n" : ""}this.key = ${value};`,
  );
}

function methodCalls(
  { args }: Pieces,
  first: string,
  second: string,
): Helper["calls"] {
  return [`${first}.pull(${args()})`, `${second}.pull(${args()})`];
}

const WRITERS: Record<Way, (pieces: Pieces) => Helper> = {
  argument: (pieces) =>
    calledWith(
      pull(pieces, pieces.typed("key", pieces.keyType), "key"),
      "pull",
      pieces,
      pieces.values.first,
      pieces.values.second,
    ),
  leftOut: (pieces) =>
    calledWith(
      pull(
        pieces,
        `${pieces.typed("key", pieces.keyType)} = ${pieces.values.first}`,
        "key",
      ),
      "pull",
      pieces,
      "",
      pieces.values.second,
    ),
  field: (pieces) =>
    calledWith(
      pull(
        pieces,
        pieces.typed("options", `{ key: ${pieces.keyType} }`),
        "options.key",
      ),
      "pull",
      pieces,
      `{ key: ${pieces.values.first} }`,
      `{ key: ${pieces.values.second} }`,
    ),
  passedOn: (pieces) => {
    const key = pieces.typed("key", pieces.keyType);
    const forward = braced(
      `function forward(${pieces.parameters(key)})`,
      `return pull(${pieces.args("key")});`,
    );
    return calledWith(
      `${pull(pieces, key, "key")}\n\n${forward}`,
      "forward",
      pieces,
      pieces.values.first,
      pieces.values.second,
    );
  },
  rest: (pieces) =>
    calledWith(
      pull(pieces, pieces.typed("...keys", `${pieces.keyType}[]`), "keys[0]"),
      "pull",
      pieces,
      pieces.values.first,
      pieces.values.second,
    ),
  restPassedOn: (pieces) => {
    const forward = braced(
      `function forward(${pieces.parameters(pieces.typed("...keys", `[${pieces.keyType}]`))})`,
      `return pull(${pieces.args("...keys")});`,
    );
    return calledWith(
      `${pull(pieces, pieces.typed("key", pieces.keyType), "key")}\n\n${forward}`,
      "forward",
      pieces,
      pieces.values.first,
      pieces.values.second,
    );
  },
  option: (pieces) => {
    const options = pieces.typed(
      "{ ...options }",
      `{ key: ${pieces.keyType} }`,
    );
    return calledWith(
      pull(pieces, options, "options.key"),
      "pull",
      pieces,
      `{ key: ${pieces.values.first} }`,
      `{ key: ${pieces.values.second} }`,
    );
  },
  optionsPassedOn: (pieces) => {
    const type = `{ key: ${pieces.keyType} }`;
    const forward = braced(
      `function forward(${pieces.parameters(pieces.typed("options", type))})`,
      `return pull(${pieces.args("{ ...options }")});`,
    );
    return calledWith(
      `${pull(pieces, pieces.typed("{ key }", type), "key")}\n\n${forward}`,
      "forward",
      pieces,
      `{ key: ${pieces.values.first} }`,
      `{ key: ${pieces.values.second} }`,
    );
  },
  compared: (pieces) => {
    const { parameters, typed, use, values } = pieces;
    const isFirst = braced('if (kind === "x")', use(values.first));
    return calledWith(
      braced(
        `function pull(${parameters(typed("kind", "string"))})`,
        `${isFirst}\n\n${use(values.second)}`,
      ),
      "pull",
      pieces,
      '"x"',
      '"y"',
    );
  },
  loop: (pieces) => ({
    definitions: pull(pieces, pieces.typed("key", pieces.keyType), "key"),
    calls: [
      `[${pieces.values.first}, ${pieces.values.second}].forEach((key) => pull(${pieces.args("key")}))`,
    ],
  }),
  closure: ({ parameters, typed, keyType, use, values, args }) => {
    const puller = braced(
      `const puller = (${typed("key", keyType)}) => (${parameters()}) =>`,
      use("key"),
    );
    return {
      definitions: `${puller};\n\nconst pullFirst = puller(${values.first});\nconst pullSecond = puller(${values.second});`,
      calls: [`pullFirst(${args()})`, `pullSecond(${args()})`],
    };
  },
  constructed: (pieces) => {
    const { isTyped, keyType, values } = pieces;
    const takesKey = isTyped
      ? `constructor(private readonly key: ${keyType}) {}`
      : braced("constructor(key)", "this.key = key;");
    return {
      definitions: classText("Client", [
        takesKey,
        pullMethod(pieces, "this.key"),
      ]),
      calls: methodCalls(
        pieces,
        `new Client(${values.first})`,
        `new Client(${values.second})`,
      ),
    };
  },
  written: (pieces) => {
    const { values } = pieces;
    const client = classText("Client", [
      keyField(pieces, values.never, false),
      pullMethod(pieces, "this.key"),
    ]);
    const made = (name: string, value: string) =>
      `const ${name} = new Client();\n${name}.key = ${value};`;
    return {
      definitions: `${client}\n\n${made("firstClient", values.first)}\n\n${made("secondClient", values.second)}`,
      calls: methodCalls(pieces, "firstClient", "secondClient"),
    };
  },
  subclassField: (pieces) => {
    const { values } = pieces;
    const base = classText("Client", [
      keyField(pieces, values.never, false),
      pullMethod(pieces, "this.key"),
    ]);
    const subclass = (name: string, value: string) =>
      classText(name, [keyField(pieces, value, true)], "Client");
    return {
      definitions: `${base}\n\n${subclass("First", values.first)}\n\n${subclass("Second", values.second)}`,
      calls: methodCalls(pieces, "new First()", "new Second()"),
    };
  },
  subclassMethod: (pieces) => {
    const { values, isTyped, keyType } = pieces;
    const key = (value: string) => braced("key()", `return ${value};`);
    const base = classText("Client", [
      isTyped
        ? `abstract key(): ${keyType};`
        : braced("key()", 'throw new Error("every client has its own");'),
      pullMethod(pieces, "this.key()"),
    ]);
    const subclass = (name: string, value: string) =>
      classText(name, [key(value)], "Client");
    return {
      definitions: `${isTyped ? "abstract " : ""}${base}\n\n${subclass("First", values.first)}\n\n${subclass("Second", values.second)}`,
      calls: methodCalls(pieces, "new First()", "new Second()"),
    };
  },
};

const LIBRARIES: Partial<
  Record<Thing, { readonly from: string; readonly name: string }>
> = {
  table: { from: "pg", name: "Pool" },
  queue: { from: "bullmq", name: "Queue" },
};

function head(thing: Thing, isTyped: boolean): string {
  const library = LIBRARIES[thing];
  const express =
    isTyped && thing === "status" ? "express, { type Response }" : "express";
  const imports = isTyped
    ? [
        `import ${express} from "express";`,
        ...(library === undefined
          ? []
          : [`import { ${library.name} } from "${library.from}";`]),
      ]
    : [
        'const express = require("express");',
        ...(library === undefined
          ? []
          : [`const { ${library.name} } = require("${library.from}");`]),
      ];
  const pool = thing === "table" ? ["const pool = new Pool();"] : [];
  return `${imports.join("\n")}\n\n${["const app = express();", ...pool].join("\n")}`;
}

/** The callers: a statement each for a route, a handler each for a status, and otherwise a function that a handler calls. */
function callersText(
  thing: Thing,
  id: string,
  calls: Helper["calls"],
  isTyped: boolean,
): string {
  if (thing === "route") {
    return calls.map((call) => `${call};`).join("\n");
  }

  const callers = calls.map((call, index) => {
    const name = CALLERS[index] ?? "first";
    const path = callerPath(id, name);
    if (thing === "status") {
      return `app.get("${path}", (_req, res) => {\n  ${call};\n});`;
    }

    const caller = braced(
      `${isTyped ? "export " : ""}function ${name}()`,
      `return ${call};`,
    );
    return `${caller}\n\napp.get("${path}", async (_req, res) => {\n  await ${name}();\n  res.json({});\n});`;
  });
  return callers.join("\n\n");
}

/** The program, or null for one that wouldn't work, such as a loop that sends two responses. */
export function javascriptProgram(
  way: Way,
  thing: Thing,
  isTyped: boolean,
): string | null {
  if (way === "loop" && thing === "status") {
    return null;
  }

  const id = programId(way, thing);
  const { definitions, calls } = WRITERS[way](
    piecesFor(thing, valuesOf(thing, id), isTyped),
  );
  return `${head(thing, isTyped)}\n\n${definitions}\n\n${callersText(thing, id, calls, isTyped)}\n`;
}
