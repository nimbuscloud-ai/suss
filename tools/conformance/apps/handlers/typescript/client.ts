const BASE = process.env.LOCKERS_URL ?? "http://localhost:8080";

export async function openLocker(id: string): Promise<boolean> {
  const response = await fetch(`${BASE}/nested/${id}`);
  if (response.status === 404) {
    return false;
  }

  if (response.status === 409) {
    return false;
  }

  return true;
}
