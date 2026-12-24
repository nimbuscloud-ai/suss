const BASE = "http://127.0.0.1:18765";

function request(method: string, path: string) {
  return fetch(`${BASE}${path}`, { method });
}

export function createOrder() {
  return request("POST", "/orders");
}

export function deleteOrder() {
  return request("DELETE", "/orders/1");
}
