const base = process.env.LIBRARY_URL ?? "http://localhost:3000";

export async function isUp() {
  const response = await fetch(`${base}/health`);
  return response.ok;
}

export async function listShelves() {
  const response = await fetch(`${base}/shelves`);
  const body = await response.json();
  return body.shelves;
}

export async function addShelf(name: string) {
  const response = await fetch(`${base}/shelves`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name }),
  });
  if (response.status === 400) {
    const failure = await response.json();
    throw new Error(failure.error);
  }

  const shelf = await response.json();
  return shelf.name;
}

export async function echo() {
  const response = await fetch(`${base}/echo`, { method: "PUT" });
  const body = await response.json();
  return body.method;
}

export async function openCatalogue() {
  const response = await fetch(`${base}/catalogue`);
  return response.url;
}

export async function loadAccount(card: string) {
  const response = await fetch(`${base}/account`, {
    headers: { authorization: card },
  });
  if (response.status === 401) {
    return null;
  }

  const account = await response.json();
  return account.member;
}

export async function placeHold(book: string) {
  const response = await fetch(`${base}/holds`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ book }),
  });
  return response.status === 201;
}

export async function loadAbout() {
  const response = await fetch(`${base}/about`);
  const about = await response.json();
  return about.phone;
}

export async function loadContact() {
  const response = await fetch(`${base}/contact`);
  const contact = await response.json();
  return contact.phone;
}

export async function loadHours() {
  const response = await fetch(`${base}/hours.txt`);
  return response.text();
}

export async function loadLoans(from: string, to: string) {
  const response = await fetch(`${base}/loans/${from}-${to}`);
  const loans = await response.json();
  return loans.from;
}

export async function loadScan(page: string) {
  const response = await fetch(`${base}/scans/${page}`);
  const scan = await response.json();
  return scan.page;
}

export async function loadMap(town: string, year: string) {
  const response = await fetch(`${base}/maps/${town}/${year}`);
  const map = await response.json();
  return map.sheet;
}

export async function loadStock(branch: string) {
  const response = await fetch(`${base}/stock?branch=${branch}`);
  if (!response.ok) {
    return null;
  }

  const stock = await response.json();
  return stock.count;
}

export async function loadReport() {
  const response = await fetch(`${base}/report`);
  if (response.status === 500) {
    const failure = await response.json();
    throw new Error(failure.error);
  }

  return response.status;
}

export async function exportRows(format: string) {
  const response = await fetch(`${base}/export?format=${format}`);
  if (response.status === 500) {
    return null;
  }

  const result = await response.json();
  return result.rows;
}

export async function loadStaff() {
  const response = await fetch(`${base}/staff`);
  const body = await response.json();
  return body.staff;
}

export async function loadMember(id: string) {
  const response = await fetch(`${base}/members/${id}`);
  const member = await response.json();
  return member.id;
}
