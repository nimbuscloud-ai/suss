const base = process.env.SHOP_URL ?? "http://localhost:3000";

export async function getBeforeNext() {
  const response = await fetch(`${base}/statuses/before-next`);
  if (response.status === 202) {
    return null;
  }
  return response.json();
}

export async function getNewResponse() {
  const response = await fetch(`${base}/statuses/new-response`);
  if (response.status === 418) {
    return response.text();
  }
  return null;
}

export async function getSubclass() {
  const response = await fetch(`${base}/raised/subclass`);
  if (response.status === 410) {
    return null;
  }
  return response.json();
}

export async function getTable(kind: string) {
  const response = await fetch(`${base}/raised/table?kind=${kind}`);
  if (response.status === 409 || response.status === 410) {
    return null;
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

export async function getRejected(id: string) {
  const response = await fetch(`${base}/raised/rejected?id=${id}`);
  if (response.status === 404) {
    return null;
  }
  return response.json();
}

export async function getLastSet() {
  const response = await fetch(`${base}/last-set/conflict`);
  if (response.status === 502) {
    return null;
  }
  return response.json();
}

export async function getOther() {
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

export async function getWrites() {
  const response = await fetch(`${base}/writes/order`);
  if (response.status === 422) {
    return null;
  }
  return response.json();
}

export async function getGuarded() {
  const response = await fetch(`${base}/guarded/order`);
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

export async function getReplaced() {
  const response = await fetch(`${base}/statuses/replaced`);
  if (response.status === 201) {
    return response.json();
  }
  return null;
}

export async function getTooLate() {
  const response = await fetch(`${base}/statuses/too-late`);
  return response.json();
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

export async function getNotFound() {
  const response = await fetch(`${base}/statuses/not-found`);
  if (response.status === 404) {
    return null;
  }
  return response.json();
}

export async function getHttp() {
  const response = await fetch(`${base}/raised/http`);
  if (response.status === 404) {
    return null;
  }
  return response.json();
}

export async function getOwnStatus() {
  const response = await fetch(`${base}/raised/own-status`);
  if (response.status === 500) {
    return null;
  }
  return response.json();
}

export async function getNotRaised() {
  const response = await fetch(`${base}/raised/not-raised`);
  return response.json();
}

export async function getConflict() {
  const response = await fetch(`${base}/passes-on/conflict`);
  if (response.status === 409) {
    return null;
  }
  return response.json();
}

export async function getReadsPlain() {
  const response = await fetch(`${base}/reads/plain`);
  if (response.status === 502) {
    return null;
  }
  return response.json();
}
