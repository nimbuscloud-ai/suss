/**
 * The ways a program can reach one object through something else. Each
 * form is written once, for an object of any library, and says what goes
 * in the object's place. It gives null where the library or the language
 * has no way to write it.
 */

import { EXPORT_FORMS, lines } from "./language.js";

import type {
  ExportForm,
  ExportForms,
  FunctionText,
  Import,
  Language,
  Parameter,
} from "./language.js";
import type {
  ByHandObject,
  FunctionObject,
  GivenFunction,
  GivenObject,
  MadeObject,
  SecondObject,
  SeedObject,
  Usage,
  Written,
} from "./parts.js";

/** This one is right only when each caller gets back what it passed. */
export const TWO_CALLERS = "a factory with two callers";

export const FORMS = [
  "another name",
  "another file",
  "a re-export",
  "a field of an object",
  "a field of an exported object",
  "a field of a class",
  "a constructor's parameter",
  "an untyped constructor's parameter",
  "a context object it is written onto",
  "destructuring",
  "a parameter of a helper",
  "a parameter taken apart",
  "a parameter in another file",
  "an untyped parameter in another file",
  "the return value of a function",
  "a setter and a getter in another file",
  TWO_CALLERS,
  "a bound method",
  "a destructured method",
  ...EXPORT_FORMS,
] as const;

export type Form = (typeof FORMS)[number];

export interface SourceFile {
  readonly imports: readonly Import[];
  readonly text: string;
}

/** Where every call on an object goes when a helper takes the object. */
export interface Register {
  readonly parameter: Parameter;
  /** What the helper is passed, given the object. */
  readonly argument: (ref: string) => string;
  readonly typeImports: readonly Import[];
  readonly in: "a function" | "another file" | "a class";
}

/** What a form puts in place of an object. */
export interface Placed {
  /** What the program writes to reach the object. */
  readonly ref: string;
  /** What it writes for the use, when that isn't the use on `ref`. */
  readonly use?: string;
  /** The same two for the second object, when the form moves both. */
  readonly second?: Pick<Placed, "ref" | "use">;
  /** Statements the reference needs, in the file that has the object. */
  readonly top?: readonly string[];
  /** Statements it needs at the start of the function the use is in. */
  readonly inside?: readonly string[];
  readonly imports?: readonly Import[];
  readonly files?: Readonly<Record<string, SourceFile>>;
  /** Whether the object's own definition stays where it was. */
  readonly keepsDefinition?: boolean;
  /** The helper, where a function that has a decorator can be wrapped by a second one. */
  readonly decorator?: string;
  readonly register?: Register;
  /** The definition with its export, in place of both. */
  readonly exported?: string;
}

/** How the program can export a function, and under which name. */
export interface Exported {
  readonly as: string;
  readonly forms: ExportForms;
  /** The file somebody looks for, when it can be one that only passes the function on. */
  readonly module?: string;
}

export type DefinedObject = Exclude<SeedObject, GivenObject | ByHandObject>;

export interface Moving {
  readonly language: Language;
  readonly written: Written;
  /** Another definition of the program, by its name in `Parts`. */
  readonly definitionCalled: (name: string) => DefinedObject | undefined;
  /** The second object of the same kind, when the seed has one. */
  readonly second: SecondObject | undefined;
  /** Undefined when nothing outside the program looks for the object. */
  readonly exported: Exported | undefined;
}

type Writer = Pick<Moving, "language" | "written">;

const OTHER = "other";
const HELD = "held";
const CONTEXT = "state";
const STORE = "store";

function functionText(
  name: string,
  func: GivenFunction,
  written: Written,
  inside: readonly string[],
): FunctionText {
  return {
    name,
    parameters: func.parameters,
    body: lines(func.start ?? "", ...inside, func.body(written)),
    ...(func.isAsync === true ? { isAsync: true } : {}),
  };
}

/** A function as an argument of the call that registers it. */
export function inlineOf(
  object: DefinedObject,
  { language, written }: Writer,
  inside: readonly string[] = [],
): string {
  return object.kind === "function" && language.inline !== undefined
    ? language.inline(functionText("", object.func, written, inside))
    : object.name;
}

/** The statement that makes an object under a name. `inside` goes at the start of a function's body. */
export function definitionOf(
  object: DefinedObject,
  { language, written }: Writer,
  name: string,
  inside: readonly string[] = [],
): string {
  if (object.kind === "function") {
    return language.func(functionText(name, object.func, written, inside));
  }

  return object.kind === "custom"
    ? object.text(written, name, inside)
    : language.define(
        name,
        isPromise(object) ? `await ${object.value}` : object.value,
      );
}

function isPromise(object: DefinedObject): boolean {
  return object.kind === "made" && object.isAwaited === true;
}

/** What the rest of the program writes for an object the file defines. */
export function topNameOf(object: DefinedObject, language: Language): string {
  return object.kind === "made" ? language.topName(object.name) : object.name;
}

/** What the program writes for the object before any rewrite. */
export function directRef(object: SeedObject, language: Language): string {
  if (object.kind === "given" || object.kind === "by hand") {
    return object.ref;
  }

  return object.kind === "made" && object.madeIn !== undefined
    ? object.value
    : topNameOf(object, language);
}

/** Whether the calls on it are statements at the top of the file. */
export function hasCallsAtTheTop(object: SeedObject): object is MadeObject {
  return (
    object.kind === "made" &&
    object.usage === undefined &&
    object.madeIn === undefined &&
    object.isPassedOn !== true
  );
}

/** Where a helper is, and how it takes the object. */
interface HelperForm {
  readonly inAnotherFile?: boolean;
  readonly isUntyped?: boolean;
  readonly isTakenApart?: boolean;
}

interface Taken {
  readonly parameter: Parameter;
  readonly argument: (ref: string) => string;
  readonly typeImports: readonly Import[];
}

/** The parameter a helper takes the object in, or null when the form asks for a type and there is none. */
function takenBy(
  { language }: Moving,
  object: DefinedObject | GivenObject,
  form: HelperForm,
): Taken | null {
  const canHaveType =
    language.name === "typescript" || language.name === "python";
  const hasType =
    canHaveType && object.type !== undefined && form.isUntyped !== true;
  if (form.inAnotherFile === true && form.isUntyped !== true && !hasType) {
    return null;
  }

  const untyped =
    language.name === "typescript"
      ? { name: OTHER, type: "any" }
      : { name: OTHER };
  const plain =
    hasType && object.type !== undefined
      ? { name: OTHER, type: object.type }
      : untyped;
  return {
    parameter:
      form.isTakenApart === true ? language.apart.parameter(plain) : plain,
    argument: (ref) =>
      form.isTakenApart === true ? language.apart.argument(OTHER, ref) : ref,
    typeImports: hasType ? (object.typeImports ?? []) : [],
  };
}

/** Whether leaving out a type makes no difference, because there is none to leave out. */
function hasNoTypeToLeaveOut(
  moving: Moving,
  object: DefinedObject | GivenObject,
  form: HelperForm,
): boolean {
  const type = takenBy(moving, object, {})?.parameter.type;
  return form.isUntyped === true && (type === undefined || type === "any");
}

/** The helper itself, beside the object or in a file of its own, and what to call it. */
function placedHelper(
  { language }: Moving,
  form: HelperForm,
  helper: SourceFile & { readonly name: string },
): Pick<Placed, "top" | "imports" | "files"> & { readonly called: string } {
  const { name, imports } = helper;
  if (form.inAnotherFile !== true) {
    return { called: name, top: [helper.text], imports };
  }

  const { text, ref } = language.sharedFunction(name, helper.text);
  return {
    called: ref,
    imports: [{ from: `/${name}`, names: [name] }],
    files: { [name]: { text, imports } },
  };
}

function awaited(usage: Usage, call: string): string {
  return usage.isAwaited === true ? `await ${call}` : call;
}

/** The body of a function that has the use in it. */
function usedOn(usage: Usage, language: Language, ref: string): string {
  return usage.gives === "a value"
    ? language.returned(usage.use(ref))
    : language.statement(usage.use(ref));
}

/** A function that has the use in it, on the object it is passed. */
function useInHelper(
  object: DefinedObject | GivenObject,
  usage: Usage,
  ref: string,
  moving: Moving,
  form: HelperForm,
): Placed | null {
  const { language } = moving;
  const taken = takenBy(moving, object, form);
  if (taken === null) {
    return null;
  }

  const also = usage.alsoGiven ?? [];
  const { called, ...helper } = placedHelper(moving, form, {
    name: "run",
    text: language.func({
      name: "run",
      parameters:
        form.isTakenApart === true
          ? [...also, taken.parameter]
          : [taken.parameter, ...also],
      body: usedOn(usage, language, OTHER),
      ...(usage.isAwaited === true ? { isAsync: true } : {}),
    }),
    imports: [...(usage.imports ?? []), ...taken.typeImports],
  });
  const names = also.map((one) => one.name);
  const given =
    form.isTakenApart === true
      ? [...names, taken.argument(ref)]
      : [taken.argument(ref), ...names];
  return {
    ref,
    use: awaited(usage, `${called}(${given.join(", ")})`),
    ...helper,
  };
}

/** A function that gives back what it is passed, or for a handler, a function that calls it. */
function wrappedInHelper(
  object: DefinedObject,
  moving: Moving,
  form: HelperForm,
): Placed | null {
  const { language } = moving;
  const taken = takenBy(moving, object, form);
  const isFunction = object.kind === "function";
  if (taken === null || (isFunction && object.wrapped === undefined)) {
    return null;
  }

  const { called, ...helper } = placedHelper(moving, form, {
    name: "wrap",
    text: language.func({
      name: "wrap",
      parameters: [taken.parameter],
      body: isFunction ? (object.wrapped ?? "") : language.returned(OTHER),
    }),
    imports: [
      ...(isFunction ? (object.wrappedImports ?? []) : []),
      ...taken.typeImports,
    ],
  });
  return {
    ref: `${called}(${taken.argument(directRef(object, language))})`,
    keepsDefinition: !isInline(object),
    ...(form.isTakenApart === true ? {} : { decorator: called }),
    ...helper,
  };
}

function isInline(object: DefinedObject): boolean {
  return object.kind === "made" && object.madeIn !== undefined;
}

function usageOf(object: DefinedObject): Usage | undefined {
  return object.kind === "made" ? object.usage : undefined;
}

function madeInHelper(
  object: DefinedObject,
  moving: Moving,
  form: HelperForm,
): Placed | null {
  if (hasCallsAtTheTop(object)) {
    const taken = takenBy(moving, object, form);
    return taken === null
      ? null
      : {
          ref: moving.language.topName(object.name),
          keepsDefinition: true,
          register: {
            ...taken,
            in: form.inAnotherFile === true ? "another file" : "a function",
          },
        };
  }

  const usage = usageOf(object);
  if (usage === undefined) {
    return wrappedInHelper(object, moving, form);
  }

  const placed = useInHelper(
    object,
    usage,
    directRef(object, moving.language),
    moving,
    form,
  );
  return placed === null
    ? null
    : { ...placed, keepsDefinition: !isInline(object) };
}

/** The object as a field of a class, which its constructor is passed. */
function madeInConstructor(
  object: DefinedObject,
  moving: Moving,
  form: HelperForm,
): Placed | null {
  const { language } = moving;
  const taken = takenBy(moving, object, form);
  if (taken === null || hasNoTypeToLeaveOut(moving, object, form)) {
    return null;
  }

  if (hasCallsAtTheTop(object)) {
    return {
      ref: language.topName(object.name),
      keepsDefinition: true,
      register: { ...taken, in: "a class" },
    };
  }

  const usage = usageOf(object);
  const direct = directRef(object, language);
  const field = { ...taken.parameter, name: object.name };
  return usage === undefined
    ? {
        ref: `${language.construct("Held", direct)}.run()`,
        keepsDefinition: !isInline(object),
        top: [
          language.holder({
            name: "Held",
            field,
            method: {
              name: "run",
              parameters: [],
              body: language.returned(language.ownField(field.name)),
            },
          }),
        ],
        imports: taken.typeImports,
      }
    : {
        ...useInClass(usage, direct, field, taken, language),
        keepsDefinition: !isInline(object),
      };
}

/** A class with the use in a method, on a field its constructor is passed. */
function useInClass(
  usage: Usage,
  ref: string,
  field: Parameter,
  taken: Taken,
  language: Language,
): Placed {
  const also = usage.alsoGiven ?? [];
  return {
    ref,
    use: awaited(
      usage,
      `${language.construct("Held", ref)}.run(${also.map((one) => one.name).join(", ")})`,
    ),
    top: [
      language.holder({
        name: "Held",
        field,
        method: {
          name: "run",
          parameters: also,
          body: usedOn(usage, language, language.ownField(field.name)),
          ...(usage.isAwaited === true ? { isAsync: true } : {}),
        },
      }),
    ],
    imports: taken.typeImports,
  };
}

function definedInFile(
  object: DefinedObject,
  moving: Moving,
  last: (definition: string) => readonly string[],
): SourceFile {
  const needed = (object.needs ?? []).flatMap(
    (name) => moving.definitionCalled(name) ?? [],
  );
  const { language } = moving;
  return {
    imports: [object, ...needed].flatMap((one) => one.imports),
    text: [
      ...needed.map((one) =>
        definitionOf(one, moving, topNameOf(one, language)),
      ),
      ...last(definitionOf(object, moving, topNameOf(object, language))),
    ].join("\n\n"),
  };
}

function inItsOwnFile(
  object: DefinedObject,
  moving: Moving,
): Readonly<Record<string, SourceFile>> {
  const { language } = moving;
  return {
    [object.name]: definedInFile(object, moving, (definition) => [
      language.exported(topNameOf(object, language), definition),
    ]),
  };
}

/** The use's method in a variable of its own, for a bound or a destructured one. */
function methodTaken(
  usage: Usage,
  ref: string,
  language: Language,
  form: "a bound method" | "a destructured method",
  nameOf: (name: string) => string,
): { readonly statement: string; readonly use: string } | null {
  const { method } = usage;
  if (method === undefined) {
    return null;
  }

  const name = nameOf(method.name);
  if (form === "a destructured method") {
    return method.isFree === true && language.inline !== undefined
      ? { statement: `const { ${name} } = ${ref};`, use: method.use(name) }
      : null;
  }

  if (method.bound === null) {
    return null;
  }

  const bound = method.bound?.(ref) ?? language.bound(ref, method.name);
  return {
    statement: language.define(name, bound),
    use: method.use(language.called(name)),
  };
}

function madeMethod(
  object: DefinedObject,
  { language }: Moving,
  form: "a bound method" | "a destructured method",
): Placed | null {
  const usage = usageOf(object);
  const ref = directRef(object, language);
  const taken =
    usage === undefined
      ? null
      : methodTaken(usage, ref, language, form, language.topName);
  return taken === null
    ? null
    : {
        ref,
        use: taken.use,
        top: [taken.statement],
        keepsDefinition: !isInline(object),
      };
}

/** A method of an object of the program's own, in place of a function or of a value. */
function ownMethod(
  object: MadeObject | FunctionObject,
  { language, written }: Moving,
): Placed {
  const method =
    object.kind === "function"
      ? functionText(object.name, object.func, written, [])
      : {
          name: object.name,
          parameters: [],
          body: language.returned(object.value),
        };
  const held = language.topName(HELD);
  const top = [
    language.classWithMethods("Held", language.method(method)),
    language.define(held, language.construct("Held")),
  ];
  const bound = language.bound(held, object.name);
  if (object.kind === "function") {
    return { ref: bound, top };
  }

  const name = topNameOf(object, language);
  return {
    ref: `${language.called(name)}()`,
    top: [...top, language.define(name, bound)],
  };
}

/** The object in a variable of another file, which the program sets as it starts. */
function keptElsewhere(object: DefinedObject, { language }: Moving): Placed {
  const { text, names, set, get } = language.kept(STORE, object.type);
  return {
    ref: get,
    keepsDefinition: true,
    top: [language.statement(set(topNameOf(object, language)))],
    imports: [{ from: `/${STORE}`, names }],
    files: {
      [STORE]: {
        text,
        imports: language.hasTypedVariables ? (object.typeImports ?? []) : [],
      },
    },
  };
}

/** Both objects through one function, which puts its argument in an object. */
function madeByFactory(object: DefinedObject, moving: Moving): Placed | null {
  const { language, second } = moving;
  const taken = takenBy(moving, object, {});
  if (second === undefined || taken === null) {
    return null;
  }

  const { make, field, imports } = language.objectWith;
  const first = language.topName("first");
  const last = language.topName("last");
  const wrapped = (one: SeedObject) => `wrap(${directRef(one, language)})`;
  return {
    ref: field(first, object.name),
    second: { ref: field(last, object.name) },
    keepsDefinition: !isInline(object),
    top: [
      language.func({
        name: "wrap",
        parameters: [taken.parameter],
        body: language.returned(make(object.name, OTHER)),
      }),
      lines(
        language.define(first, wrapped(object)),
        language.define(last, wrapped(second.object)),
      ),
    ],
    imports: [...imports, ...taken.typeImports],
  };
}

function exportedAs(
  object: DefinedObject,
  { exported, written }: Moving,
  form: ExportForm,
): Placed | null {
  const write = exported?.forms[form];
  return object.kind !== "function" ||
    exported === undefined ||
    write === undefined
    ? null
    : {
        ref: exported.as,
        exported: write(functionText(exported.as, object.func, written, [])),
      };
}

function forExports<Value>(
  value: (form: ExportForm) => Value,
): Record<ExportForm, Value> {
  return Object.fromEntries(
    EXPORT_FORMS.map((form) => [form, value(form)]),
  ) as Record<ExportForm, Value>;
}

type Forms<Kind extends SeedObject> = Record<
  Form,
  (object: Kind, moving: Moving) => Placed | null
>;

/** The forms of an object the program makes itself. */
const MADE_FORMS: Forms<DefinedObject> = {
  "another name": (object, { language }) => {
    const other = language.topName(OTHER);
    return {
      ref: other,
      keepsDefinition: true,
      top: [language.define(other, topNameOf(object, language))],
    };
  },
  "another file": (object, moving) => {
    const name = topNameOf(object, moving.language);
    return {
      ref: name,
      imports: [{ from: `/${object.name}`, names: [name] }],
      files: inItsOwnFile(object, moving),
    };
  },
  "a re-export": (object, moving) => {
    const { language, exported } = moving;
    const name = topNameOf(object, language);
    if (exported?.module !== undefined) {
      const { module, as } = exported;
      return {
        ref: name,
        exported: language.passOn(module, `/${object.name}`, name, as),
        files: inItsOwnFile(object, moving),
      };
    }

    return {
      ref: name,
      imports: [{ from: "/shared", names: [name] }],
      files: {
        ...inItsOwnFile(object, moving),
        shared: {
          imports: [],
          text: language.passOn("shared", `/${object.name}`, name),
        },
      },
    };
  },
  "a field of an object": (object, { language }) => {
    const held = language.topName(HELD);
    const { make, field, imports } = language.objectWith;
    return {
      ref: field(held, object.name),
      keepsDefinition: true,
      top: [
        language.define(held, make(object.name, topNameOf(object, language))),
      ],
      imports,
    };
  },
  "a field of an exported object": (object, moving) => {
    const { language } = moving;
    const held = language.topName(HELD);
    const { make, field, imports } = language.objectWith;
    const file = definedInFile(object, moving, (definition) => [
      definition,
      language.exported(
        held,
        language.define(held, make(object.name, topNameOf(object, language))),
      ),
    ]);
    return {
      ref: field(held, object.name),
      imports: [{ from: `/${HELD}`, names: [held] }],
      files: { [HELD]: { ...file, imports: [...file.imports, ...imports] } },
    };
  },
  "a field of a class": (object, { language }) => {
    if (isPromise(object)) {
      return null;
    }

    const held = language.topName(HELD);
    return {
      ref: `${held}.${object.name}`,
      keepsDefinition: object.kind !== "made",
      top: [
        language.classWithField(
          "Held",
          object.name,
          object.kind === "made" ? object.value : object.name,
        ),
        language.define(held, language.construct("Held")),
      ],
    };
  },
  "a constructor's parameter": (object, moving) =>
    madeInConstructor(object, moving, {}),
  "an untyped constructor's parameter": (object, moving) =>
    madeInConstructor(object, moving, { isUntyped: true }),
  "a context object it is written onto": (object, { language }) => {
    const context = language.topName(CONTEXT);
    const { make, field, imports } = language.context;
    const ref = field(context, object.name);
    return {
      ref,
      keepsDefinition: true,
      top: [
        lines(
          language.define(context, make(object.name, object.type)),
          language.statement(`${ref} = ${topNameOf(object, language)}`),
        ),
      ],
      imports: [...imports, ...(object.typeImports ?? [])],
    };
  },
  destructuring: (object, { language }) => {
    const other = language.topName(OTHER);
    return {
      ref: other,
      keepsDefinition: true,
      top: [
        language.takeApart(object.name, topNameOf(object, language), other),
      ],
    };
  },
  "a parameter of a helper": (object, moving) =>
    madeInHelper(object, moving, {}),
  "a parameter taken apart": (object, moving) =>
    madeInHelper(object, moving, { isTakenApart: true }),
  "a parameter in another file": (object, moving) =>
    madeInHelper(object, moving, { inAnotherFile: true }),
  "an untyped parameter in another file": (object, moving) =>
    madeInHelper(object, moving, { inAnotherFile: true, isUntyped: true }),
  "the return value of a function": (object, moving) => {
    const { language } = moving;
    const name = topNameOf(object, language);
    const make = language.func({
      name: "make",
      parameters: [],
      body: lines(
        definitionOf(object, moving, object.name),
        language.returned(object.name),
      ),
      ...(isPromise(object) ? { isAsync: true } : {}),
    });
    return isInline(object)
      ? { ref: "make()", top: [make] }
      : {
          ref: name,
          top: [
            make,
            language.define(
              name,
              isPromise(object) ? "await make()" : "make()",
            ),
          ],
        };
  },
  "a setter and a getter in another file": keptElsewhere,
  [TWO_CALLERS]: madeByFactory,
  "a bound method": (object, moving) => {
    if (object.kind === "custom") {
      return null;
    }

    if (usageOf(object) !== undefined) {
      return madeMethod(object, moving, "a bound method");
    }

    // The method is one of the object's own, so the call at the top of the file is what changes.
    return hasCallsAtTheTop(object)
      ? { ref: moving.language.topName(object.name), keepsDefinition: true }
      : ownMethod(object, moving);
  },
  "a destructured method": (object, moving) =>
    madeMethod(object, moving, "a destructured method"),
  ...forExports(
    (form) => (object: DefinedObject, moving: Moving) =>
      exportedAs(object, moving, form),
  ),
};

/** `c.req` goes in a field called `req`. */
function fieldFor(object: GivenObject): string {
  return object.name ?? object.ref.split(".").at(-1) ?? object.ref;
}

function givenInHelper(
  object: GivenObject,
  moving: Moving,
  form: HelperForm,
): Placed | null {
  return useInHelper(object, object.usage, object.ref, moving, form);
}

function givenInConstructor(
  object: GivenObject,
  moving: Moving,
  form: HelperForm,
): Placed | null {
  const taken = takenBy(moving, object, form);
  return taken === null || hasNoTypeToLeaveOut(moving, object, form)
    ? null
    : useInClass(
        object.usage,
        object.ref,
        { ...taken.parameter, name: fieldFor(object) },
        taken,
        moving.language,
      );
}

function givenMethod(
  object: GivenObject,
  { language }: Moving,
  form: "a bound method" | "a destructured method",
): Placed | null {
  const taken = methodTaken(
    object.usage,
    object.ref,
    language,
    form,
    (name) => name,
  );
  return taken === null
    ? null
    : { ref: object.ref, use: taken.use, inside: [taken.statement] };
}

/** Two functions that each pass their own object to a third one, which puts it in a class with the use both share. */
function givenToFactory(object: GivenObject, moving: Moving): Placed | null {
  const { language, second } = moving;
  const taken = takenBy(moving, object, {});
  if (second?.shared === undefined || taken === null) {
    return null;
  }

  const { parameter, use, values } = second.shared;
  const field = { ...taken.parameter, name: fieldFor(object) };
  const used: Usage = {
    ...object.usage,
    use: (ref) => use(ref, parameter.name),
  };
  const [first, last] = values;
  const call = (ref: string, value: string) => `makeHeld(${ref}).run(${value})`;
  const secondRef = directRef(second.object, language);
  return {
    ref: object.ref,
    use: call(object.ref, first),
    second: { ref: secondRef, use: call(secondRef, last) },
    top: [
      language.holder({
        name: "Held",
        field,
        method: {
          name: "run",
          parameters: [parameter],
          body: usedOn(used, language, language.ownField(field.name)),
        },
      }),
      language.func({
        name: "makeHeld",
        parameters: [taken.parameter],
        body: language.returned(language.construct("Held", OTHER)),
      }),
    ],
    imports: taken.typeImports,
  };
}

/** The forms of an object the framework passes to a function each time it calls it. */
const GIVEN_FORMS: Forms<GivenObject> = {
  "another name": (object, { language }) => ({
    ref: OTHER,
    inside: [language.define(OTHER, object.ref)],
  }),
  // There is a new one for every call, so no file can export it.
  "another file": () => null,
  "a re-export": () => null,
  "a field of an exported object": () => null,
  "a field of an object": (object, { language }) => {
    const { make, field, imports } = language.objectWith;
    const name = fieldFor(object);
    return {
      ref: field(HELD, name),
      inside: [language.define(HELD, make(name, object.ref))],
      imports,
    };
  },
  // Its class would be made with it, which is the constructor's parameter.
  "a field of a class": () => null,
  "a constructor's parameter": (object, moving) =>
    givenInConstructor(object, moving, {}),
  "an untyped constructor's parameter": (object, moving) =>
    givenInConstructor(object, moving, { isUntyped: true }),
  "a context object it is written onto": (object, { language }) => {
    const { make, field, imports } = language.context;
    const name = fieldFor(object);
    const ref = field(CONTEXT, name);
    return {
      ref,
      inside: [
        language.define(CONTEXT, make(name, object.type)),
        language.statement(`${ref} = ${object.ref}`),
      ],
      imports: [...imports, ...(object.typeImports ?? [])],
    };
  },
  destructuring: (object, { language }) => ({
    ref: OTHER,
    inside: [language.takeApart(fieldFor(object), object.ref, OTHER)],
  }),
  "a parameter of a helper": (object, moving) =>
    givenInHelper(object, moving, {}),
  "a parameter taken apart": (object, moving) =>
    givenInHelper(object, moving, { isTakenApart: true }),
  "a parameter in another file": (object, moving) =>
    givenInHelper(object, moving, { inAnotherFile: true }),
  "an untyped parameter in another file": (object, moving) =>
    givenInHelper(object, moving, { inAnotherFile: true, isUntyped: true }),
  "the return value of a function": (object, moving) => {
    const { language } = moving;
    const taken = takenBy(moving, object, {});
    return taken === null
      ? null
      : {
          ref: OTHER,
          top: [
            language.func({
              name: "same",
              parameters: [{ ...taken.parameter, name: "given" }],
              body: language.returned("given"),
            }),
          ],
          inside: [language.define(OTHER, `same(${object.ref})`)],
          imports: taken.typeImports,
        };
  },
  // Two calls at the same time would share the variable.
  "a setter and a getter in another file": () => null,
  [TWO_CALLERS]: givenToFactory,
  "a bound method": (object, moving) =>
    givenMethod(object, moving, "a bound method"),
  "a destructured method": (object, moving) =>
    givenMethod(object, moving, "a destructured method"),
  ...forExports(() => () => null),
};

/** What `form` puts in place of `object`, or null when it can't be written. */
export function placedBy(
  form: Form,
  object: SeedObject,
  moving: Moving,
): Placed | null {
  if (object.kind === "by hand") {
    return object.forms[form] ?? null;
  }

  return object.kind === "given"
    ? GIVEN_FORMS[form](object, moving)
    : MADE_FORMS[form](object, moving);
}
