/** An environment variable read in each language. */

import nodeRuntimePack from "@suss/packs/node";

import { commonjs, python, ruby, typescript } from "../language.js";
import { CALL_READERS } from "../readers.js";
import { callSeed, PYTHON_PACKAGE } from "./call.js";

import type { Language } from "../language.js";

const nodeSeed = (language: Language) =>
  callSeed({
    pack: "node",
    language,
    read: CALL_READERS.typescript(nodeRuntimePack),
    object: {
      name: "env",
      value: "process.env",
      imports: [],
      type: "NodeJS.ProcessEnv",
      isWrittenInTheCall: true,
    },
    call: (env) => `${env}.ORDERS_TABLE`,
    method: {
      name: "ORDERS_TABLE",
      use: (table) => table,
      bound: null,
      isFree: true,
    },
  });

const pythonSeed = callSeed({
  pack: "environment (Python)",
  language: python,
  read: CALL_READERS.python(),
  library: PYTHON_PACKAGE,
  object: {
    name: "env",
    value: "os.environ",
    imports: [{ from: "os" }],
    type: "Mapping[str, str]",
    typeImports: [{ from: "collections.abc", names: ["Mapping"] }],
    isWrittenInTheCall: true,
  },
  call: (env) => `${env}.get("ORDERS_TABLE")`,
  method: { name: "get", use: (get) => `${get}("ORDERS_TABLE")` },
});

const rubySeed = callSeed({
  pack: "environment (Ruby)",
  language: ruby,
  read: CALL_READERS.ruby(),
  object: {
    name: "variables",
    value: "ENV",
    imports: [],
    isWrittenInTheCall: true,
  },
  call: (env) => `${env}.fetch("ORDERS_TABLE")`,
  method: { name: "fetch", use: (fetch) => `${fetch}("ORDERS_TABLE")` },
});

export const ENVIRONMENT_SEEDS = [
  nodeSeed(typescript),
  nodeSeed(commonjs),
  pythonSeed,
  rubySeed,
];
