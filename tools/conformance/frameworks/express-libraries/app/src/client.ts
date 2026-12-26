export async function loadLoans() {
  const response = await fetch("/passport/loans", { redirect: "manual" });
  if (response.status === 401) {
    return "sign in";
  }
  if (response.status === 302 || response.status === 400) {
    return "start again";
  }
  if (response.status === 403) {
    return "banned";
  }
  return response.json();
}

export async function loadHome() {
  const response = await fetch("/passport/home", { redirect: "manual" });
  if (response.status === 302) {
    return "sign in";
  }
  return response.json();
}

export async function loadFines() {
  const response = await fetch("/passport/fines", { redirect: "manual" });
  if (response.status === 401) {
    return "sign in";
  }
  if (response.status === 302 || response.status === 400) {
    return "start again";
  }
  if (response.status === 403) {
    return "banned";
  }
  return response.json();
}

export async function search() {
  const response = await fetch("/limited/search");
  if (response.status === 429) {
    return "wait";
  }
  return response.json();
}

export async function loadKeys() {
  const response = await fetch("/basic/keys");
  if (response.status === 401) {
    return "sign in";
  }
  return response.json();
}

export async function loadCard() {
  const response = await fetch("/token/card");
  if (response.status === 401) {
    return "sign in";
  }
  return response.json();
}

export async function loadShelf() {
  const response = await fetch("/members/shelf");
  if (response.status === 401) {
    return "sign in";
  }
  return response.json();
}

export async function addBook(title: string) {
  const response = await fetch("/json/books", {
    method: "POST",
    body: JSON.stringify({ title }),
  });
  if (response.status === 400 || response.status === 415) {
    return "not JSON";
  }
  if (response.status === 413) {
    return "too long";
  }
  return response.json();
}

export async function addParsedBook(title: string) {
  const response = await fetch("/parsed/books", {
    method: "POST",
    body: JSON.stringify({ title }),
  });
  if (response.status === 400 || response.status === 415) {
    return "not JSON";
  }
  if (response.status === 413) {
    return "too long";
  }
  return response.json();
}

export async function uploadCover(cover: FormData) {
  const response = await fetch("/uploads/cover", {
    method: "POST",
    body: cover,
  });
  if (response.status === 500) {
    return "not accepted";
  }
  return response.json();
}

export async function placeHold() {
  const response = await fetch("/csrf/holds", { method: "POST" });
  if (response.status === 403) {
    return "reload the page";
  }
  return response.json();
}

export async function loadReport() {
  const response = await fetch("/slow/report");
  if (response.status === 503) {
    return "try later";
  }
  return response.json();
}

export async function loadHours() {
  const response = await fetch("/cors/hours");
  if (response.status === 500) {
    return "not from here";
  }
  return response.json();
}

export async function loadOpenHours() {
  const response = await fetch("/open/hours");
  return response.json();
}
