class ApiClient {
  private readonly baseUrl: string;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  load(path: string) {
    return fetch(`${this.baseUrl}${path}`);
  }
}

const client = new ApiClient("http://127.0.0.1:18765/v1");

export function orders() {
  return client.load("/orders");
}

export function users() {
  return client.load("/users");
}
