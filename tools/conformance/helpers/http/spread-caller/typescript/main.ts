const BASE = "http://127.0.0.1:18765";

function load(path: string) {
  return fetch(`${BASE}${path}`);
}

export function orders() {
  return load("/orders");
}

export function users() {
  const args: [string] = ["/users"];
  return load(...args);
}
