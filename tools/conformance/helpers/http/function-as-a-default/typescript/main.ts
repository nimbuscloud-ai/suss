const BASE = "http://127.0.0.1:18765";

function plain(path: string) {
  return fetch(`${BASE}${path}`);
}

function prefixed(path: string) {
  return fetch(`${BASE}/v2${path}`);
}

function withDefault(
  path: string,
  fn: (value: string) => Promise<Response> = plain,
) {
  return fn(path);
}

export function orders() {
  return withDefault("/orders");
}

export function users() {
  return withDefault("/users", prefixed);
}
