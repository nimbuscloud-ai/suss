export async function loadSession() {
  const response = await fetch("/api/session");
  if (response.status === 404) {
    return null;
  }

  const body = await response.json();
  return body.session;
}

export async function openHelp() {
  const response = await fetch("/api/help");
  return response.url;
}

export async function openLatest() {
  const response = await fetch("/api/latest");
  return response.url;
}

export async function openMoved() {
  const response = await fetch("/api/moved");
  return response.url;
}

export async function loadManual() {
  const response = await fetch("/api/manuals/lamp/wiring");
  const manual = await response.json();
  return manual.page;
}

export async function loadForecast() {
  const response = await fetch("/api/forecast");
  if (response.status === 500) {
    return null;
  }

  return response.json();
}

export async function loadCart() {
  const response = await fetch("/api/cart");
  const cart = await response.json();
  return cart.lines;
}

export async function isOpen() {
  const response = await fetch("/api/status");
  const status = await response.json();
  return status.open;
}

export async function loadName() {
  const response = await fetch("/api/profile");
  const profile = await response.json();
  return profile.name;
}

export async function createProfile() {
  const response = await fetch("/api/profile", { method: "POST" });
  const profile = await response.json();
  return profile.created;
}

export async function loadStars(product: string) {
  const response = await fetch(`/api/reviews/${product}`);
  const review = await response.json();
  return review.stars;
}

export async function addReview(product: string) {
  const response = await fetch(`/api/reviews/${product}`, { method: "POST" });
  return response.status === 201;
}

export async function sendMessage(message: string) {
  const response = await fetch("/api/contact", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ message }),
  });
  if (response.status === 500) {
    const failure = await response.json();
    throw new Error(failure.error);
  }

  return response.url;
}
