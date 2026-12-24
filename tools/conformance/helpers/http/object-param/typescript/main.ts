const BASE = "http://127.0.0.1:18765";

function load(opts: { path: string }) {
  return fetch(`${BASE}${opts.path}`);
}

export function orders() {
  return load({ path: "/orders" });
}

export function users() {
  return load({ path: "/users" });
}
