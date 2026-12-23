const copies = new Map([["main", 3]]);

export async function countCopies(branch: string) {
  const count = copies.get(branch);
  if (count === undefined) {
    throw new Error(`There is no branch called ${branch}`);
  }

  return count;
}
