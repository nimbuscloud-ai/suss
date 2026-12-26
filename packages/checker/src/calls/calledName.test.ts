import { describe, expect, it } from "vitest";

import { calledMethod, methodName } from "./calledName.js";

describe("calledMethod", () => {
  it("is the last name before the arguments or the block", () => {
    expect(calledMethod("store.readRow(id)")).toBe("readRow");
    expect(calledMethod("items.each { |item| item }")).toBe("each");
    expect(calledMethod("lookup")).toBe("lookup");
    expect(calledMethod("items.each do |item| item.close end")).toBe("each");
  });

  it.each([
    "(Gold() if vip else Plain()).close",
    "(vip ? new Gold() : new Plain()).close",
    "pick(vip).close",
    "pick(vip)&.close",
    "pick(vip)?.close",
    "pick(vip)\n  .close",
    "bank.pick(bank.best(vip)).close(now)",
    'accounts["plain"].close',
    'accounts["a.b"].close',
    "[new Gold(), new Plain()][1].close",
    "accounts.find { |one| one.open? }.close",
    '"a. b".close',
    "pick(')').close",
    'pick("(\\"").close',
  ])("skips what is in brackets in %s", (callee) => {
    expect(calledMethod(callee)).toBe("close");
  });

  it("matches no function for a choice or an entry", () => {
    expect(calledMethod("(vip ? sendGold : sendPlain)")).toBe("");
    expect(calledMethod("handlers[kind]")).toBe("handlers[]");
  });
});

describe("methodName", () => {
  it("is the last part of a dotted name", () => {
    expect(methodName("Settings.lookup")).toBe("lookup");
    expect(methodName("fetch")).toBe("fetch");
  });
});
