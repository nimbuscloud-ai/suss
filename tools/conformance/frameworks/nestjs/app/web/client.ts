export async function museumName() {
  const response = await fetch("/api");
  const body = await response.json();
  return body.name;
}

export async function listExhibits() {
  const response = await fetch("/api/exhibits");
  return response.json();
}

export async function openFeatured() {
  const response = await fetch("/api/exhibits/featured");
  return response.url;
}

export async function openArchive() {
  const response = await fetch("/api/exhibits/archive");
  if (response.status === 410) {
    return null;
  }

  return response.status;
}

export async function openStorage() {
  const response = await fetch("/api/exhibits/storage");
  if (response.status === 451) {
    const refusal = await response.json();
    throw new Error(refusal.reason);
  }

  return response.status;
}

export async function queueLength() {
  const response = await fetch("/api/exhibits/queue");
  const body = await response.json();
  return body.waiting;
}

export async function loadExhibit(id: string) {
  const response = await fetch(`/api/exhibits/${id}`);
  if (response.status === 400 || response.status === 404) {
    return null;
  }

  const exhibit = await response.json();
  return exhibit.name;
}

export async function addExhibit(name: string) {
  const response = await fetch("/api/exhibits", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name }),
  });
  if (response.status === 400) {
    throw new Error("The exhibit needs a name");
  }

  const exhibit = await response.json();
  return exhibit.id;
}

export async function renameExhibit(id: string) {
  const response = await fetch(`/api/exhibits/${id}`, {
    method: "PUT",
    headers: { authorization: "curator" },
  });
  if (response.status === 401 || response.status === 403) {
    throw new Error("Only a curator can do this");
  }

  const exhibit = await response.json();
  return exhibit.id;
}

export async function removeExhibit(id: string) {
  const response = await fetch(`/api/exhibits/${id}`, { method: "DELETE" });
  return response.status === 204;
}

export async function ticketPrice() {
  const response = await fetch("/api/v2/tickets");
  const prices = await response.json();
  return prices.adult;
}

export async function listTours() {
  const response = await fetch("/api/tours");
  if (response.status === 503) {
    return [];
  }

  const body = await response.json();
  return body.tours;
}

export async function countTours() {
  const response = await fetch("/api/tours/count");
  if (response.status === 503) {
    return 0;
  }

  const body = await response.json();
  return body.count;
}
