async function shopName() {
  const response = await fetch("/");
  const body = await response.json();
  return body.name;
}

async function tillTotal() {
  const response = await fetch("/till");
  if (response.status === 401) {
    return null;
  }

  const till = await response.json();
  return till.total;
}

async function priceList(month) {
  const response = await fetch(`/price-lists/${month}`);
  if (response.status === 500) {
    return null;
  }

  const list = await response.json();
  return list.text;
}

async function listPlants() {
  const response = await fetch("/plants");
  const body = await response.json();
  return body.plants;
}

async function plantName(id) {
  const response = await fetch(`/plants/${id}`);
  const body = await response.json();
  if (!response.ok) {
    throw new Error(body.error);
  }

  return body.name;
}

async function removePlant(id) {
  const response = await fetch(`/plants/${id}`, { method: "DELETE" });
  if (response.status === 401) {
    throw new Error("Staff only");
  }

  return response.status === 204;
}

async function listSeeds() {
  const response = await fetch("/seeds");
  const body = await response.json();
  return body.seeds;
}

async function addSeed(name) {
  const response = await fetch("/seeds", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name }),
  });
  const body = await response.json();
  if (response.status === 400) {
    throw new Error(body.error);
  }

  return body.name;
}

module.exports = {
  shopName,
  tillTotal,
  priceList,
  listPlants,
  plantName,
  removePlant,
  listSeeds,
  addSeed,
};
