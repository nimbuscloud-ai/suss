const orders = [{ id: "1", product: "Lamp" }];

export async function allOrders() {
  return orders;
}

export async function findOrder(id: string) {
  return orders.find((order) => order.id === id);
}
