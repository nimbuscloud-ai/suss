const base = process.env.ORDER_URL ?? "http://localhost:3000";

export async function getReassignKept() {
  const response = await fetch(`${base}/reassign/kept`);
  return response.json();
}

export async function getIfKeptBase() {
  const response = await fetch(`${base}/if-kept/base`);
  return response.json();
}

export async function getIfReplacedAlt() {
  const response = await fetch(`${base}/if-replaced/alt`);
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

export async function getHookAfter(token: string) {
  const response = await fetch(`${base}/hook-after/item`, {
    headers: { "x-token": token },
  });
  if (response.status === 401) {
    return null;
  }
  return response.json();
}

export async function getHookOrder(token: string, role: string) {
  const response = await fetch(`${base}/hook-order/item`, {
    headers: { "x-token": token, "x-role": role },
  });
  if (response.status === 401 || response.status === 403) {
    return null;
  }
  return response.json();
}

export async function getHookWriterOk(member: string) {
  const response = await fetch(`${base}/hook-writer-ok/item`, {
    headers: { "x-member": member },
  });
  if (response.status === 401) {
    return null;
  }
  return response.json();
}

export async function getHookWriterReversed(member: string) {
  const response = await fetch(`${base}/hook-writer-reversed/item`, {
    headers: { "x-member": member },
  });
  if (response.status === 401) {
    return null;
  }
  return response.json();
}

export async function getScopedParent(token: string) {
  const response = await fetch(`${base}/scoped/parent-item`, {
    headers: { "x-token": token },
  });
  if (response.status === 401) {
    return null;
  }
  return response.json();
}

export async function getScopedChild(token: string) {
  const response = await fetch(`${base}/scoped/child/item`, {
    headers: { "x-token": token },
  });
  if (response.status === 401) {
    return null;
  }
  return response.json();
}

export async function getScopedChildExtra(token: string, role: string) {
  const response = await fetch(`${base}/scoped/child-extra/item`, {
    headers: { "x-token": token, "x-role": role },
  });
  if (response.status === 401 || response.status === 403) {
    return null;
  }
  return response.json();
}

export async function getUnwrappedBefore(role: string) {
  const response = await fetch(`${base}/unwrapped/before`, {
    headers: { "x-role": role },
  });
  if (response.status === 403) {
    return null;
  }
  return response.json();
}

export async function getUnwrappedAfter(role: string) {
  const response = await fetch(`${base}/unwrapped/after`, {
    headers: { "x-role": role },
  });
  if (response.status === 403) {
    return null;
  }
  return response.json();
}

export async function getCrossEarly(token: string) {
  const response = await fetch(`${base}/cross-file/early`, {
    headers: { "x-token": token },
  });
  if (response.status === 401) {
    return null;
  }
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

export async function getErrBefore(fail: string) {
  const response = await fetch(`${base}/err-before/item?fail=${fail}`);
  if (response.status === 502) {
    return null;
  }
  return response.json();
}

export async function getErrAfter(fail: string) {
  const response = await fetch(`${base}/err-after/item?fail=${fail}`);
  if (response.status === 503) {
    return null;
  }
  return response.json();
}

export async function getErrOverride(fail: string) {
  const response = await fetch(`${base}/err-override/item?fail=${fail}`);
  if (response.status === 503) {
    return null;
  }
  return response.json();
}

export async function getErrNestedParent(fail: string) {
  const response = await fetch(`${base}/err-nested/parent-item?fail=${fail}`);
  if (response.status === 502) {
    return null;
  }
  return response.json();
}

export async function getErrNestedChild(fail: string) {
  const response = await fetch(`${base}/err-nested/child/item?fail=${fail}`);
  if (response.status === 503) {
    return null;
  }
  return response.json();
}
