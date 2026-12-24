const base = process.env.ORDER_URL ?? "http://localhost:3000";

export async function getReassignKept() {
  const response = await fetch(`${base}/reassign/kept`);
  return response.json();
}

export async function getReassignFirst() {
  const response = await fetch(`${base}/reassign-first/a`);
  return response.json();
}

export async function getReassignSecond() {
  const response = await fetch(`${base}/reassign-second/b`);
  return response.json();
}

export async function getIfKeptBase() {
  const response = await fetch(`${base}/if-kept/base`);
  return response.json();
}

export async function getIfKeptAfter() {
  const response = await fetch(`${base}/if-kept/after-if`);
  return response.json();
}

export async function getIfReplacedAfter() {
  const response = await fetch(`${base}/if-replaced/after-if`);
  return response.json();
}

export async function getParamA() {
  const response = await fetch(`${base}/param-a/item`);
  return response.json();
}

export async function getParamB() {
  const response = await fetch(`${base}/param-b/item`);
  return response.json();
}

export async function getLoopAlphaPing() {
  const response = await fetch(`${base}/loop/alpha/ping`);
  return response.json();
}

export async function getLoopBetaPing() {
  const response = await fetch(`${base}/loop/beta/ping`);
  return response.json();
}

export async function getLoopBetaTail() {
  const response = await fetch(`${base}/loop/beta/tail`);
  return response.json();
}

export async function getDefaultOrders() {
  const response = await fetch(`${base}/default/orders`);
  return response.json();
}

export async function getDefaultTickets() {
  const response = await fetch(`${base}/default/tickets`);
  return response.json();
}

export async function getDoubleKeyFresh() {
  const response = await fetch(`${base}/double-key/fresh`);
  return response.json();
}

export async function getResetB() {
  const response = await fetch(`${base}/reset/b`);
  return response.json();
}

export async function getUncalledResetA() {
  const response = await fetch(`${base}/uncalled-reset/a`);
  return response.json();
}

export async function getUncalledResetB() {
  const response = await fetch(`${base}/uncalled-reset/b`);
  return response.json();
}

export async function getIfStatus(alt: string) {
  const response = await fetch(`${base}/if-status?alt=${alt}`);
  if (response.status === 202) {
    return "accepted";
  }
  return response.json();
}

export async function getLoopStatus(items: string) {
  const response = await fetch(`${base}/loop-status?items=${items}`);
  if (response.status === 422) {
    return "invalid";
  }
  if (response.status === 202) {
    return "warn";
  }
  return response.json();
}

export async function getDefaultStatus(created: string) {
  const response = await fetch(`${base}/default-status?created=${created}`);
  if (response.status === 201) {
    return "created";
  }
  return response.json();
}

export async function getOverwriteStatus() {
  const response = await fetch(`${base}/overwrite-status`);
  if (response.status === 201) {
    return response.json();
  }
  return null;
}

export async function getOverwriteBothArms(mode: string) {
  const response = await fetch(`${base}/overwrite-both-arms?mode=${mode}`);
  if (response.status === 201) {
    return "new";
  }
  return response.json();
}

export async function getOverwriteKey() {
  const response = await fetch(`${base}/overwrite-key`);
  return response.json();
}

export async function getArmEnds(allow: string) {
  const response = await fetch(`${base}/arm-ends`, {
    headers: { "x-allow": allow },
  });
  if (response.status === 403) {
    return null;
  }
  return response.json();
}

export async function getTryCatch(id: string) {
  const response = await fetch(`${base}/try-catch?id=${id}`);
  if (response.status === 500) {
    return null;
  }
  return response.json();
}

export async function getTryFinally(id: string) {
  const response = await fetch(`${base}/try-finally?id=${id}`);
  if (response.status === 202) {
    return response.json();
  }
  return null;
}

export async function getSubclassField() {
  const response = await fetch(`${base}/subclass-field`);
  if (response.status === 201) {
    return response.json();
  }
  return null;
}

export async function getOrderBeforeGuard() {
  const response = await fetch(`${base}/order/before-guard`);
  return response.json();
}

export async function getOrderAfterGuard(token: string) {
  const response = await fetch(`${base}/order/after-guard`, {
    headers: { "x-token": token },
  });
  if (response.status === 401) {
    return null;
  }
  return response.json();
}

export async function getOrderAfterBoth(token: string, role: string) {
  const response = await fetch(`${base}/order/after-both`, {
    headers: { "x-token": token, "x-role": role },
  });
  if (response.status === 401 || response.status === 403) {
    return null;
  }
  return response.json();
}

export async function getAllGuarded(token: string) {
  const response = await fetch(`${base}/all-guarded`, {
    headers: { "x-token": token },
  });
  if (response.status === 401) {
    return null;
  }
  return response.json();
}

export async function getAllGuardedChild() {
  const response = await fetch(`${base}/all-guarded/child`);
  return response.json();
}

export async function getAllAfter() {
  const response = await fetch(`${base}/all-after`);
  return response.json();
}

export async function getUsePrefixChild(token: string) {
  const response = await fetch(`${base}/use-prefix/child`, {
    headers: { "x-token": token },
  });
  if (response.status === 401) {
    return null;
  }
  return response.json();
}

export async function getChainGuarded(token: string) {
  const response = await fetch(`${base}/chain-guarded`, {
    headers: { "x-token": token },
  });
  if (response.status === 401) {
    return null;
  }
  return response.json();
}

export async function getChainOpen() {
  const response = await fetch(`${base}/chain-open`);
  return response.json();
}

export async function getMountedOpen() {
  const response = await fetch(`${base}/mounted/open`);
  return response.json();
}

export async function getMountedProtected(token: string) {
  const response = await fetch(`${base}/mounted/protected`, {
    headers: { "x-token": token },
  });
  if (response.status === 401) {
    return null;
  }
  return response.json();
}

export async function getMountedEarly() {
  const response = await fetch(`${base}/mounted-early/item`);
  return response.json();
}

export async function getMountedLate(role: string) {
  const response = await fetch(`${base}/mounted-late/item`, {
    headers: { "x-role": role },
  });
  if (response.status === 403) {
    return null;
  }
  return response.json();
}

export async function getCrossEarly() {
  const response = await fetch(`${base}/cross-file/early`);
  return response.json();
}

export async function getCrossLate(token: string) {
  const response = await fetch(`${base}/cross-file/late`, {
    headers: { "x-token": token },
  });
  if (response.status === 401) {
    return null;
  }
  return response.json();
}

export async function getCondOn(token: string) {
  const response = await fetch(`${base}/cond-on/secret`, {
    headers: { "x-token": token },
  });
  if (response.status === 401) {
    return null;
  }
  return response.json();
}

export async function getCondOff() {
  const response = await fetch(`${base}/cond-off/secret`);
  return response.json();
}

export async function getCondEnv(token: string) {
  const response = await fetch(`${base}/cond-env/secret`, {
    headers: { "x-token": token },
  });
  if (response.status === 401) {
    return null;
  }
  return response.json();
}

export async function getErrAfterEarly(fail: string) {
  const response = await fetch(`${base}/err/after-early?fail=${fail}`);
  if (response.status === 503) {
    return null;
  }
  return response.json();
}

export async function getErrWithLate(fail: string) {
  const response = await fetch(`${base}/err/with-late?fail=${fail}`);
  if (response.status === 503) {
    return null;
  }
  return response.json();
}

export async function getErrAfterLate(fail: string) {
  const response = await fetch(`${base}/err/after-late?fail=${fail}`);
  if (response.status === 500) {
    return null;
  }
  return response.json();
}

export async function getParamItem(id: string) {
  const response = await fetch(`${base}/param/items/${id}`);
  if (response.status === 403) {
    return null;
  }
  return response.json();
}

export async function getLocalsBefore(member: string) {
  const response = await fetch(`${base}/locals/before-writer`, {
    headers: { "x-member": member },
  });
  if (response.status === 401) {
    return null;
  }
  return response.json();
}

export async function getLocalsAfter(member: string) {
  const response = await fetch(`${base}/locals/after-writer`, {
    headers: { "x-member": member },
  });
  if (response.status === 401) {
    return null;
  }
  return response.json();
}

export async function getTwice() {
  const response = await fetch(`${base}/twice`);
  return response.json();
}

export async function getTwiceNext(fallthrough: string) {
  const response = await fetch(`${base}/twice-next?fallthrough=${fallthrough}`);
  if (response.status === 202) {
    return "second";
  }
  return response.json();
}
