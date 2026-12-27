async function breadName(name) {
  const response = await fetch(`/breads/${name}`);
  const body = await response.json();
  if (response.status === 404) {
    throw new Error(body.error);
  }

  return body.name;
}

async function listCakes() {
  const response = await fetch("/cakes");
  const body = await response.json();
  return body.cakes;
}

async function listOvens() {
  const response = await fetch("/ovens");
  if (response.status === 401) {
    return null;
  }

  const body = await response.json();
  return body.ovens;
}

async function listPies() {
  const response = await fetch("/pies");
  const body = await response.json();
  return body.pies;
}

async function listTarts() {
  const response = await fetch("/tarts");
  const body = await response.json();
  return body.tarts;
}

async function orderBuns(count) {
  const response = await fetch("/buns", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ count }),
  });
  const body = await response.json();
  if (response.status === 400) {
    throw new Error(body.error);
  }

  return body.count;
}

async function placeOrder(item) {
  const response = await fetch("/orders", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ item }),
  });
  const body = await response.json();
  if (response.status === 400) {
    throw new Error(body.error);
  }

  return body.item;
}

async function cancelDelivery(id) {
  const response = await fetch(`/deliveries/${id}`, { method: "DELETE" });
  return response.status === 204;
}
