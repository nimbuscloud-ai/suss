import httpx

BASE = "http://localhost:8080"


def fetch_once() -> str:
    response = httpx.get(f"{BASE}/once")
    if response.status_code != 200:
        raise RuntimeError(f"unexpected status {response.status_code}")
    return response.json()["status"]
