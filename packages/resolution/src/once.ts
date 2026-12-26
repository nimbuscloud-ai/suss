/** Reads something the first time it is asked for, and gives the same thing after that. */
export function once<T>(read: () => T): () => T {
  let known: { value: T } | null = null;
  return () => {
    known ??= { value: read() };
    return known.value;
  };
}
