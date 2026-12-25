const BASE = "http://127.0.0.1:18765";

function request(path: string) {
  return fetch(`${BASE}${path}`);
}

const load = request;

export function orders() {
  return load("/orders");
}

export function users() {
  return load("/users");
}
