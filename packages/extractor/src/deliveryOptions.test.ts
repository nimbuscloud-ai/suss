import { describe, expect, it } from "vitest";

import {
  failureDeliveryWhenSet,
  redirectDeliveryWhenSet,
} from "./deliveryOptions.js";

describe("redirectDeliveryWhenSet", () => {
  const fetchOption = { name: "redirect", handsBack: ["manual", "error"] };

  it("hands the redirect back for a value the pack lists", () => {
    expect(redirectDeliveryWhenSet(fetchOption, "manual")).toBe("response");
  });

  it("follows for any other value", () => {
    expect(redirectDeliveryWhenSet(fetchOption, "follow")).toBe("followed");
  });
});

describe("failureDeliveryWhenSet", () => {
  const throwing = { name: "raiseOnRefusal", throwsOn: [true] };

  it("throws for a value the pack lists", () => {
    expect(failureDeliveryWhenSet(throwing, true)).toBe("exception");
  });

  it("hands the failure back for any other value", () => {
    expect(failureDeliveryWhenSet(throwing, false)).toBe("response");
  });

  it("hands back false and leaves other scalars as either for handsBackWhenSet", () => {
    const validate = {
      name: "validateStatus",
      handsBackWhenSet: true as const,
    };
    expect(failureDeliveryWhenSet(validate, false)).toBe("response");
    expect(failureDeliveryWhenSet(validate, true)).toBe("either");
  });
});
