const base = process.env.SHOP_URL ?? "http://localhost:3000";

export async function getRaisedPlain() {
  const response = await fetch(`${base}/raised/plain`);
  if (response.status === 500) {
    return null;
  }
  return response.json();
}

export async function getOwnStatus() {
  const response = await fetch(`${base}/raised/own-status`);
  if (response.status === 404) {
    return null;
  }
  return response.json();
}

export async function getStatusBefore() {
  const response = await fetch(`${base}/raised/status-before`);
  if (response.status === 400) {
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

export async function getArgument() {
  const response = await fetch(`${base}/raised/argument`);
  if (response.status === 410) {
    return null;
  }
  return response.json();
}

export async function getSent() {
  const response = await fetch(`${base}/raised/sent`);
  if (response.status === 410) {
    return null;
  }
  return response.json();
}

export async function getLibrary() {
  const response = await fetch(`${base}/raised/library`);
  if (response.status === 409) {
    return null;
  }
  return response.json();
}

export async function getLibraryReply() {
  const response = await fetch(`${base}/raised/library-reply`);
  if (response.status === 404) {
    return null;
  }
  return response.json();
}

export async function getNotFound() {
  const response = await fetch(`${base}/raised/not-found`);
  if (response.status === 404) {
    return null;
  }
  return response.json();
}

export async function getOwnNotFound() {
  const response = await fetch(`${base}/own-not-found/not-found`);
  if (response.status === 410) {
    return null;
  }
  return response.json();
}

export async function getOuterHttp() {
  const response = await fetch(`${base}/outer/http`);
  if (response.status === 404) {
    return null;
  }
  return response.json();
}

export async function getOuterPlain() {
  const response = await fetch(`${base}/outer/plain`);
  if (response.status === 503) {
    return null;
  }
  return response.json();
}

export async function getRouteHandler() {
  const response = await fetch(`${base}/outer/route-handler`);
  if (response.status === 418) {
    return null;
  }
  return response.json();
}

export async function getInnerConflict() {
  const response = await fetch(`${base}/outer/inner/conflict`);
  if (response.status === 409) {
    return null;
  }
  return response.json();
}

export async function getInnerOther() {
  const response = await fetch(`${base}/outer/inner/other`);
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

export async function getGuarded(token: string) {
  const response = await fetch(`${base}/guarded/order`, {
    headers: { "x-token": token },
  });
  if (response.status === 401) {
    return null;
  }
  return response.json();
}

export async function getHook() {
  const response = await fetch(`${base}/statuses/hook`);
  if (response.status === 202) {
    return response.json();
  }
  return null;
}

export async function getRedirect() {
  const response = await fetch(`${base}/statuses/redirect`, {
    redirect: "manual",
  });
  if (response.status === 301) {
    return response.headers.get("location");
  }
  return null;
}

export async function getRedirectPlain() {
  const response = await fetch(`${base}/statuses/redirect-plain`, {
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

export async function getHeader() {
  const response = await fetch(`${base}/statuses/header`);
  if (response.status === 201) {
    return response.json();
  }
  return null;
}

export async function getLateCreated() {
  const response = await fetch(`${base}/late-every/created`);
  if (response.status === 202) {
    return response.json();
  }
  return null;
}

export async function getLateEveryError() {
  const response = await fetch(`${base}/late-every/error`);
  if (response.status === 202) {
    return response.json();
  }
  return null;
}

export async function getLateObject() {
  const response = await fetch(`${base}/late-body/object`);
  if (response.status === 203) {
    return response.json();
  }
  return null;
}

export async function getLateText() {
  const response = await fetch(`${base}/late-body/text`);
  return response.text();
}

export async function getLateError() {
  const response = await fetch(`${base}/late-error/order`);
  if (response.status === 409) {
    return null;
  }
  return response.json();
}
