/**
 * dogfoodSelection.mjs: which packages dogfood reads when its `--package`
 * option asks for some of them. A package is given by its name or its
 * directory, the way npm's own `--workspace` option takes either.
 */

/**
 * Sort what was asked for into the packages dogfood reads, the workspace
 * packages it never reads, such as the ones in tools/, and whatever no
 * package is called. `read` and `others` list packages with a `name` and a
 * `dir` relative to the repo root. Asking for nothing selects every package.
 */
export function selectPackages(asked, { read, others }) {
  if (asked.length === 0) {
    return { selected: read, notRead: [], unknown: [] };
  }

  const wanted = asked.map((one) => ({ one, matches: matcherFor(one) }));
  const isAskedFor = (pkg) => wanted.some(({ matches }) => matches(pkg));
  const known = [...read, ...others];
  return {
    selected: read.filter(isAskedFor),
    notRead: others.filter(isAskedFor),
    unknown: wanted
      .filter(({ matches }) => !known.some(matches))
      .map(({ one }) => one),
  };
}

function matcherFor(asked) {
  const dir = asked.replace(/^\.\//, "").replace(/\/+$/, "");
  return (pkg) => pkg.name === asked || pkg.dir === dir;
}
