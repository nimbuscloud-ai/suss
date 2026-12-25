const BASE = "http://127.0.0.1:18765";

function request(options: { url: string; method?: string }) {
  options.url = `/api/v3${options.url}`;
  return fetch(`${BASE}${options.url}`, { method: options.method ?? "GET" });
}

export function orders() {
  return request({ url: "/orders" });
}

export function users() {
  return request({ url: "/users" });
}
