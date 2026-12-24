import { setTimeout as sleep } from "node:timers/promises";

/**
 * Waits long enough after a test writes packages for a run to use its cache.
 * A run takes a package installed in the 10 ms before it for one installed
 * while it runs, and the next run then starts over.
 */
export function packagesSettled(): Promise<void> {
  return sleep(20);
}
