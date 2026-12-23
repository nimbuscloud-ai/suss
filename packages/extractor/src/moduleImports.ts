/**
 * Writes `metadata.moduleImports` on a set of summaries.
 *
 * Every adapter records the project files a summary's own file depends
 * on, and a checker rebuilds the module graph from that field to find
 * what runs inside a deployable unit. The adapters find those files in
 * different ways, so the stamp takes a lookup and leaves that to them.
 *
 * The paths a lookup returns must be spelled the way `location.file` is,
 * so both ends of the graph match. An empty list is stamped as one, which
 * makes the file a leaf of the graph. Undefined stamps nothing, and takes
 * away a list that an earlier run stamped.
 */

import { dropMetadata } from "./dropMetadata.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

export function stampModuleImports(
  summaries: BehavioralSummary[],
  importsOf: (file: string) => Iterable<string> | undefined,
): void {
  const byFile = new Map<string, string[] | undefined>();
  for (const summary of summaries) {
    const file = summary.location.file;
    if (!byFile.has(file)) {
      const found = importsOf(file);
      byFile.set(
        file,
        found === undefined ? undefined : [...new Set(found)].sort(),
      );
    }

    const imports = byFile.get(file);
    if (imports === undefined) {
      dropMetadata(summary, "moduleImports");
      continue;
    }
    summary.metadata = {
      ...(summary.metadata ?? {}),
      moduleImports: imports,
    };
  }
}
