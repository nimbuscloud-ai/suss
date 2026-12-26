import { describe, expect, it } from "vitest";

import {
  uncheckedStoresHeading,
  uncheckedStoreText,
} from "./uncheckedStoreText.js";

import type { UncheckedStore } from "@suss/checker";

const EXPORT: UncheckedStore = {
  consumer: "src/export.ts::exportRows",
  name: "exportRows",
  store: "postgresql:archive_{table}",
  kind: "write",
  file: "src/export.ts",
  line: 12,
  reason:
    "suss read only part of the name, and it may be archive_orders or archive_users",
};

describe("the reads and writes whose table suss couldn't read", () => {
  it("say where the query is and which tables it may use", () => {
    expect(uncheckedStoreText(EXPORT)).toBe(
      "src/export.ts::exportRows writes postgresql:archive_{table} at line 12: suss read only part of the name, and it may be archive_orders or archive_users",
    );
  });

  it("are counted in the heading", () => {
    expect(uncheckedStoresHeading([EXPORT])).toBe(
      "1 read or write was not checked, because suss couldn't read which table or store it goes to:",
    );
    expect(uncheckedStoresHeading([EXPORT, EXPORT])).toBe(
      "2 reads and writes were not checked, because suss couldn't read which table or store they go to:",
    );
  });
});
