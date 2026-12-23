/**
 * How each language writes the pieces a rewrite puts together: a file, an
 * import, a class, a function. A rewrite is written once against these,
 * so the same move is tested in every language that can make it.
 */

import path from "node:path";

/** One import a piece of source needs. A module that starts with a slash is a file of the program. */
export interface Import {
  readonly from: string;
  /** What the module's default export, or the module itself, is called here. */
  readonly whole?: string;
  readonly names?: readonly string[];
  /** Types only, which JavaScript leaves out. */
  readonly typeOnly?: boolean;
}

export interface Parameter {
  readonly name: string;
  readonly type?: string;
}

export interface FunctionText {
  readonly name: string;
  readonly parameters: readonly Parameter[];
  readonly body: string;
  readonly isAsync?: boolean;
}

/** A class that is given one value, and a method that uses it. */
export interface HolderText {
  readonly name: string;
  readonly field: Parameter;
  readonly method: FunctionText;
}

/** The ways to export a function beside the one the direct program uses. */
export const EXPORT_FORMS = [
  "an export by the function's name",
  "a function written in the export",
  "module.exports.x by the function's name",
  "a function written in module.exports.x",
  "a function written in the exported object",
  "a method of the exported object",
] as const;

export type ExportForm = (typeof EXPORT_FORMS)[number];

/** What a file writes to define a function and export it, in each way there is. */
export type ExportForms = Readonly<
  Partial<Record<ExportForm, (text: FunctionText) => string>>
>;

/** A file with a variable that one function sets and another one gives back. */
export interface KeptText {
  readonly text: string;
  /** What another file imports to call the two functions. */
  readonly names: readonly string[];
  readonly set: (value: string) => string;
  readonly get: string;
}

/** An object that starts with a field in it, or that a field is written onto later. */
interface Keeper {
  readonly field: (object: string, name: string) => string;
  readonly imports: readonly Import[];
}

export interface Language {
  readonly name: "typescript" | "commonjs" | "python" | "ruby";
  /** The path of a file, from the module name the other files import. */
  readonly path: (module: string) => string;
  /** Imports as the top of `module` writes them. */
  readonly imports: (module: string, imports: readonly Import[]) => string;
  /** The name of a value at the top of a file. Ruby's methods see only a constant there. */
  readonly topName: (name: string) => string;
  readonly define: (name: string, value: string) => string;
  /** The definition of `name`, so that another file can import it. */
  readonly exported: (name: string, definition: string) => string;
  readonly exportForms: ExportForms;
  /** A file that only passes `name` on, under another name with `as`. */
  readonly passOn: (
    module: string,
    from: string,
    name: string,
    as?: string,
  ) => string;
  /** A helper function in a file of its own, and what another file calls it. */
  readonly sharedFunction: (
    name: string,
    definition: string,
  ) => { readonly text: string; readonly ref: string };
  /** An object written with a value in it. */
  readonly objectWith: Keeper & {
    readonly make: (field: string, value: string) => string;
  };
  /** An object a value is written onto in a statement of its own. */
  readonly context: Keeper & {
    readonly make: (field: string, type: string | undefined) => string;
  };
  /** Whether the types of variables are written. */
  readonly hasTypedVariables: boolean;
  readonly kept: (module: string, type?: string) => KeptText;
  readonly takeApart: (field: string, value: string, name: string) => string;
  /** A parameter that takes the named field out of its argument, and that argument. */
  readonly apart: {
    readonly parameter: (parameter: Parameter) => Parameter;
    readonly argument: (name: string, value: string) => string;
  };
  readonly func: (text: FunctionText) => string;
  /** The function as an argument of a call, where the language has one with statements in it. */
  readonly inline?: (text: FunctionText) => string;
  readonly method: (text: FunctionText) => string;
  /** A class whose field has a value from the start. */
  readonly classWithField: (
    name: string,
    field: string,
    value: string,
  ) => string;
  readonly classWithMethods: (name: string, methods: string) => string;
  readonly holder: (text: HolderText) => string;
  readonly construct: (className: string, argument?: string) => string;
  /** The field as a method of the same object writes it. */
  readonly ownField: (field: string) => string;
  /** A method taken off its object, still tied to it. */
  readonly bound: (object: string, method: string) => string;
  /** What goes in front of the arguments to call a function a variable has. */
  readonly called: (name: string) => string;
  readonly returned: (value: string) => string;
  readonly statement: (call: string) => string;
}

export function indented(text: string, by: string): string {
  return text
    .split("\n")
    .map((line) => (line === "" ? line : `${by}${line}`))
    .join("\n");
}

export function lines(...parts: readonly string[]): string {
  return parts.filter((part) => part !== "").join("\n");
}

const ROOT = "/app";

function relative(module: string, target: string): string {
  if (!target.startsWith("/")) {
    return target;
  }

  const from = path.posix.dirname(path.posix.join(ROOT, module));
  // A folder can have the file's name, as in app/items.ts beside app/items/route.ts.
  const { dir, base } = path.posix.parse(`${ROOT}${target}`);
  const to = path.posix.join(path.posix.relative(from, dir), base);
  return to.startsWith(".") ? to : `./${to}`;
}

/** One entry per module and kind, so two pieces that need `Request` import it once. */
function mergedImports(imports: readonly Import[]): Import[] {
  const byModule = new Map<string, Import>();
  for (const one of imports) {
    const key = `${one.from} ${one.typeOnly === true} ${one.whole ?? ""}`;
    const names = [...(byModule.get(key)?.names ?? []), ...(one.names ?? [])];
    byModule.set(key, {
      ...one,
      ...(names.length === 0 ? {} : { names: [...new Set(names)].sort() }),
    });
  }
  const values = new Set(
    imports
      .filter((one) => one.typeOnly !== true)
      .flatMap((one) => (one.names ?? []).map((name) => `${one.from} ${name}`)),
  );
  return [...byModule.values()].flatMap((one) => {
    if (one.typeOnly !== true) {
      return [one];
    }

    const names = (one.names ?? []).filter(
      (name) => !values.has(`${one.from} ${name}`),
    );
    return names.length === 0 ? [] : [{ ...one, names }];
  });
}

function same(name: string): string {
  return name;
}

function dotted(object: string, field: string): string {
  return `${object}.${field}`;
}

function bracedFunction(
  before: string,
  text: FunctionText,
  parameters: string,
): string {
  return `${text.isAsync === true ? "async " : ""}${before}${text.name}(${parameters}) {\n${indented(text.body, "  ")}\n}`;
}

function typed({ name, type }: Parameter): string {
  return type === undefined ? name : `${name}: ${type}`;
}

function typedList(parameters: readonly Parameter[]): string {
  return parameters.map(typed).join(", ");
}

function untypedList(parameters: readonly Parameter[]): string {
  return parameters.map((one) => one.name).join(", ");
}

/** A function without a name of its own. */
function arrow({ isAsync, body }: FunctionText, parameters: string): string {
  return `${isAsync === true ? "async " : ""}(${parameters}) => {\n${indented(body, "  ")}\n}`;
}

export function typedArrow(text: FunctionText): string {
  return arrow(text, typedList(text.parameters));
}

function typedFunction(text: FunctionText): string {
  return bracedFunction("function ", text, typedList(text.parameters));
}

function untypedFunction(text: FunctionText): string {
  return bracedFunction("function ", text, untypedList(text.parameters));
}

function untypedMethod(text: FunctionText): string {
  return bracedFunction("", text, untypedList(text.parameters));
}

function untypedArrow(text: FunctionText): string {
  return arrow(text, untypedList(text.parameters));
}

function bracedObject(field: string, value: string): string {
  return `{ ${field === value ? field : `${field}: ${value}`} }`;
}

/** A decorated class has its decorators in front of `export`. */
function exportedText(definition: string): string {
  return definition.startsWith("@")
    ? definition.replace(/^class /m, "export class ")
    : `export ${definition}`;
}

/** How a file reaches a variable of another file through the two functions around it. */
const THROUGH_FUNCTIONS = {
  names: ["get", "init"],
  set: (value: string) => `init(${value})`,
  get: "get()",
};

export const typescript: Language = {
  name: "typescript",
  path: (module) => path.posix.join(ROOT, `${module}.ts`),
  imports: (module, imports) =>
    mergedImports(imports)
      .map((one) => {
        const from = one.from.startsWith("/")
          ? `${relative(module, one.from)}.js`
          : one.from;
        const what =
          one.whole ??
          (one.names === undefined ? "" : `{ ${one.names.join(", ")} }`);
        return `import ${one.typeOnly === true ? "type " : ""}${what} from "${from}";`;
      })
      .join("\n"),
  topName: same,
  define: (name, value) => `const ${name} = ${value};`,
  exported: (_name, definition) => exportedText(definition),
  exportForms: {
    "an export by the function's name": (text) =>
      `${typedFunction(text)}\n\nexport { ${text.name} };`,
    "a function written in the export": (text) =>
      `export const ${text.name} = ${typedArrow(text)};`,
  },
  passOn: (module, from, name, as = name) =>
    `export { ${as === name ? name : `${name} as ${as}`} } from "${relative(module, from)}.js";`,
  sharedFunction: (name, definition) => ({
    text: `export ${definition}`,
    ref: name,
  }),
  objectWith: { make: bracedObject, field: dotted, imports: [] },
  context: {
    make: (field, type = "any") => `{} as { ${field}: ${type} }`,
    field: dotted,
    imports: [],
  },
  hasTypedVariables: true,
  kept: (_module, type = "any") => ({
    text: `let kept: ${type};\n\nexport function init(given: ${type}) {\n  kept = given;\n}\n\nexport const get = () => kept;`,
    ...THROUGH_FUNCTIONS,
  }),
  takeApart: (field, value, name) =>
    value.endsWith(`.${field}`)
      ? `const { ${field}: ${name} } = ${value.slice(0, -field.length - 1)};`
      : `const { ${field}: ${name} } = ${bracedObject(field, value)};`,
  apart: {
    parameter: ({ name, type = "any" }) => ({
      name: `{ ${name} }`,
      type: `{ ${name}: ${type} }`,
    }),
    argument: bracedObject,
  },
  func: typedFunction,
  // The library's types say what the parameters are, so nobody writes them.
  inline: untypedArrow,
  method: (text) => bracedFunction("", text, typedList(text.parameters)),
  classWithField: (name, field, value) =>
    `class ${name} {\n  readonly ${field} = ${value};\n}`,
  classWithMethods: (name, methods) =>
    `class ${name} {\n${indented(methods, "  ")}\n}`,
  holder: ({ name, field, method }) =>
    `class ${name} {\n  constructor(private readonly ${typed(field)}) {}\n\n${indented(
      bracedFunction("", method, typedList(method.parameters)),
      "  ",
    )}\n}`,
  construct: (className, argument = "") => `new ${className}(${argument})`,
  ownField: (field) => `this.${field}`,
  bound: (object, method) => `${object}.${method}.bind(${object})`,
  called: same,
  returned: (value) => `return ${value};`,
  statement: (call) => `${call};`,
};

export const commonjs: Language = {
  ...typescript,
  name: "commonjs",
  path: (module) => path.posix.join(ROOT, `${module}.js`),
  imports: (module, imports) =>
    mergedImports(imports)
      .filter((one) => one.typeOnly !== true)
      .map((one) => {
        const what = one.whole ?? `{ ${(one.names ?? []).join(", ")} }`;
        return `const ${what} = require("${relative(module, one.from)}");`;
      })
      .join("\n"),
  exported: (name, definition) =>
    `${definition}\n\nmodule.exports = { ${name} };`,
  exportForms: {
    "an export by the function's name": (text) =>
      `${untypedFunction(text)}\n\nexports.${text.name} = ${text.name};`,
    "a function written in the export": (text) =>
      `exports.${text.name} = ${untypedArrow(text)};`,
    "module.exports.x by the function's name": (text) =>
      `${untypedFunction(text)}\n\nmodule.exports.${text.name} = ${text.name};`,
    "a function written in module.exports.x": (text) =>
      `module.exports.${text.name} = ${untypedArrow(text)};`,
    "a function written in the exported object": (text) =>
      `module.exports = {\n${indented(`${text.name}: ${untypedArrow(text)},`, "  ")}\n};`,
    "a method of the exported object": (text) =>
      `module.exports = {\n${indented(`${untypedMethod(text)},`, "  ")}\n};`,
  },
  passOn: (module, from, name, as = name) =>
    `module.exports = { ${as}: require("${relative(module, from)}").${name} };`,
  sharedFunction: (name, definition) => ({
    text: `${definition}\n\nmodule.exports = { ${name} };`,
    ref: name,
  }),
  context: { ...typescript.context, make: () => "{}" },
  hasTypedVariables: false,
  kept: () => ({
    text: "let kept;\n\nfunction init(given) {\n  kept = given;\n}\n\nconst get = () => kept;\n\nmodule.exports = { get, init };",
    ...THROUGH_FUNCTIONS,
  }),
  apart: {
    ...typescript.apart,
    parameter: ({ name }) => ({ name: `{ ${name} }` }),
  },
  func: untypedFunction,
  method: untypedMethod,
  classWithField: (name, field, value) =>
    `class ${name} {\n  constructor() {\n    this.${field} = ${value};\n  }\n}`,
  holder: ({ name, field, method }) =>
    `class ${name} {\n  constructor(${field.name}) {\n    this.${field.name} = ${field.name};\n  }\n\n${indented(
      bracedFunction("", method, untypedList(method.parameters)),
      "  ",
    )}\n}`,
};

function pythonFunction(
  text: FunctionText,
  parameters: readonly string[],
): string {
  return `${text.isAsync === true ? "async " : ""}def ${text.name}(${parameters.join(", ")}):\n${indented(text.body, "    ")}`;
}

function pythonModule(from: string): string {
  return from.replace(/^\//, "app.").replaceAll("/", ".");
}

function pythonMethod(text: FunctionText): string {
  return pythonFunction(text, ["self", ...text.parameters.map(typed)]);
}

export const python: Language = {
  name: "python",
  path: (module) => `app/${module}.py`,
  imports: (_module, imports) =>
    mergedImports(imports)
      .map((one) =>
        one.names === undefined
          ? `import ${one.from}`
          : `from ${pythonModule(one.from)} import ${one.names.join(", ")}`,
      )
      .join("\n"),
  topName: same,
  define: (name, value) => `${name} = ${value}`,
  exported: (_name, definition) => definition,
  // Anything outside finds a function by its name, however it is written.
  exportForms: {},
  passOn: (_module, from, name, as = name) =>
    `from ${pythonModule(from)} import ${as === name ? name : `${name} as ${as}`}\n\n__all__ = ["${as}"]`,
  sharedFunction: (name, definition) => ({ text: definition, ref: name }),
  objectWith: {
    make: (field, value) => `{"${field}": ${value}}`,
    field: (object, name) => `${object}["${name}"]`,
    imports: [],
  },
  context: {
    make: () => "SimpleNamespace()",
    field: dotted,
    imports: [{ from: "types", names: ["SimpleNamespace"] }],
  },
  hasTypedVariables: false,
  kept: () => ({
    text: "kept = None\n\ndef init(given):\n    global kept\n    kept = given\n\ndef get():\n    return kept",
    ...THROUGH_FUNCTIONS,
  }),
  takeApart: (_field, value, name) => `${name}, _ = ${value}, None`,
  // A parameter after a bare star has to be passed by its name.
  apart: {
    parameter: ({ name, type }) => ({
      name: `*, ${name}`,
      ...(type === undefined ? {} : { type }),
    }),
    argument: (name, value) => `${name}=${value}`,
  },
  func: (text) => pythonFunction(text, text.parameters.map(typed)),
  method: pythonMethod,
  classWithField: (name, field, value) =>
    `class ${name}:\n    def __init__(self):\n        self.${field} = ${value}`,
  classWithMethods: (name, methods) =>
    `class ${name}:\n${indented(methods, "    ")}`,
  holder: ({ name, field, method }) =>
    `class ${name}:\n    def __init__(self, ${typed(field)}):\n        self.${field.name} = ${field.name}\n\n${indented(
      pythonMethod(method),
      "    ",
    )}`,
  construct: (className, argument = "") => `${className}(${argument})`,
  ownField: (field) => `self.${field}`,
  bound: dotted,
  called: same,
  returned: (value) => `return ${value}`,
  statement: same,
};

function rubyFunction({ name, parameters, body }: FunctionText): string {
  const list = untypedList(parameters);
  return `def ${name}${list === "" ? "" : `(${list})`}\n${indented(body, "  ")}\nend`;
}

function capitalized(name: string): string {
  return `${name.slice(0, 1).toUpperCase()}${name.slice(1)}`;
}

function rubyClass(name: string, ...body: readonly string[]): string {
  return `class ${name}\n${indented(body.join("\n\n"), "  ")}\nend`;
}

export const ruby: Language = {
  name: "ruby",
  path: (module) => `app/${module}.rb`,
  imports: (module, imports) =>
    mergedImports(imports)
      .map((one) =>
        one.from.startsWith("/")
          ? `require_relative "${relative(module, one.from).replace(/^\.\//, "")}"`
          : `require "${one.from}"`,
      )
      .join("\n"),
  topName: (name) => name.toUpperCase(),
  define: (name, value) => `${name} = ${value}`,
  exported: (_name, definition) => definition,
  // Anything outside finds a function by its name, however it is written.
  exportForms: {},
  passOn: (module, from) =>
    `require_relative "${relative(module, from).replace(/^\.\//, "")}"`,
  sharedFunction: (name, definition) => ({
    text: `module ${capitalized(name)}\n${indented(definition.replace("def ", "def self."), "  ")}\nend`,
    ref: `${capitalized(name)}.${name}`,
  }),
  objectWith: {
    make: (field, value) => `{ ${field}: ${value} }`,
    field: (object, name) => `${object}[:${name}]`,
    imports: [],
  },
  context: {
    make: () => "{}",
    field: (object, name) => `${object}[:${name}]`,
    imports: [],
  },
  hasTypedVariables: false,
  kept: (module) => {
    const name = capitalized(module);
    return {
      text: `module ${name}\n  def self.init(given)\n    @kept = given\n  end\n\n  def self.get\n    @kept\n  end\nend`,
      names: [name],
      set: (value) => `${name}.init(${value})`,
      get: `${name}.get`,
    };
  },
  takeApart: (_field, value, name) => `${name}, _ = ${value}, nil`,
  apart: {
    parameter: ({ name }) => ({ name: `${name}:` }),
    argument: (name, value) => `${name}: ${value}`,
  },
  func: rubyFunction,
  method: rubyFunction,
  classWithField: (name, field, value) =>
    rubyClass(
      name,
      `attr_reader :${field}`,
      `def initialize\n  @${field} = ${value}\nend`,
    ),
  classWithMethods: (name, methods) => rubyClass(name, methods),
  holder: ({ name, field, method }) =>
    rubyClass(
      name,
      `def initialize(${field.name})\n  @${field.name} = ${field.name}\nend`,
      rubyFunction(method),
    ),
  construct: (className, argument) =>
    argument === undefined
      ? `${className}.new`
      : `${className}.new(${argument})`,
  ownField: (field) => `@${field}`,
  bound: (object, method) => `${object}.method(:${method})`,
  called: (name) => `${name}.call`,
  returned: same,
  statement: same,
};
