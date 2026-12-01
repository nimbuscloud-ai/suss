const BASE = "http://localhost:8080";

export async function fetchOnce(): Promise<string> {
  const response = await fetch(`${BASE}/once`);
  if (response.status !== 200) {
    throw new Error(`unexpected status ${response.status}`);
  }

  const answer = await response.json();
  return answer.status;
}
