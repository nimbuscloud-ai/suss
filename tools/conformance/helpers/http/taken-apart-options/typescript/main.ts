const BASE = "http://127.0.0.1:18765";

function request({ method, path }: { method: string; path: string }) {
  return fetch(`${BASE}${path}`, { method });
}

export function createOrder() {
  return request({ method: "POST", path: "/orders" });
}

export function deleteOrder() {
  return request({ method: "DELETE", path: "/orders/1" });
}
