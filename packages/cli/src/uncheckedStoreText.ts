/** How a report writes the reads and writes whose table or other store suss couldn't read. */

import type { UncheckedStore } from "@suss/checker";

export function uncheckedStoresHeading(
  unchecked: readonly UncheckedStore[],
): string {
  return unchecked.length === 1
    ? "1 read or write was not checked, because suss couldn't read which table or store it goes to:"
    : `${unchecked.length} reads and writes were not checked, because suss couldn't read which table or store they go to:`;
}

export function uncheckedStoreText({
  consumer,
  kind,
  store,
  line,
  reason,
}: UncheckedStore): string {
  return `${consumer} ${kind}s ${store} at line ${line}: ${reason}`;
}
