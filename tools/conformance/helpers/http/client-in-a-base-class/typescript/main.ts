import axios, { type AxiosInstance } from "axios";

const routes = {
  orders: "/orders",
  orderId: (id: number) => `/orders/${id}`,
};

async function safe(send: (url: string) => Promise<unknown>, url: string) {
  try {
    return await send(url);
  } catch {
    return null;
  }
}

function getRequests(client: AxiosInstance) {
  return {
    load(url: string) {
      return client.get(url);
    },
    remove(url: string) {
      return safe(client.delete, url);
    },
  };
}

abstract class BaseApi {
  requests: ReturnType<typeof getRequests>;

  constructor(requests: ReturnType<typeof getRequests>) {
    this.requests = requests;
  }
}

class OrdersApi extends BaseApi {
  orders() {
    return this.requests.load(routes.orders);
  }

  deleteOrder(id: number) {
    return this.requests.remove(routes.orderId(id));
  }
}

const api = new OrdersApi(
  getRequests(axios.create({ baseURL: "http://127.0.0.1:18765" })),
);

export function orders() {
  return api.orders();
}

export function deleteOrder() {
  return api.deleteOrder(1);
}
