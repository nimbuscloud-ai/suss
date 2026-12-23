export async function isOnAir() {
  const response = await fetch("/");
  return response.text();
}

export async function countRequests() {
  const response = await fetch("/requests");
  const body = await response.json();
  return body.waiting;
}

export async function addRequest() {
  const response = await fetch("/requests", { method: "POST" });
  return response.status === 201;
}

export async function clearRequests() {
  const response = await fetch("/requests", { method: "DELETE" });
  return response.status === 204;
}

export async function setVolume() {
  const response = await fetch("/volume", { method: "PUT" });
  const body = await response.json();
  return body.level;
}

export async function changeVolume() {
  const response = await fetch("/volume", { method: "PATCH" });
  const body = await response.json();
  return body.level;
}

export async function ping() {
  const response = await fetch("/ping");
  const body = await response.json();
  return body.method;
}

export async function listen() {
  const response = await fetch("/listen");
  return response.url;
}

export async function loadAccount() {
  const response = await fetch("/account");
  const body = await response.json();
  if (!response.ok) {
    throw new Error(body.error);
  }

  return body.user;
}

export async function countGuests() {
  const response = await fetch("/studio/guests");
  if (response.status === 401) {
    return null;
  }

  const body = await response.json();
  return body.guests;
}

export async function loadNotes() {
  const response = await fetch("/members/notes");
  if (response.status === 401) {
    return [];
  }

  const body = await response.json();
  return body.notes;
}

export async function loadSchedule(day: string) {
  const response = await fetch(`/schedule?day=${day}`);
  const body = await response.json();
  if (!response.ok) {
    throw new Error(body.error);
  }

  return body.day;
}

export async function openArchive() {
  const response = await fetch("/archive");
  if (response.status === 410) {
    return null;
  }

  return response.status;
}

export async function loadForecast() {
  const response = await fetch("/forecast");
  if (response.status === 500) {
    const failure = await response.json();
    throw new Error(failure.error);
  }

  return response.status;
}

export async function loadVersion() {
  const response = await fetch("/api/version");
  const body = await response.json();
  return body.version;
}
