/**
 * contractSources.mjs: the `--from` names `suss contract` accepts, read
 * from the `ContractSource` union in the CLI's source. The contract
 * sources check and the coverage page both list the readers, and both
 * start from this one list.
 */

import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");

/** The members of the `ContractSource` string union. */
export function declaredContractSources() {
  const source = fs.readFileSync(
    path.join(ROOT, "packages/cli/src/contract.ts"),
    "utf8",
  );
  const start = source.indexOf("export type ContractSource =");
  if (start < 0) {
    throw new Error("ContractSource is not a string union any more.");
  }
  const body = source.slice(start, source.indexOf(";", start));
  return [...body.matchAll(/"([a-z-]+)"/g)].map((m) => m[1]);
}
