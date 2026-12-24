import { describe, expect, it } from "vitest";

import { ACME_SHAPES, acmeProject } from "../__fixtures__/acmeWeb.js";
import { ResolutionStore } from "../facts/store.js";
import { ClassRules, type HasRules, type TypedClass } from "./classRules.js";

import type { CompilerOptions } from "ts-morph";

const SHAPES = `
  import { PartOf } from "@acme/web";
  import { Optional, Text } from "@acme/rules";
  import { Convert } from "@acme/convert";
  import { Column } from "some-orm";
  import { Elsewhere } from "some-shapes";
  const fieldsOf = (cls: any): any => cls;
  export class Cat { @Text() name!: string; age!: number; }
  export class Kitten extends Cat {}
  export class Bare { @Text name!: string; }
  export class Plain { @Convert() name!: string; @Optional() age?: number; }
  export class Row { @Column() name!: string; }
  export class Looped extends Looped {}
  export class SomeCat extends PartOf(Cat, ["name"] as const) {}
  export class SomePlain extends PartOf(Plain, { only: ["name"] }) {}
  export class Mixed extends PartOf(Plain, Row) {}
  export class Made extends fieldsOf(Cat) {}
  export class Outside extends Elsewhere {}
  export interface Filter { name: string }
  export { Built } from "./built";
  export declare class Declared { name: string; }
  export declare class DeclaredCat extends Cat {}
  export class FromBuilt extends Built { age!: number; }
`;

const BUILT = "export declare class Built {\n    name: string;\n}\n";

const NAMES =
  "Bare, Built, Cat, Declared, DeclaredCat, Filter, FromBuilt, Kitten, Looped, Made, Mixed, Outside, Plain, Row, SomeCat, SomePlain";

/** What a parameter of this type is checked against. */
function typedAs(
  type: string,
  compilerOptions: CompilerOptions = {},
): TypedClass | null {
  const { project } = acmeProject(
    `import { ${NAMES} } from "./shapes";
     import * as shapes from "./shapes";
     import type { Cat as CatType } from "./shapes";
     import { type Cat as OnlyType } from "./shapes";
     import { Elsewhere } from "some-shapes";
     export function serve(given: ${type}) {}`,
    {
      files: { "/app/shapes.ts": SHAPES, "/app/built.d.ts": BUILT },
      compilerOptions,
    },
  );
  const [parameter] = project
    .getSourceFileOrThrow("/app/cats.ts")
    .getFunctionOrThrow("serve")
    .getParameters();
  if (parameter === undefined) {
    throw new Error("the function has no parameter");
  }
  return new ClassRules(ACME_SHAPES, new ResolutionStore()).typedBy(parameter);
}

describe("the rules on a parameter's class", () => {
  it.each<[string, string, HasRules]>([
    ["a field's own", "Cat", "some"],
    ["one written without a call", "Bare", "some"],
    ["one of the class it extends", "Kitten", "some"],
    ["one of a class a function copies some fields of", "SomeCat", "some"],
    ["through a namespace import", "shapes.Cat", "some"],
    ["none for decorators that aren't rules", "Plain", "none"],
    ["none for a copy of a class without any", "SomePlain", "none"],
    ["none for a class that extends itself", "Looped", "none"],
    ["unsure for a decorator from another package", "Row", "unsure"],
    ["unsure for a copy of such a class", "Mixed", "unsure"],
    ["unsure for a class that another function makes", "Made", "unsure"],
    ["unsure for one that extends a package's class", "Outside", "unsure"],
    ["unsure for a package's own class", "Elsewhere", "unsure"],
    ["unsure for a class in a declaration file", "Built", "unsure"],
    ["unsure for one that extends such a class", "FromBuilt", "unsure"],
    ["unsure for a class written with `declare`", "Declared", "unsure"],
    ["one a declared class inherits", "DeclaredCat", "some"],
  ])("reads %s", (_, type, rules) => {
    expect(typedAs(type)).toEqual({ name: type, rules });
  });

  it.each([
    ["a primitive", "string"],
    ["a list", "Cat[]"],
    ["a union of two classes", "Cat | Row"],
    ["an interface", "Filter"],
    ["a class from an `import type`", "CatType"],
    ["a class imported with `type`", "OnlyType"],
  ])("gives nothing for %s", (_, type) => {
    expect(typedAs(type)).toBeNull();
  });
});

describe("a class that may be missing", () => {
  const tsconfig = (options: CompilerOptions): CompilerOptions => ({
    configFilePath: "/app/tsconfig.json",
    ...options,
  });
  const CAT: TypedClass = { name: "Cat", rules: "some" };

  it.each(["Cat | null", "Cat | undefined"])(
    "gives a class for `%s` only without null checks",
    (type) => {
      expect(typedAs(type, tsconfig({ strict: true }))).toBeNull();
      expect(typedAs(type, tsconfig({ strict: false }))).toEqual(CAT);
      expect(
        typedAs(type, tsconfig({ strict: true, strictNullChecks: false })),
      ).toEqual(CAT);
    },
  );

  it("says so when nothing sets that option", () => {
    expect(typedAs("Cat | null")).toEqual({ ...CAT, unlessNullChecks: true });
  });
});
