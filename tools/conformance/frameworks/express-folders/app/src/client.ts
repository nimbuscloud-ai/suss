export async function getTree(id: string) {
  const response = await fetch(`/named/trees/${id}`);
  if (response.status === 404) {
    return null;
  }
  return response.json();
}

export async function listPonds() {
  const response = await fetch("/named/ponds");
  return response.json();
}

export async function addBench() {
  const response = await fetch("/benches", { method: "POST" });
  return response.json();
}

export async function listBins() {
  const response = await fetch("/bins");
  return response.json();
}

export async function listPaths() {
  const response = await fetch("/areas/paths");
  return response.json();
}

export async function listGates() {
  const response = await fetch("/areas/north/gates");
  return response.json();
}

export async function listFountains() {
  const response = await fetch("/fountains");
  return response.json();
}

export async function listSigns() {
  const response = await fetch("/signs");
  return response.json();
}

export async function listLamps() {
  const response = await fetch("/lights/lamps");
  return response.json();
}

export async function listKiosks() {
  const response = await fetch("/kiosks");
  return response.json();
}
