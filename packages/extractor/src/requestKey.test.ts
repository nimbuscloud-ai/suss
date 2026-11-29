import { describe, expect, it } from "vitest";

import { requestKey } from "./requestKey.js";

import type { RequestClaim } from "./framework.js";

function claim(parts: Partial<RequestClaim>): RequestClaim {
  return {
    method: "POST",
    path: "/widgets",
    host: undefined,
    read: { entry: null, url: { at: 0 }, method: "POST" },
    ...parts,
  };
}

describe("requestKey", () => {
  it("is the same for two claims of one request", () => {
    expect(requestKey(claim({}))).toBe(requestKey(claim({})));
  });

  it("tells apart a method, a path, a host and a construction", () => {
    const keys = new Set(
      [
        claim({}),
        claim({ method: "PUT" }),
        claim({ path: "/widgets/{id}" }),
        claim({ host: "api.example.com" }),
        claim({ site: "widgets.ts:4" }),
      ].map(requestKey),
    );
    expect(keys.size).toBe(5);
  });

  it("keeps a method the call does not settle apart from one it does", () => {
    expect(requestKey(claim({ method: null }))).not.toBe(requestKey(claim({})));
  });
});
