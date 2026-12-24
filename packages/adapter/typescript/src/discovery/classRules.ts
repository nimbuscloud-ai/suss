/**
 * Whether the class a parameter's type gives has any rule for a library
 * to check, such as class-validator's `@IsString()` on a field.
 *
 * NestJS's `ValidationPipe` lets a value through when its class has no
 * rules, so `@Body() cat: CreateCat` sends no 400 on that account alone.
 */

import { type ClassDeclaration, Node, SyntaxKind } from "ts-morph";

import { moduleLoadsOf } from "../facts/moduleLoads.js";
import { classNamed, isProjectClass } from "../resolve/exceptionClasses.js";
import { peelSyntax } from "../walk/unwrap.js";

import type { ClassCheck } from "@suss/extractor";
import type {
  Decorator,
  EntityName,
  ParameterDeclaration,
  Project,
} from "ts-morph";
import type { ResolutionStore } from "../facts/store.js";

/** `unsure` for a decorator that may put a rule on a field, for a class suss has no source for, and for one written with `declare`. */
export type HasRules = "some" | "unsure" | "none";

/** The class a parameter's type gives, by what the code calls it. */
export interface TypedClass {
  name: string;
  rules: HasRules;
  /** Set for `CreateCat | null` when no tsconfig says whether `strictNullChecks` is on, because it gives no class then. */
  unlessNullChecks?: true;
}

/** Reads each class once for the parameters of a file. */
export class ClassRules {
  private readonly known = new Map<ClassDeclaration, HasRules>();

  constructor(
    private readonly check: ClassCheck,
    private readonly resolution: ResolutionStore,
  ) {}

  /** The class a value is checked against, or null for a type that isn't a class when the code runs. */
  typedBy(parameter: ParameterDeclaration): TypedClass | null {
    const written = classTypeOf(parameter);
    if (written === null || classNamed(written.type) === null) {
      return null;
    }

    const { type, orNothing } = written;
    const typed = { name: type.getText(), rules: this.behind(type) };
    const nullChecks = orNothing
      ? checksForNull(parameter.getProject())
      : false;
    if (nullChecks === true) {
      return null;
    }
    return nullChecks === undefined
      ? { ...typed, unlessNullChecks: true }
      : typed;
  }

  /** The rules of a class the code refers to, or of one a function copies from other classes. */
  private behind(written: Node): HasRules {
    if (Node.isCallExpression(written)) {
      const { modules, names } = this.check.copyRules;
      const copies = this.resolution
        .importedAsOf(written.getExpression(), modules)
        .some((name) => names.includes(name));
      return copies
        ? mostOf(
            written
              .getArguments()
              .filter((one) => !isListOrOptions(one))
              .map((one) => this.behind(one)),
          )
        : "unsure";
    }

    const named = classNamed(written);
    return named === null ||
      !isProjectClass(named) ||
      named.declaration === null
      ? "unsure"
      : this.on(named.declaration);
  }

  /** The rules on a class's own fields and on the ones it inherits. */
  private on(cls: ClassDeclaration): HasRules {
    const known = this.known.get(cls);
    if (known !== undefined) {
      return known;
    }
    // A class that extends itself adds nothing the second time.
    this.known.set(cls, "none");
    const base = cls.getExtends()?.getExpression();
    const found = mostOf([
      ...cls
        .getMembers()
        .flatMap((member) =>
          Node.isDecoratable(member) ? member.getDecorators() : [],
        )
        .map((decorator) => this.putBy(decorator)),
      ...(base === undefined ? [] : [this.behind(base)]),
      // TypeScript leaves decorators out of what it declares.
      ...(cls.isAmbient() ? (["unsure"] as const) : []),
    ]);
    this.known.set(cls, found);
    return found;
  }

  private putBy(decorator: Decorator): HasRules {
    const applied =
      decorator.getCallExpression()?.getExpression() ??
      decorator.getExpression();
    const importedFrom = (module: string): string[] =>
      this.resolution.importedAsOf(applied, [module]);
    const { rulesFrom, noRulesFrom } = this.check;
    const putsNone = noRulesFrom.some(({ module, names }) =>
      importedFrom(module).some((name) => names?.includes(name) ?? true),
    );
    if (putsNone) {
      return "none";
    }
    return rulesFrom.some((module) => importedFrom(module).length > 0)
      ? "some"
      : "unsure";
  }
}

function mostOf(found: readonly HasRules[]): HasRules {
  if (found.includes("some")) {
    return "some";
  }
  return found.includes("unsure") ? "unsure" : "none";
}

/** The fields or the options such a function takes beside its classes, `["name"] as const`. */
function isListOrOptions(argument: Node): boolean {
  const value = peelSyntax(argument);
  return (
    Node.isArrayLiteralExpression(value) ||
    Node.isObjectLiteralExpression(value)
  );
}

/**
 * The class name TypeScript writes into the parameter's metadata, which
 * is where the framework reads it. `CreateCat | null` gives `CreateCat`
 * without `strictNullChecks` and `Object` with it, and a name from
 * `import type` gives nothing.
 */
function classTypeOf(
  parameter: ParameterDeclaration,
): { type: EntityName; orNothing: boolean } | null {
  const written = parameter.getTypeNode();
  const all = Node.isUnionTypeNode(written)
    ? written.getTypeNodes()
    : [written];
  const types = all.filter((one) => !isNothing(one));
  const [type] = types;
  return types.length === 1 &&
    Node.isTypeReference(type) &&
    !isTypeOnly(type.getTypeName())
    ? { type: type.getTypeName(), orNothing: all.length > 1 }
    : null;
}

/** Whether `strictNullChecks` is on, or undefined when no tsconfig says. Its default depends on the TypeScript version. */
function checksForNull(project: Project): boolean | undefined {
  const { configFilePath, strict, strictNullChecks } =
    project.getCompilerOptions();
  return configFilePath === undefined
    ? undefined
    : (strictNullChecks ?? strict);
}

function isNothing(type: Node | undefined): boolean {
  return (
    type?.getKind() === SyntaxKind.UndefinedKeyword ||
    (Node.isLiteralTypeNode(type) &&
      type.getLiteral().getKind() === SyntaxKind.NullKeyword)
  );
}

/** Whether `CreateCat`, or `dtos` in `dtos.CreateCat`, is imported with `type`. */
function isTypeOnly(written: EntityName): boolean {
  const [root] = written.getText().split(".");
  return moduleLoadsOf(written.getSourceFile()).some(({ names }) =>
    names.some(({ local, typeOnly }) => typeOnly === true && local === root),
  );
}
