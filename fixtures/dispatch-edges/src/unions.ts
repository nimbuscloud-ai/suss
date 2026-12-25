function closeGold(): string {
  return "gold";
}

function closePlain(): string {
  return "plain";
}

function closeByHand(): string {
  return "by hand";
}

class Gold {
  tier = "gold" as const;

  static closeAll(): string {
    return closeGold();
  }

  close(): string {
    return closeGold();
  }
}

class Plain {
  seats = 1;

  static closeAll(): string {
    return closePlain();
  }

  close(): string {
    return closePlain();
  }
}

export function unionParameter(account: Gold | Plain): string {
  return account.close();
}

export function typeParameter<T extends Gold | Plain>(account: T): string {
  return account.close();
}

export function ternaryInPlace(vip: boolean): string {
  return (vip ? new Gold() : new Plain()).close();
}

export function ternaryInLocal(vip: boolean): string {
  const account = vip ? new Gold() : new Plain();
  return account.close();
}

export function twoAssignments(vip: boolean): string {
  let account;
  if (vip) {
    account = new Gold();
  } else {
    account = new Plain();
  }
  return account.close();
}

export function nullishDefault(given?: Gold): string {
  return (given ?? new Plain()).close();
}

export function orDefault(given?: Gold): string {
  return (given || new Plain()).close();
}

export function elementOfArray(at: number): string {
  return [new Gold(), new Plain()][at].close();
}

export function eachOfArray(): string {
  let closed = "";
  for (const account of [new Gold(), new Plain()]) {
    closed += account.close();
  }
  return closed;
}

export function classItself(vip: boolean): string {
  return (vip ? Gold : Plain).closeAll();
}

export function byLiteralName(account: Gold | Plain): string {
  return account["close"]();
}

export function classOrObject(vip: boolean): string {
  const account = vip
    ? new Gold()
    : {
        close(): string {
          return closeByHand();
        },
      };
  return account.close();
}

export function classOrArrowInObject(vip: boolean): string {
  const account = vip ? new Gold() : { close: () => closeByHand() };
  return account.close();
}

export function classOrNameInObject(vip: boolean): string {
  const account = vip ? new Gold() : { close: closeByHand };
  return account.close();
}

interface Closable {
  close(): string;
}

export function classOrInterface(account: Gold | Closable): string {
  return account.close();
}

export function classOrPackage(account: Gold | WebSocket): unknown {
  return account.close();
}

class Base {
  end(): string {
    return closePlain();
  }
}

class Derived extends Base {
  override end(): string {
    return closeGold();
  }
}

export function baseOrDerived(account: Base | Derived): string {
  return account.end();
}

// Each of these runs one function.

export function bothAtOnce(account: Gold & Closable): string {
  return account.close();
}

export function bothAtOnceOrNothing(
  account?: Gold & Closable,
): string | undefined {
  return account?.close();
}

export function orNull(account: Gold | null | undefined): string | undefined {
  return account?.close();
}

export function narrowed(account: Gold | Plain): string {
  return "tier" in account ? account.close() : "";
}

class Shared {
  end(): string {
    return closeByHand();
  }
}

class Left extends Shared {
  left = 1;
}

class Right extends Shared {
  right = 1;
}

export function inheritedFromOne(account: Left | Right): string {
  return account.end();
}

class Overloaded {
  send(to: string): string;
  send(to: number): string;
  send(to: string | number): string {
    return closeByHand() + to;
  }
}

export function overloads(): string {
  return new Overloaded().send("a");
}

interface Merged {
  close(at: string): string;
}

class Merged {
  close(): string {
    return closeByHand();
  }
}

export function mergedDeclarations(): string {
  return new Merged().close();
}

class Box<T> {
  constructor(readonly value: T) {}

  open(): T {
    closeByHand();
    return this.value;
  }
}

export function oneGenericClass(
  box: Box<string> | Box<number>,
): string | number {
  return box.open();
}
