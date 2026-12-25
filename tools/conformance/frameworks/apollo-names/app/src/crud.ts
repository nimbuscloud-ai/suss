export interface RecordItem {
  id: string;
  label: string;
}

const DATA: Record<string, RecordItem[]> = {
  Order: [{ id: "ord-1", label: "Tea Order" }],
  User: [{ id: "usr-1", label: "Ada" }],
};

/** Builds the singular and plural query resolvers for one entity name. */
export function crud(name: string) {
  const singular = name.toLowerCase();
  const plural = `${singular}s`;
  const rows = DATA[name] ?? [];
  return {
    [singular]: (_parent: unknown, args: { id: string }) =>
      rows.find((row) => row.id === args.id) ?? null,
    [plural]: () => rows,
  };
}

export const crudResolvers = {
  Query: {
    ...crud("Order"),
    ...crud("User"),
  },
};
