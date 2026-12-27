interface Options {
  endpoint: string;
  method?: string;
  headers?: Record<string, string>;
}

class ApiClient {
  host: string;

  constructor({ host }: { host: string }) {
    this.host = host;
  }

  load(options: Options) {
    return this.request({ ...options, method: "GET" });
  }

  remove(options: Options) {
    return this.request({ ...options, method: "DELETE" });
  }

  request({ endpoint, ...rest }: Options) {
    return fetch(this.getUrl({ endpoint }), rest);
  }

  getUrl({ endpoint }: { endpoint: string }) {
    return `${this.host}${endpoint}`;
  }
}

let instance: ApiClient | undefined;

function getInstance() {
  if (!instance) {
    throw new Error("Call client.configure() first");
  }
  return instance;
}

const client = {
  configure(config: { host: string }) {
    instance = new ApiClient(config);
  },
  load: (options: Options) => getInstance().load(options),
  remove: (options: Options) => getInstance().remove(options),
};

client.configure({ host: "http://127.0.0.1:18765" });

export function orders() {
  return client.load({ endpoint: "/orders" });
}

export function deleteOrder() {
  return client.remove({ endpoint: "/orders/1" });
}
