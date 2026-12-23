/** A function one package of a workspace exports, and another package calls. */

import packageExportsFramework from "@suss/packs/package-exports";

import { typescriptReaderOnDisk } from "../readers.js";
import { comparedAsUnits } from "../units.js";

import type { Language } from "../language.js";
import type { ProgramSeed } from "../seed.js";

const CANCEL = "cancelOrder";

/** The package that calls the function, which no rewrite touches. */
function caller(language: Language): string {
  const imports = language.imports("run", [
    { from: "@shop/orders", names: [CANCEL] },
  ]);
  const run = language.func({
    name: "run",
    parameters: [{ name: "id", type: "string" }],
    body: language.returned(`${CANCEL}(id)`),
  });
  return `${imports}\n\n${language.exported("run", run)}\n`;
}

function workspace(language: Language): Record<string, string> {
  const extension = language.path("index").split(".").at(-1);
  const manifest = (name: string) =>
    JSON.stringify({ name, main: `index.${extension}` });
  return {
    "/package.json": JSON.stringify({
      name: "shop",
      private: true,
      workspaces: ["app", "web"],
    }),
    "/app/package.json": manifest("@shop/orders"),
    "/web/package.json": manifest("@shop/web"),
    [`/web/index.${extension}`]: caller(language),
  };
}

export function packageExportsSeed(language: Language): ProgramSeed {
  const forward =
    language.name === "typescript" ? "(orderId: string)" : "(orderId)";
  return {
    pack: "package-exports",
    read: typescriptReaderOnDisk(() => [packageExportsFramework()]),
    ...comparedAsUnits("library", "caller"),
    parts: {
      language,
      library: workspace(language),
      main: "index",
      order: ["handler"],
      objects: {
        handler: {
          kind: "function",
          name: "cancel",
          imports: [],
          type: "(orderId: string) => { cancelled: string }",
          func: {
            parameters: [{ name: "orderId", type: "string" }],
            body: () => `if (orderId === "") {
  throw new Error("no id");
}
return { cancelled: orderId };`,
          },
          wrapped: `return ${forward} => other(orderId);`,
        },
      },
      uses: [{ kind: "export", object: "handler", as: CANCEL }],
    },
  };
}
