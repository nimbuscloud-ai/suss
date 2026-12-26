/**
 * Go files with the package clause and imports written in, worked out
 * from the packages each file uses, so a program can be cut down to a
 * smaller one without fixing them by hand.
 */

const PATHS: Readonly<Record<string, string>> = {
  http: "net/http",
  web: "example.com/web",
  chi: "example.com/chi",
  middleware: "example.com/chi/middleware",
  os: "os",
  path: "path",
  log: "log",
  fmt: "fmt",
  strings: "strings",
  testing: "testing",
  time: "time",
  prom: "example.com/prom",
};

export function withImports(
  files: Record<string, string>,
): Record<string, string> {
  const own = new Set(
    Object.keys(files)
      .filter((path) => path.includes("/"))
      .map((path) => path.slice(0, path.lastIndexOf("/"))),
  );
  return Object.fromEntries(
    Object.entries(files).map(([path, text]) => [
      path,
      headed(path, text, own),
    ]),
  );
}

function headed(path: string, text: string, own: ReadonlySet<string>): string {
  const body = text.replace(/^package \w+\n+/m, "").trim();
  const directory = path.split("/").at(-2) ?? "main";
  const name = /^package (\w+)/m.exec(text)?.[1] ?? directory;
  const code = body.replace(/"[^"\n]*"/g, "");
  const used = new Set(
    [...code.matchAll(/(?<![\w.])([a-z]\w*)\.[A-Z]/g)].map(
      ([, qualifier = ""]) => qualifier,
    ),
  );
  const imports = [...used]
    .flatMap((one) =>
      own.has(one) ? [`example.com/app/${one}`] : (PATHS[one] ?? []),
    )
    .sort()
    .map((from) => `\t"${from}"\n`);
  const block =
    imports.length === 0 ? "" : `import (\n${imports.join("")})\n\n`;
  return `package ${name}\n\n${block}${body}\n`;
}
