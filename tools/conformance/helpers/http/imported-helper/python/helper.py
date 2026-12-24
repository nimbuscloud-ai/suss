import httpx

BASE = "http://127.0.0.1:18765"


def load(path: str):
    return httpx.get(f"{BASE}{path}")
