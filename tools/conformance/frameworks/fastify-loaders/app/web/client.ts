export async function health() {
  const response = await fetch("/health");
  const body = await response.json();
  return body.open;
}

export async function eastRoom() {
  const response = await fetch("/rooms/east");
  const body = await response.json();
  return body.paintings;
}

export async function restore() {
  const response = await fetch("/jobs/restore", { method: "POST" });
  const body = await response.json();
  return body.queued;
}

export async function plan() {
  const response = await fetch("/plans/east.txt");
  return response.text();
}

export async function eastRoomBefore() {
  const response = await fetch("/v1/east");
  const body = await response.json();
  return body.paintings;
}

export async function ticketPrice() {
  const response = await fetch("/tickets/price");
  const body = await response.json();
  return body.price;
}

// No route has this path, and nothing above can add one there.
export async function tours() {
  const response = await fetch("/tours");
  return response.json();
}
