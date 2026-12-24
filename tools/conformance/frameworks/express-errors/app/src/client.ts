const base = process.env.SHOP_URL ?? "http://localhost:3000";

export async function getBeforeNext() {
  const response = await fetch(`${base}/statuses/before-next`);
  if (response.status === 202) {
    return null;
  }
  return response.json();
}

export async function getReplaced() {
  const response = await fetch(`${base}/statuses/replaced`);
  if (response.status === 201) {
    return response.json();
  }
  return null;
}

export async function getRedirect() {
  const response = await fetch(`${base}/statuses/redirect`, {
    redirect: "manual",
  });
  if (response.status === 302) {
    return response.headers.get("location");
  }
  return null;
}

export async function getRedirectCode() {
  const response = await fetch(`${base}/statuses/redirect-code`, {
    redirect: "manual",
  });
  if (response.status === 303) {
    return response.headers.get("location");
  }
  return null;
}

export async function getPassedOnError() {
  const response = await fetch(`${base}/passed-on/error`);
  if (response.status === 500) {
    return null;
  }
  return response.json();
}

export async function getPassedOnOwnStatus() {
  const response = await fetch(`${base}/passed-on/own-status`);
  if (response.status === 404) {
    return null;
  }
  return response.json();
}

export async function getCaught(id: string) {
  const response = await fetch(`${base}/passed-on/caught?id=${id}`);
  if (response.status === 404) {
    return null;
  }
  return response.json();
}

export async function getHelper(id: string) {
  const response = await fetch(`${base}/passed-on/helper?id=${id}`);
  if (response.status === 404) {
    return null;
  }
  return response.json();
}

export async function getCallback(id: string) {
  const response = await fetch(`${base}/passed-on/callback?id=${id}`);
  if (response.status === 404) {
    return null;
  }
  return response.json();
}

export async function getAfterResponse() {
  const response = await fetch(`${base}/passed-on/after-response`);
  if (response.status === 400) {
    return null;
  }
  return response.json();
}

export async function getNoError() {
  const response = await fetch(`${base}/passed-on/no-error`);
  return response.json();
}

export async function getPackage() {
  const response = await fetch(`${base}/raised/package`);
  if (response.status === 404) {
    return null;
  }
  return response.json();
}

export async function getChanged() {
  const response = await fetch(`${base}/raised/changed`);
  if (response.status === 409) {
    return null;
  }
  return response.json();
}

export async function getNotRaised() {
  const response = await fetch(`${base}/raised/not-raised`);
  return response.json();
}

export async function getTable(kind: string) {
  const response = await fetch(`${base}/raised/table?kind=${kind}`);
  if (response.status === 404) {
    return null;
  }
  if (response.status === 410) {
    return undefined;
  }
  return response.json();
}

export async function getArgument() {
  const response = await fetch(`${base}/raised/argument`);
  if (response.status === 410) {
    return null;
  }
  return response.json();
}

export async function getUnknown() {
  const response = await fetch(`${base}/raised/unknown`);
  if (response.status === 410) {
    return null;
  }
  return response.json();
}

export async function getRejected(id: string) {
  const response = await fetch(`${base}/raised/rejected?id=${id}`);
  if (!response.ok) {
    return null;
  }
  return response.json();
}

export async function getBaseFirst() {
  const response = await fetch(`${base}/base-first/sold-out`);
  if (response.status === 409) {
    return null;
  }
  return response.json();
}

export async function getSubclassFirstSoldOut() {
  const response = await fetch(`${base}/subclass-first/sold-out`);
  if (response.status === 410) {
    return null;
  }
  return response.json();
}

export async function getSubclassFirstConflict() {
  const response = await fetch(`${base}/subclass-first/conflict`);
  if (response.status === 409) {
    return null;
  }
  return response.json();
}

export async function getPassesOn() {
  const response = await fetch(`${base}/passes-on/other`);
  if (response.status === 404) {
    return null;
  }
  return response.json();
}

export async function getAgain() {
  const response = await fetch(`${base}/again/order`);
  if (response.status === 503) {
    return null;
  }
  return response.json();
}

export async function getReadsHttp() {
  const response = await fetch(`${base}/reads/http`);
  if (response.status === 404) {
    return null;
  }
  return response.json();
}

export async function getReadsPlain() {
  const response = await fetch(`${base}/reads/plain`);
  if (response.status === 500) {
    return null;
  }
  return response.json();
}

export async function getWrites() {
  const response = await fetch(`${base}/writes/order`);
  if (response.status === 422) {
    return null;
  }
  return response.json();
}

export async function getGuarded(token: string) {
  const response = await fetch(`${base}/guarded/order`, {
    headers: { "x-token": token },
  });
  if (response.status === 401) {
    return null;
  }
  return response.json();
}

export async function getShop() {
  const response = await fetch(`${base}/shop/order`);
  if (response.status === 502) {
    return null;
  }
  return response.json();
}

export async function getStock() {
  const response = await fetch(`${base}/stock/order`);
  if (response.status === 500) {
    return null;
  }
  return response.json();
}
