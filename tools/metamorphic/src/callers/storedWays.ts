/**
 * Ways a function value can be stored and later called, tested across
 * seeded random programs in TypeScript, Python and Ruby.
 */

export const STORED_WAYS = {
  fieldLiteral: "stored in a literal field alongside plain-value objects",
  fieldClass: "stored in a class field set in the constructor",
  listLoop: "a list of functions called in a loop",
  mapByKey: "a map of functions called by key",
  boundFunction: "a function bound or curried",
  factoryFunction: "a function made by another function",
  decorator: "a function called through a decorator",
  defineMethod: "a method defined with define_method",
  methodObject: "a method fetched with method(:name)",
  publicSend: "a method called with public_send",
  twoObjectsCrossFile: "two objects across files (a.handlers.save)",
  unreadableBetween: "an unreadable value in between",
} as const;

export type StoredWay = keyof typeof STORED_WAYS;

export const STORED_WAY_KEYS = Object.keys(STORED_WAYS) as StoredWay[];

export type StoredLanguage = "typescript" | "python" | "ruby";

export const STORED_LANGUAGES: readonly StoredLanguage[] = [
  "typescript",
  "python",
  "ruby",
];

export const STORED_SEEDS: readonly number[] = [1, 2, 3];

export const COMMON_FIELDS = ["id", "name", "user"] as const;

export type CommonField = (typeof COMMON_FIELDS)[number];

export function commonFieldForSeed(seed: number): CommonField {
  return COMMON_FIELDS[
    Math.abs(seed - 1) % COMMON_FIELDS.length
  ] as CommonField;
}

export function storedColumnName(lang: StoredLanguage): string {
  return `${lang}, stored callers`;
}

export function makeRng(seed: number): () => number {
  let state = (seed * 2_654_435_761) >>> 0;
  if (state === 0) {
    state = 1;
  }
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

export function randomInt(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

export function shuffle<T>(rng: () => number, items: readonly T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = copy[i] as T;
    copy[i] = copy[j] as T;
    copy[j] = tmp;
  }
  return copy;
}

export interface DistractorSpec {
  readonly varName: string;
  readonly idValue: string;
  readonly nameValue: string;
  readonly userValue: string;
}

export function distractorsFor(seed: number): DistractorSpec[] {
  const rng = makeRng(seed * 97 + 13);
  const count = randomInt(rng, 4, 7);
  const specs: DistractorSpec[] = [];
  for (let i = 0; i < count; i += 1) {
    specs.push({
      varName: `plain_${seed}_${i}`,
      idValue: `item-${seed}-${i}`,
      nameValue: `label-${seed}-${i}`,
      userValue: `user-${seed}-${i}`,
    });
  }
  return specs;
}
