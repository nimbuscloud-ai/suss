import { COMPARED_AS_CALL, HANDLER } from "../calls.js";
import { SECOND } from "../program.js";

import type { Import, Language, Parameter } from "../language.js";
import type { Parts, SeedObject, Usage, UsedMethod } from "../parts.js";
import type { ProgramSeed } from "../seed.js";

/** What a program with one call out of itself needs, beside the function every one of them has. */
export interface CallSeed {
  readonly pack: string;
  readonly language: Language;
  readonly read: ProgramSeed["read"];
  /** The library's type declarations, and any file of the program the rewrites leave alone. */
  readonly library?: Readonly<Record<string, string>>;
  readonly object: {
    readonly name: string;
    readonly value: string;
    readonly imports: readonly Import[];
    readonly type?: string;
    readonly typeImports?: readonly Import[];
    /** Whether the call has `value` written out in it, as a call on an imported module does. */
    readonly isWrittenInTheCall?: boolean;
    /** Whether the handler makes one in every call, because the file can't. */
    readonly isMadeInTheHandler?: boolean;
  };
  /** The call, given an expression for the object. The handler's one parameter is `id`. */
  readonly call: (object: string) => string;
  /** What the call imports beside the object, such as the command it sends. */
  readonly callImports?: readonly Import[];
  readonly method?: UsedMethod;
  /** An object of the same kind with another address, and a call on it, for the rewrite with two callers. */
  readonly second?: {
    readonly name: string;
    readonly value: string;
    /** What it imports, when that isn't what the first one does. */
    readonly imports?: readonly Import[];
    readonly call: (object: string) => string;
  };
}

/** The type a handler's `id` has, where the language writes one. */
const ID_TYPES: Record<Language["name"], string | undefined> = {
  typescript: "string",
  commonjs: undefined,
  python: "str",
  ruby: undefined,
};

function idParameter(language: Language): Parameter {
  const type = ID_TYPES[language.name];
  return type === undefined ? { name: "id" } : { name: "id", type };
}

function seedObject({ object }: CallSeed, usage: Usage): SeedObject {
  const { isWrittenInTheCall, isMadeInTheHandler, ...made } = object;
  if (isMadeInTheHandler === true) {
    const { name, type, typeImports } = made;
    return {
      kind: "given",
      ref: name,
      usage,
      ...(type === undefined ? {} : { type }),
      ...(typeImports === undefined ? {} : { typeImports }),
    };
  }

  return {
    kind: "made",
    ...made,
    ...(isWrittenInTheCall === true ? { madeIn: "handler" } : {}),
    usage,
  };
}

function secondObject({ object, second }: CallSeed): Pick<Parts, "second"> {
  if (second === undefined) {
    return {};
  }

  const { name, value, imports = object.imports, call } = second;
  const isInline = object.isWrittenInTheCall === true;
  return {
    second: {
      of: "object",
      object: {
        kind: "made",
        name,
        value,
        imports,
        ...(isInline ? { madeIn: "handler" } : {}),
        usage: {
          inside: "handler",
          use: call,
          imports: isInline ? imports : [],
          gives: "a value",
        },
      },
    },
  };
}

/** The smallest program with one call out of itself: an object, and a handler with the call on it. */
export function callSeed(seed: CallSeed): ProgramSeed {
  const { pack, language, read, library, object, call } = seed;
  const { isWrittenInTheCall, isMadeInTheHandler } = object;
  const id = idParameter(language);
  // JavaScript's calls give a promise, and a handler that returns one is async.
  const isAsync =
    language.name === "typescript" ||
    language.name === "commonjs" ||
    isMadeInTheHandler === true;
  const isDefinedInTheFile =
    isWrittenInTheCall !== true && isMadeInTheHandler !== true;
  const usage: Usage = {
    inside: "handler",
    use: call,
    imports: seed.callImports ?? [],
    gives: "a value",
    alsoGiven: /\bid\b/.test(call(object.name)) ? [id] : [],
    ...(seed.method === undefined ? {} : { method: seed.method }),
  };
  return {
    pack,
    read,
    ...COMPARED_AS_CALL,
    parts: {
      language,
      library: library ?? {},
      main: "main",
      order: isDefinedInTheFile ? ["object", "handler"] : ["handler"],
      objects: { object: seedObject(seed, usage) },
      ...secondObject(seed),
      fixed: {
        handler: {
          kind: "function",
          name: HANDLER,
          imports: isDefinedInTheFile ? [] : object.imports,
          func: {
            parameters: [id],
            isAsync,
            ...(isMadeInTheHandler === true
              ? { start: language.define(object.name, object.value) }
              : {}),
            // The two calls of a program with a second object are in one array.
            body: ({ use }) =>
              language.returned(
                use[SECOND] === undefined
                  ? (use.object ?? "")
                  : `[${use.object}, ${use[SECOND]}]`,
              ),
          },
        },
      },
      uses: [{ kind: "export", object: "handler", as: HANDLER }],
    },
  };
}

/** The empty file that makes a folder of Python files a package. */
export const PYTHON_PACKAGE = { "app/__init__.py": "" };
