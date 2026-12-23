const base = process.env.LIBRARY_URL ?? "http://localhost:3000";

export async function listBooks() {
  const response = await fetch(`${base}/books`);
  if (response.status === 403) {
    return [];
  }

  const body = await response.json();
  return body.books;
}

export async function listNewBooks() {
  const response = await fetch(`${base}/books/new`);
  if (response.status === 403) {
    return [];
  }

  const body = await response.json();
  return body.books;
}

export async function loadBook(id: string) {
  const response = await fetch(`${base}/books/${id}`);
  if (response.status === 403) {
    throw new Error("suspended");
  }

  if (response.status === 404) {
    return null;
  }

  const book = await response.json();
  return book.title;
}

export async function canReadBook(id: string) {
  const response = await fetch(`${base}/books/${id}`);
  return response.ok;
}

export async function removeBook(id: string) {
  const response = await fetch(`${base}/books/${id}`, { method: "DELETE" });
  if (response.status === 403) {
    throw new Error("suspended");
  }

  return response.status === 204;
}
