/**
 * What an error from the file system says about the file or folder it was
 * for. A run goes on without one the system refuses to open. It doesn't
 * when the machine has run out of something, since the next file would
 * fail the same way and a file is only missing because of the moment.
 */

import { getSystemErrorMap } from "node:util";

const MACHINE_RAN_OUT: ReadonlySet<string | undefined> = new Set([
  "EMFILE",
  "ENFILE",
  "ENOMEM",
  "EAGAIN",
]);

/** Whether the machine had too many files open or too little memory. */
export function machineRanOut(error: unknown): boolean {
  return MACHINE_RAN_OUT.has(systemErrorOf(error).code);
}

/** Whether nothing is at the path. */
export function isGone(error: unknown): boolean {
  return systemErrorOf(error).code === "ENOENT";
}

/** Whether the system kept suss from something that is there. */
export function isRefusal(error: unknown): boolean {
  return (
    systemErrorOf(error).errno !== undefined &&
    !isGone(error) &&
    !machineRanOut(error)
  );
}

/** The system's own words for its error, such as "permission denied", or null when the error isn't the system's. */
export function systemWordsFor(error: unknown): string | null {
  const { errno } = systemErrorOf(error);
  return errno === undefined
    ? null
    : (getSystemErrorMap().get(errno)?.[1] ?? null);
}

function systemErrorOf(error: unknown): Partial<NodeJS.ErrnoException> {
  return Object(error) as Partial<NodeJS.ErrnoException>;
}
