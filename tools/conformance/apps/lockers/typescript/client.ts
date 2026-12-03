const BASE = process.env.LOCKERS_URL ?? "http://localhost:8080";

export async function takeLocker(id: string): Promise<boolean> {
  const response = await fetch(`${BASE}/partly/${id}`);
  if (response.status === 202) {
    return false;
  }

  if (response.status === 404) {
    return false;
  }

  return true;
}
