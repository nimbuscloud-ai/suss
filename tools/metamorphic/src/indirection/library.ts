/**
 * The type declarations a client library ships, as files of an
 * in-memory project. Each seed declares the few names it uses, so no
 * package has to be installed.
 */
export function packageFiles(
  name: string,
  declarations: string,
): Readonly<Record<string, string>> {
  return {
    [`/node_modules/${name}/package.json`]: JSON.stringify({
      name,
      types: "index.d.ts",
    }),
    [`/node_modules/${name}/index.d.ts`]: declarations,
  };
}
