const BASE = "http://127.0.0.1:18765";

async function safe(send: typeof fetch, path: string) {
  try {
    return await send(`${BASE}${path}`);
  } catch {
    return null;
  }
}

export function health() {
  return fetch(`${BASE}/health`);
}

export function orders() {
  return safe(fetch, "/orders");
}

export function users() {
  return safe(fetch, "/users");
}
