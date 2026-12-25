const base = process.env.SHOP_URL ?? "http://localhost:3000";

export async function getFromConstructor() {
  const response = await fetch(`${base}/raised/constructor`);
  if (response.status === 429) {
    return null;
  }
  return response.json();
}

export async function getReturned() {
  const response = await fetch(`${base}/raised/returned`);
  return response.json();
}

export async function getFromTable(kind: string) {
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

export async function getLedger() {
  const response = await fetch(`${base}/raised/ledger`);
  if (response.status === 503) {
    return null;
  }
  return response.json();
}

export async function getBaseLast() {
  const response = await fetch(`${base}/two-filters/base-last`);
  if (response.status === 409) {
    return null;
  }
  return response.json();
}

export async function getSubclassLast() {
  const response = await fetch(`${base}/two-filters/subclass-last`);
  if (response.status === 410) {
    return null;
  }
  return response.json();
}

export async function getOther() {
  const response = await fetch(`${base}/two-filters/other`);
  if (response.status === 404) {
    return null;
  }
  return response.json();
}

export async function getOwnFilter() {
  const response = await fetch(`${base}/two-levels/own-filter`);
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

export async function getGuarded() {
  const response = await fetch(`${base}/guarded/order`);
  if (response.status === 401) {
    return null;
  }
  return response.json();
}

export async function getSubclass() {
  const response = await fetch(`${base}/raised/subclass`);
  if (response.status === 404) {
    return null;
  }
  return response.json();
}

export async function getPlain() {
  const response = await fetch(`${base}/raised/plain`);
  if (response.status === 500) {
    return null;
  }
  return response.json();
}

export async function getNotRaised() {
  const response = await fetch(`${base}/raised/not-raised`);
  return response.json();
}

export async function getClassFilter() {
  const response = await fetch(`${base}/two-levels/class-filter`);
  if (response.status === 410) {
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

export async function getBeforeRaise() {
  const response = await fetch(`${base}/changes/before-raise`);
  if (response.status === 409) {
    return null;
  }
  return response.json();
}

export async function getInFilter() {
  const response = await fetch(`${base}/changes/in-filter`);
  if (response.status === 422) {
    return null;
  }
  return response.json();
}

export async function getRaisedAgain() {
  const response = await fetch(`${base}/changes/raised-again`);
  if (response.status === 500) {
    return null;
  }
  return response.json();
}
