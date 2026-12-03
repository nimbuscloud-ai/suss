export class Missing extends Error {}

export class Stuck extends Error {}

const LOCKERS: Record<string, string> = { a: "free", b: "stuck" };

export function find(id: string): string {
  const state = LOCKERS[id];
  if (state === undefined) {
    throw new Missing();
  }
  return state;
}

export function take(id: string): string {
  const state = find(id);
  if (state === "stuck") {
    throw new Stuck();
  }
  return state;
}

export function findOrNull(id: string): string | null {
  try {
    return find(id);
  } catch (error) {
    if (error instanceof Missing) {
      return null;
    }
    throw error;
  }
}
