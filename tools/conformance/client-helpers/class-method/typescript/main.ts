const BASE = "http://127.0.0.1:18765";

class ApiClient {
  load(path: string) {
    return fetch(`${BASE}${path}`);
  }
}

const client = new ApiClient();

export function orders() {
  return client.load("/orders");
}

export function users() {
  return client.load("/users");
}
