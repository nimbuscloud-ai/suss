// `check --base` reads the base from a copy whose node_modules lead back to
// the working tree, so a package beside the one it reads comes from another
// folder there. The fields of a type written in both keep one order.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Project } from "ts-morph";
import { afterEach, beforeEach, expect, it } from "vitest";

import { shapeFromNodeType } from "./typeShapes.js";

let dir: string;

beforeEach(() => {
  dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-sibling-package-")),
  );
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function write(file: string, text: string): void {
  const full = path.join(dir, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
}

/** The fields of a type whose own file is in `folder`, and whose other half is in the shop's package. */
function fieldsReadFrom(folder: string): string[] {
  fs.mkdirSync(path.join(dir, folder, ".git"), { recursive: true });
  const shared = path.relative(
    path.join(dir, folder, "src"),
    path.join(dir, "shop/packages/parcels/parcel"),
  );
  write(
    `${folder}/src/order.ts`,
    `import type { Parcel } from "${shared}";
export interface Order extends Parcel { paid: boolean; }
declare const order: Order;
export const value = order;
`,
  );
  const project = new Project({ compilerOptions: { strict: true } });
  const file = project.addSourceFileAtPath(
    path.join(dir, folder, "src/order.ts"),
  );
  const shape = shapeFromNodeType(
    file.getVariableDeclarationOrThrow("value").getInitializerOrThrow(),
  );
  return shape?.type === "record" ? Object.keys(shape.properties) : [];
}

it("lists a sibling package's fields in one order from every checkout", () => {
  write(
    "shop/packages/parcels/parcel.ts",
    "export interface Parcel { weight: number; size: number }\n",
  );

  const inTheShop = fieldsReadFrom("shop");

  expect(inTheShop).toEqual(["weight", "size", "paid"]);
  expect(fieldsReadFrom("base-copy")).toEqual(inTheShop);
});
