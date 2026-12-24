const BASE = "http://127.0.0.1:18765";

function sendGet(path: string) {
  return fetch(`${BASE}${path}`);
}

function apiGet(path: string) {
  return sendGet(`/api${path}`);
}

export function orders() {
  return apiGet("/orders");
}

export function users() {
  return apiGet("/users");
}
