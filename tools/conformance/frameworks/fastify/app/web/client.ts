export async function isRunning() {
  const response = await fetch("/health");
  const body = await response.json();
  return body.ok;
}

export async function firstSailing() {
  const response = await fetch("/timetable");
  const body = await response.json();
  return body.first;
}

export async function saveNotice(text: string) {
  const response = await fetch("/notice", {
    method: "PUT",
    body: JSON.stringify({ text }),
  });
  const body = await response.json();
  return body.saved;
}

export async function editNotice(text: string) {
  const response = await fetch("/notice", {
    method: "PATCH",
    body: JSON.stringify({ text }),
  });
  const body = await response.json();
  return body.saved;
}

export async function fare(zone: number) {
  const response = await fetch(`/fares?zone=${zone}`);
  const body = await response.json();
  if (response.status === 400) {
    throw new Error(body.error);
  }

  return body.price;
}

export async function forecast() {
  const response = await fetch("/forecast");
  if (response.status === 500) {
    return null;
  }

  return response.text();
}

export async function chart(name: string) {
  const response = await fetch(`/charts/${name}`);
  return response.text();
}

export async function pier() {
  const response = await fetch("/pier");
  return response.url;
}

export async function highTide() {
  const response = await fetch("/tides");
  const body = await response.json();
  return body.high;
}

export async function listSailings() {
  const response = await fetch("/sailings");
  const body = await response.json();
  return body.sailings;
}

export async function sailingTime(id: string) {
  const response = await fetch(`/sailings/${id}`);
  const body = await response.json();
  if (!response.ok) {
    throw new Error(body.error);
  }

  return body.leaves;
}

export async function addSailing(leaves: string) {
  const response = await fetch("/sailings", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ leaves }),
  });
  const body = await response.json();
  if (response.status === 401 || response.status === 400) {
    throw new Error(body.error);
  }

  return body.id;
}

export async function cancelSailing(id: string) {
  const response = await fetch(`/sailings/${id}`, { method: "DELETE" });
  if (response.status === 409) {
    throw new Error("People have booked this sailing");
  }

  return response.status === 204;
}

export async function listCrew() {
  const response = await fetch("/crew");
  if (response.status === 403) {
    return [];
  }

  const body = await response.json();
  return body.crew;
}

export async function crewRole(name: string) {
  const response = await fetch(`/crew/${name}`);
  if (response.status === 403 || response.status === 404) {
    return null;
  }

  const body = await response.json();
  return body.role;
}
