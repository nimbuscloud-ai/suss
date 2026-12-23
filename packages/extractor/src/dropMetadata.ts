/**
 * Takes one key out of the metadata on a summary or a transition. When
 * nothing else is in it, the metadata goes too, because a fresh extract
 * writes none.
 */
export function dropMetadata(
  owner: { metadata?: Record<string, unknown> | undefined },
  key: string,
): void {
  if (owner.metadata === undefined || !(key in owner.metadata)) {
    return;
  }

  const { [key]: _dropped, ...rest } = owner.metadata;
  if (Object.keys(rest).length === 0) {
    Reflect.deleteProperty(owner, "metadata");
    return;
  }

  owner.metadata = rest;
}
