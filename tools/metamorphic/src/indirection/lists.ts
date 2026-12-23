/** The entries of `these` that `those` doesn't have, counting an entry as often as it appears. */
export function missingFrom(
  these: readonly string[],
  those: readonly string[],
): string[] {
  const left = [...those];
  return these.filter((one) => {
    const at = left.indexOf(one);
    if (at === -1) {
      return true;
    }

    left.splice(at, 1);
    return false;
  });
}
