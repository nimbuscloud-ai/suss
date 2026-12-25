export interface OrderRecord {
  kind: "order";
  id: string;
  note?: string;
}

export interface RefundRecord {
  kind: "refund";
  id: string;
  reason: string;
}

export interface GhostRecord {
  kind: "ghost";
  id: string;
}

export interface UntypedRecord {
  kind: "untyped";
  id: string;
}

export type SearchRecord =
  | OrderRecord
  | RefundRecord
  | GhostRecord
  | UntypedRecord;

const ORDERS: Record<string, OrderRecord> = {
  "ord-1": { kind: "order", id: "ord-1", note: "leave at door" },
  "ord-2": { kind: "order", id: "ord-2" },
};

const SEARCH_RECORDS: Record<string, SearchRecord> = {
  "ord-1": ORDERS["ord-1"],
  "ref-1": { kind: "refund", id: "ref-1", reason: "damaged" },
  ghost: { kind: "ghost", id: "ghost" },
  untyped: { kind: "untyped", id: "untyped" },
};

export const resolvers = {
  Query: {
    coupon(_parent: unknown, args: { code: string }): string | null {
      if (args.code === "SAVE10") {
        return "10% off";
      }
      return null;
    },
    order(_parent: unknown, args: { id: string }): OrderRecord | null {
      return ORDERS[args.id] ?? null;
    },
    search(_parent: unknown, args: { id: string }): SearchRecord | null {
      return SEARCH_RECORDS[args.id] ?? null;
    },
  },
  SearchResult: {
    __resolveType(value: SearchRecord): string | null {
      if (value.kind === "order") {
        return "Order";
      }
      if (value.kind === "refund") {
        return "Refund";
      }
      if (value.kind === "ghost") {
        return "Ghost";
      }
      return null;
    },
  },
};
