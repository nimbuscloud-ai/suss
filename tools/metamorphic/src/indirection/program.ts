/**
 * Writes the files of one program from its parts: the direct one, or the
 * same program with one object reached another way.
 */

import {
  definitionOf,
  directRef,
  hasCallsAtTheTop,
  inlineOf,
  placedBy,
  TWO_CALLERS,
} from "./forms.js";
import { lines } from "./language.js";

import type {
  DefinedObject,
  Exported,
  Form,
  Placed,
  Register,
} from "./forms.js";
import type { Import, Language } from "./language.js";
import type {
  CallUse,
  ExportUse,
  Parts,
  SecondObject,
  SeedObject,
  Usage,
  Use,
  Written,
} from "./parts.js";

export interface Change {
  /** The object, by its name in `Parts.objects`. */
  readonly object: string;
  readonly form: Form;
}

/** The files of one program, by path. */
export type Program = Readonly<Record<string, string>>;

/** What the parts call the second object, once a program has it. */
export const SECOND = "second";

const REGISTER = "register";
const ROUTES = "Routes";

/** Collects the imports and the text of every file. */
class Sheets {
  private readonly byModule = new Map<
    string,
    { imports: Import[]; text: string[] }
  >();

  add(module: string, text: string, imports: readonly Import[] = []): void {
    const sheet = this.byModule.get(module) ?? { imports: [], text: [] };
    sheet.imports.push(...imports);
    if (text !== "") {
      sheet.text.push(text);
    }

    this.byModule.set(module, sheet);
  }

  written(language: Language): Program {
    return Object.fromEntries(
      [...this.byModule].map(([module, { imports, text }]) => [
        language.path(module),
        `${[language.imports(module, imports), ...text].filter((part) => part !== "").join("\n\n")}\n`,
      ]),
    );
  }
}

/** The change, with what its form puts in place of the object. */
interface Applied extends Change {
  readonly seedObject: SeedObject;
  readonly placed: Placed;
  readonly second: SecondObject | undefined;
}

interface Writing {
  readonly parts: Parts;
  readonly uses: readonly Use[];
  readonly written: Written;
  readonly applied: Applied | null;
  readonly sheets: Sheets;
}

function usageOf(object: SeedObject): Usage | undefined {
  return object.kind === "made" || object.kind === "given"
    ? object.usage
    : undefined;
}

function writtenDirectly({ objects, fixed, language }: Parts): Written {
  const ref: Record<string, string> = {};
  const use: Record<string, string> = {};
  for (const [name, object] of Object.entries({ ...fixed, ...objects })) {
    const direct = directRef(object, language);
    ref[name] = direct;
    use[name] = usageOf(object)?.use(direct) ?? direct;
  }
  return { ref, use };
}

function writtenAfter(direct: Written, applied: Applied | null): Written {
  if (applied === null) {
    return direct;
  }

  const { object, seedObject, placed, second } = applied;
  const first = writtenWith(direct, object, seedObject, placed);
  return second === undefined || placed.second === undefined
    ? first
    : writtenWith(first, SECOND, second.object, placed.second);
}

/** What the program writes, with one of the objects reached as a form says. */
function writtenWith(
  { ref, use }: Written,
  name: string,
  object: SeedObject,
  placed: Pick<Placed, "ref" | "use">,
): Written {
  const onRef = usageOf(object)?.use(placed.ref) ?? placed.ref;
  return {
    ref: { ...ref, [name]: placed.ref },
    use: { ...use, [name]: placed.use ?? onRef },
  };
}

function definedObject(parts: Parts, name: string): DefinedObject | undefined {
  const object = parts.fixed?.[name] ?? parts.objects[name];
  return object === undefined ||
    object.kind === "given" ||
    object.kind === "by hand"
    ? undefined
    : object;
}

/** The function whose body has the changed object written in it, when that isn't at the top of a file. */
function functionChanged(applied: Applied | null): string | undefined {
  const object = applied?.seedObject;
  if (object?.kind === "given") {
    return object.usage.inside;
  }

  return object?.kind === "made" ? object.madeIn : undefined;
}

function exportOf({ uses }: Writing, name: string): ExportUse | undefined {
  return uses.find(
    (use): use is ExportUse => use.kind === "export" && use.object === name,
  );
}

function callTaking({ uses }: Writing, name: string): CallUse | undefined {
  return uses.find(
    (use): use is CallUse => use.kind === "call" && use.takes === name,
  );
}

function homeOf(writing: Writing, name: string): string {
  return exportOf(writing, name)?.module ?? writing.parts.main;
}

/** Whether a helper that wraps the function is written as a second decorator on it. */
function hasWrapDecorator(writing: Writing, name: string): boolean {
  const { applied } = writing;
  return (
    callTaking(writing, name)?.isDecorator === true &&
    applied?.object === name &&
    applied.placed.decorator !== undefined
  );
}

/** Whether a function is an argument of the call that registers it. */
function isArgument(writing: Writing, name: string): boolean {
  const call = callTaking(writing, name);
  return (
    call !== undefined &&
    call.isDecorator !== true &&
    definedObject(writing.parts, name)?.kind === "function" &&
    writing.parts.language.inline !== undefined
  );
}

/** Whether a function is written in the call that registers it, under a decorator, or as an export. */
function isWrittenWithItsUse(writing: Writing, name: string): boolean {
  const isPlacedByItsUse =
    isArgument(writing, name) ||
    callTaking(writing, name)?.isDecorator === true ||
    exportOf(writing, name) !== undefined;
  return (
    isPlacedByItsUse &&
    (writing.applied?.object !== name || hasWrapDecorator(writing, name))
  );
}

function insideOf(
  { applied }: Writing,
  name: string,
): readonly string[] | undefined {
  return functionChanged(applied) === name ? applied?.placed.inside : undefined;
}

function definitionText(writing: Writing, name: string, as?: string): string {
  const { parts, written } = writing;
  const object = definedObject(parts, name);
  return object === undefined
    ? ""
    : definitionOf(
        object,
        { language: parts.language, written },
        as ?? directRef(object, parts.language),
        insideOf(writing, name),
      );
}

/** What the uses in a function import, except for a use that a rewrite put in another file. */
function usageImports({ parts, applied }: Writing, name: string): Import[] {
  return Object.entries(parts.objects).flatMap(([object, seedObject]) => {
    const usage = usageOf(seedObject);
    const isElsewhere =
      applied?.object === object &&
      applied.placed.use !== undefined &&
      applied.placed.files !== undefined;
    return usage?.inside === name && !isElsewhere
      ? [...(usage.imports ?? [])]
      : [];
  });
}

/** Whether the object is written out inside a function, so the file has no definition of it. */
function isWrittenInline(object: DefinedObject): boolean {
  return object.kind === "made" && object.madeIn !== undefined;
}

function writeDefinition(writing: Writing, name: string, module: string): void {
  const imports = [
    ...(definedObject(writing.parts, name)?.imports ?? []),
    ...usageImports(writing, name),
  ];
  if (!isWrittenWithItsUse(writing, name)) {
    writing.sheets.add(module, definitionText(writing, name), imports);
    return;
  }

  // An argument's parameters get their types from the library, so nothing is imported for them.
  writing.sheets.add(
    module,
    "",
    isArgument(writing, name)
      ? imports.filter((one) => one.typeOnly !== true)
      : imports,
  );
}

/** What the changed object's form puts in the file that has the object. */
function writePlaced(writing: Writing, module: string): void {
  const { applied, sheets, parts } = writing;
  if (applied === null) {
    return;
  }

  const { seedObject, placed } = applied;
  const { language } = parts;
  sheets.add(module, "", placed.imports);
  if ("imports" in seedObject && placed.files === undefined) {
    sheets.add(module, "", seedObject.imports);
  }

  if (
    seedObject.kind === "made" &&
    isWrittenInline(seedObject) &&
    placed.keepsDefinition === true
  ) {
    const name = language.topName(seedObject.name);
    sheets.add(module, language.define(name, seedObject.value));
  }

  for (const text of placed.top ?? []) {
    sheets.add(module, text);
  }

  writePlacedFiles(sheets, placed);
}

function writePlacedFiles(sheets: Sheets, { files }: Placed): void {
  for (const [file, { imports, text }] of Object.entries(files ?? {})) {
    sheets.add(file, text, imports);
  }
}

function writeDefinitions(writing: Writing, names: readonly string[]): void {
  const { applied } = writing;
  for (const name of names) {
    const home = homeOf(writing, name);
    if (functionChanged(applied) === name) {
      writePlaced(writing, home);
    }

    if (applied?.object !== name) {
      writeDefinition(writing, name, home);
      continue;
    }

    if (applied.placed.keepsDefinition === true) {
      writeDefinition(writing, name, home);
    }

    writePlaced(writing, home);
  }
}

interface WrittenCall {
  readonly text: string;
  readonly imports?: readonly Import[];
}

/** Whether this is the call a method taken off its object is tried on. */
function isBound({ applied }: Writing, use: CallUse): boolean {
  return (
    use.isBoundable === true &&
    applied?.form === "a bound method" &&
    applied.object === use.on
  );
}

function callText(writing: Writing, use: CallUse, on: string): WrittenCall {
  const { parts, written } = writing;
  const { language } = parts;
  const taken = language.topName(use.method);
  const before = isBound(writing, use)
    ? language.define(taken, language.bound(on, use.method))
    : "";
  const method = before === "" ? `${on}.${use.method}` : language.called(taken);
  const { takes } = use;
  const object = takes === undefined ? undefined : definedObject(parts, takes);
  if (takes === undefined || object === undefined) {
    const args = use.args("") ?? "";
    return { text: lines(before, language.statement(`${method}(${args})`)) };
  }

  if (!isWrittenWithItsUse(writing, takes)) {
    const ref = written.ref[takes] ?? "";
    const call =
      use.asCall === undefined
        ? `${method}(${use.args(ref) ?? ""})`
        : `${on}.${use.asCall.method}(${use.asCall.args(ref) ?? ""})`;
    return {
      text: lines(before, language.statement(call)),
      imports: use.asCall?.imports ?? [],
    };
  }

  if (use.isDecorator === true) {
    const args = use.args(object.name);
    return {
      text: lines(
        before,
        `@${method}${args === null ? "" : `(${args})`}`,
        hasWrapDecorator(writing, takes)
          ? `@${writing.applied?.placed.decorator}`
          : "",
        definitionText(writing, takes),
      ),
    };
  }

  const inline = inlineOf(
    object,
    { language, written },
    insideOf(writing, takes),
  );
  return {
    text: lines(
      before,
      language.statement(`${method}(${use.args(inline) ?? ""})`),
    ),
  };
}

function writeExport(writing: Writing, use: ExportUse): void {
  const { parts, sheets, applied } = writing;
  const { language } = parts;
  const home = homeOf(writing, use.object);
  const object = definedObject(parts, use.object);
  if (applied?.object !== use.object || object === undefined) {
    sheets.add(
      home,
      language.exported(use.as, definitionText(writing, use.object, use.as)),
    );
    return;
  }

  const { exported } = applied.placed;
  if (exported !== undefined) {
    sheets.add(home, exported);
    return;
  }

  sheets.add(
    home,
    language.exported(use.as, language.define(use.as, applied.placed.ref)),
  );
}

/** What the main file imports for an object that moved to another file along with the one the rewrite moved. */
function movedWith({ parts, applied }: Writing, name: string): Import[] {
  const object = definedObject(parts, name);
  const [file] = Object.keys(applied?.placed.files ?? {});
  return object === undefined ||
    file === undefined ||
    !definedElsewhere(applied, []).has(name)
    ? []
    : [{ from: `/${file}`, names: [directRef(object, parts.language)] }];
}

function writeUse(writing: Writing, use: Use): void {
  const { parts, sheets, written, applied } = writing;
  if (use.kind === "export") {
    writeExport(writing, use);
    return;
  }

  if (use.kind === "statement") {
    const exported = applied?.placed.exported;
    sheets.add(
      use.module ?? parts.main,
      use.exports === undefined || exported === undefined
        ? use.text(written)
        : exported,
      use.imports,
    );
    return;
  }

  const { text, imports } = callText(writing, use, written.ref[use.on] ?? "");
  sheets.add(parts.main, text, [
    ...(imports ?? []),
    ...movedWith(writing, use.on),
  ]);
}

function callsOn(uses: readonly Use[], on: string): CallUse[] {
  return uses.filter(
    (use): use is CallUse => use.kind === "call" && use.on === on,
  );
}

/** The helper that has every call on an object it takes, and how the main file calls it. */
function registerText(
  { language }: Parts,
  register: Register,
  ref: string,
  calls: (on: string) => string,
): { readonly text: string; readonly call: string } {
  const { parameter, argument } = register;
  if (register.in === "a class") {
    return {
      text: language.holder({
        name: ROUTES,
        field: parameter,
        method: {
          name: REGISTER,
          parameters: [],
          body: calls(language.ownField(parameter.name)),
        },
      }),
      call: `${language.construct(ROUTES, ref)}.${REGISTER}()`,
    };
  }

  const definition = language.func({
    name: REGISTER,
    parameters: [parameter],
    // The parameter's own name, when it takes a field out of its argument.
    body: calls(parameter.name.replace(/[^\w]/g, "")),
  });
  const shared = language.sharedFunction(REGISTER, definition);
  return register.in === "another file"
    ? { text: shared.text, call: `${shared.ref}(${argument(ref)})` }
    : { text: definition, call: `${REGISTER}(${argument(ref)})` };
}

/** Puts every call on the object into a helper that takes it, and calls the helper. */
function writeRegister(writing: Writing, moved: readonly CallUse[]): void {
  const { parts, sheets, applied, written } = writing;
  const register = applied?.placed.register;
  if (applied === null || register === undefined) {
    return;
  }

  const isElsewhere = register.in === "another file";
  const module = isElsewhere ? REGISTER : parts.main;
  if (isElsewhere) {
    for (const { takes } of moved) {
      if (takes !== undefined) {
        writeDefinition(writing, takes, module);
      }
    }
  }

  const { text, call } = registerText(
    parts,
    register,
    written.ref[applied.object] ?? "",
    (on) => lines(...moved.map((use) => callText(writing, use, on).text)),
  );
  sheets.add(module, text, register.typeImports);
  sheets.add(
    parts.main,
    parts.language.statement(call),
    isElsewhere ? [{ from: `/${REGISTER}`, names: [REGISTER] }] : [],
  );
}

/** The definitions that go to another file with the object, so the main one leaves them out. */
function definedElsewhere(
  applied: Applied | null,
  moved: readonly CallUse[],
): ReadonlySet<string | undefined> {
  if (applied === null) {
    return new Set();
  }

  const { placed, seedObject } = applied;
  if (placed.register?.in === "another file") {
    return new Set(moved.map((use) => use.takes));
  }

  const isInItsOwnFile =
    placed.files !== undefined && placed.keepsDefinition !== true;
  return new Set(
    isInItsOwnFile && "needs" in seedObject ? seedObject.needs : [],
  );
}

/** How the program exports the object, when one of its uses does. */
function exportedFrom(
  { uses, language, main }: Parts,
  name: string,
  { ref }: Written,
): Exported | undefined {
  for (const use of uses) {
    if (use.kind === "export" && use.object === name) {
      const { as, module = main } = use;
      return { as, forms: language.exportForms, module };
    }

    if (use.kind === "statement" && use.exports?.object === name) {
      return { as: ref[name] ?? "", forms: use.exports.forms };
    }
  }
  return undefined;
}

function applyChange(
  parts: Parts,
  change: Change | null,
  direct: Written,
): Applied | null {
  const seedObject = change === null ? undefined : parts.objects[change.object];
  if (change === null || seedObject === undefined) {
    return null;
  }

  const second = parts.second?.of === change.object ? parts.second : undefined;
  const placed = placedBy(change.form, seedObject, {
    language: parts.language,
    written: direct,
    definitionCalled: (name) => definedObject(parts, name),
    second,
    exported: exportedFrom(parts, change.object, direct),
  });
  return placed === null || !canBind(parts, change, seedObject)
    ? null
    : { ...change, seedObject, placed, second };
}

/** A bound method of an object with calls at the top of the file needs a call to try it on. */
function canBind(
  parts: Parts,
  { form, object }: Change,
  seedObject: SeedObject,
): boolean {
  return (
    form !== "a bound method" ||
    !hasCallsAtTheTop(seedObject) ||
    callsOn(usesWith(parts, object), object).some((use) => use.isBoundable)
  );
}

function usesWith(parts: Parts, object: string | undefined): readonly Use[] {
  return parts.usesWith?.[object ?? ""] ?? parts.uses;
}

/** The parts with the second object among the others. */
function withSecond(parts: Parts, second: SecondObject): Parts {
  const { object, fixed = {}, uses = parts.uses } = second;
  const isDefined = object.kind === "made" && !isWrittenInline(object);
  return {
    ...parts,
    objects: { ...parts.objects, [SECOND]: object },
    fixed: { ...parts.fixed, ...fixed },
    order: [
      ...(isDefined ? [SECOND] : []),
      ...parts.order,
      ...Object.keys(fixed),
    ],
    uses,
  };
}

/**
 * The object the program usually leaves out and has to have for this
 * change, such as a router. The direct program has to have it as well for
 * the two to be compared. Undefined when nothing is left out.
 */
export function neededFor(parts: Parts, change: Change): string | undefined {
  if (change.form === TWO_CALLERS) {
    return SECOND;
  }

  return parts.usesWith?.[change.object] === undefined
    ? undefined
    : change.object;
}

/**
 * The program with one object reached another way, or the direct program
 * when `change` is null. `having` is an object from `neededFor`, for the
 * direct program to compare a change with. Null when this library has no
 * way to write the change.
 */
export function programFor(
  seedParts: Parts,
  change: Change | null,
  having = change === null ? undefined : neededFor(seedParts, change),
): Program | null {
  const parts =
    having === SECOND && seedParts.second !== undefined
      ? withSecond(seedParts, seedParts.second)
      : seedParts;
  const uses = usesWith(parts, having);
  const direct = writtenDirectly(parts);
  const applied = applyChange(parts, change, direct);
  if (change !== null && applied === null) {
    return null;
  }

  const moved =
    applied?.placed.register === undefined ? [] : callsOn(uses, applied.object);
  const elsewhere = definedElsewhere(applied, moved);
  const writing: Writing = {
    parts,
    uses,
    applied,
    written: writtenAfter(direct, applied),
    sheets: new Sheets(),
  };

  writeDefinitions(
    writing,
    parts.order.filter(
      (name) =>
        !elsewhere.has(name) &&
        (parts.usesWith?.[name] === undefined || name === having),
    ),
  );
  // It has no definition in `order` for the files to be written beside.
  if (applied?.seedObject.kind === "by hand") {
    writePlacedFiles(writing.sheets, applied.placed);
  }

  const [firstMoved] = moved;
  for (const use of uses) {
    if (use === firstMoved) {
      writeRegister(writing, moved);
    }

    if (!moved.includes(use as CallUse)) {
      writeUse(writing, use);
    }
  }

  return { ...parts.library, ...writing.sheets.written(parts.language) };
}
