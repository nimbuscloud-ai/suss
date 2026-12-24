from concurrent.futures import ThreadPoolExecutor

import httpx

BASE = "http://127.0.0.1:18765"

pool = ThreadPoolExecutor(max_workers=2)


def load(path: str):
    return httpx.get(f"{BASE}{path}")


def orders():
    return load("/orders")


def users():
    return pool.submit(load, "/users").result()
