const BASE = "http://127.0.0.1:18765";

interface Options<Payload> {
  method: string;
  path: (payload: Payload) => string;
}

const createMutation =
  <Payload>({ path, ...options }: Options<Payload>) =>
  (payload: Payload) =>
    fetch(`${BASE}${path(payload)}`, options);

const useAddOrder = createMutation<void>({
  method: "POST",
  path: () => "/orders",
});

const useRemoveOrder = createMutation<number>({
  method: "DELETE",
  path: (id) => `/orders/${id}`,
});

export function createOrder() {
  return useAddOrder();
}

export function deleteOrder() {
  return useRemoveOrder(1);
}
