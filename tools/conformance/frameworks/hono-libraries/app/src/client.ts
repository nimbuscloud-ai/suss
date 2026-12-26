export async function loadKeys() {
  const response = await fetch("/basic");
  if (response.status === 401) {
    return "sign in";
  }
  return response.json();
}

export async function loadLoans() {
  const response = await fetch("/bearer");
  if (response.status === 401) {
    return "sign in";
  }
  if (response.status === 400) {
    return "not a token";
  }
  return response.json();
}

export async function loadCard() {
  const response = await fetch("/jwt");
  if (response.status === 401) {
    return "sign in";
  }
  return response.json();
}

export async function loadDesk() {
  const response = await fetch("/jwk");
  if (response.status === 401) {
    return "sign in";
  }
  return response.json();
}

export async function addBook(title: string) {
  const response = await fetch("/limited", { method: "POST", body: title });
  if (response.status === 413) {
    return "too long";
  }
  return response.json();
}

export async function loadShelf() {
  const response = await fetch("/restricted");
  if (response.status === 403) {
    return "not from here";
  }
  return response.json();
}

export async function placeHold() {
  const response = await fetch("/holds", { method: "POST" });
  if (response.status === 403) {
    return "reload the page";
  }
  return response.json();
}

export async function loadReport() {
  const response = await fetch("/report");
  if (response.status === 504) {
    return "try later";
  }
  return response.json();
}

export async function addZodBook(title: string) {
  const response = await fetch("/books/zod", {
    method: "POST",
    body: JSON.stringify({ title }),
  });
  if (response.status === 400) {
    return "no title";
  }
  return response.json();
}

export async function addStandardBook(title: string) {
  const response = await fetch("/books/standard", {
    method: "POST",
    body: JSON.stringify({ title }),
  });
  if (response.status === 400) {
    return "no title";
  }
  return response.json();
}

export async function countSlashed() {
  const response = await fetch("/slashed/shelves", { redirect: "manual" });
  if (response.status === 301) {
    return "moved";
  }
  return response.json();
}

export async function countTrimmed() {
  const response = await fetch("/trimmed/shelves", { redirect: "manual" });
  if (response.status === 301) {
    return "moved";
  }
  return response.json();
}

export async function loadHours() {
  const response = await fetch("/open");
  return response.json();
}
