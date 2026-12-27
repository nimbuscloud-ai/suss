/**
 * Takes a form that loads its files with `require` and writes it with
 * `import` and `export`. suss reads the two in different ways, so the
 * suite grades both, and there's one folder to change for each form.
 */

import fs from "node:fs";
import path from "node:path";

/** `const { mountPages } = require("./pages");`, wherever it is. */
const LOADED = /^\s*const (\{[^}]*\}|\w+) = require\("([^"]+)"\);\n/gm;

/** `require("./pages").createPages`, in the middle of an expression. */
const MEMBER_LOADED = /require\("([^"]+)"\)\.(\w+)/g;

/** `require("./pages")` as the function to call. */
const FUNCTION_LOADED = /require\("\.\/(\w+)"\)/g;

/** `module.exports = { mountPages };`, with names only. */
const NAMES_EXPORTED = /module\.exports = (\{[\w\s,]+\});/;

/** What to write after `from`. A file of the project needs its extension there. */
function specifier(module: string): string {
  return module.startsWith("./") ? `"${module}.js"` : `"${module}"`;
}

/** The text with `import` and `export`. `exportsNames` says whether a module has no default export. */
export function withImports(
  text: string,
  exportsNames: (module: string) => boolean,
): string {
  const imports: string[] = [];
  const load = (names: string, module: string): void => {
    imports.push(`import ${names} from ${specifier(module)};\n`);
  };

  const body = text
    .replace(LOADED, (_all, names: string, module: string) => {
      const whole = exportsNames(module) ? `* as ${names}` : names;
      load(
        names.startsWith("{")
          ? names.replace(/(\w+): (\w+)/g, "$1 as $2")
          : whole,
        module,
      );
      return "";
    })
    .replace(MEMBER_LOADED, (_all, module: string, member: string) => {
      if (exportsNames(module)) {
        load(`{ ${member} }`, module);
        return member;
      }

      const whole = `${path.basename(module)}Module`;
      load(whole, module);
      return `${whole}.${member}`;
    })
    .replace(FUNCTION_LOADED, (_all, file: string) => {
      load(file, `./${file}`);
      return file;
    })
    .replace(NAMES_EXPORTED, "export $1;")
    .replace("module.exports = ", "export default ");
  return imports.join("") + body;
}

/** Writes the files of one form with `import`, in place. A file that ends in `.mjs` has it already. */
export function writeWithImports(formDir: string): void {
  const texts = new Map(
    fs
      .readdirSync(formDir)
      .filter((file) => file.endsWith(".js"))
      .map((file) => [file, fs.readFileSync(path.join(formDir, file), "utf8")]),
  );
  const exportsNames = (module: string): boolean =>
    NAMES_EXPORTED.test(texts.get(`${path.basename(module)}.js`) ?? "");
  for (const [file, text] of texts) {
    fs.writeFileSync(path.join(formDir, file), withImports(text, exportsNames));
  }
}
