import os

import httpx

BASE = os.environ.get("LOCKERS_URL", "http://localhost:8080")


def take_locker(locker_id: str) -> bool:
    response = httpx.get(f"{BASE}/partly/{locker_id}")
    if response.status_code == 202:
        return False
    if response.status_code == 404:
        return False
    return True
