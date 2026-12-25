const BASE = "http://127.0.0.1:18765";

const client = { get: (path: string) => fetch(`${BASE}${path}`) };

function getRequests(api: typeof client) {
  return {
    load(path: string) {
      return api.get(path);
    },
  };
}

const requests = getRequests(client);

export function orders() {
  return requests.load("/orders");
}

export function users() {
  return requests.load("/users");
}
