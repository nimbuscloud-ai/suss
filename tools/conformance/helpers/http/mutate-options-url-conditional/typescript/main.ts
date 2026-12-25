const BASE = "http://127.0.0.1:18765";

function request(options: { method: string; url: string }) {
  options.url = `/api/v3${options.url}`;
  return fetch(`${BASE}${options.url}`, { method: options.method });
}

export function loadItem(flag: boolean) {
  let method = "GET";
  let url = "/orders";
  if (flag) {
    method = "POST";
    url = "/admin/orders";
  }
  return request({ method, url });
}
