import os

import requests

BASE = os.environ.get("STATUS_URL", "http://127.0.0.1:8000")


def get_or_call(id):
    response = requests.get(f"{BASE}/or-call/{id}")
    return response.json() if response.ok else None


def get_in_list(id):
    response = requests.get(f"{BASE}/in-list/{id}")
    return response.json() if response.ok else None


def get_for_else(id):
    response = requests.get(f"{BASE}/for-else/{id}")
    return response.json() if response.ok else None


def get_while_true(id):
    response = requests.get(f"{BASE}/while-true/{id}")
    return response.json() if response.ok else None


def get_with_suppress(id):
    response = requests.get(f"{BASE}/with-suppress/{id}")
    return response.json() if response.ok else None


def get_own_manager(id):
    response = requests.get(f"{BASE}/own-manager/{id}")
    return response.json() if response.ok else None


def get_finally_return(id):
    response = requests.get(f"{BASE}/finally-return/{id}")
    return response.json() if response.ok else None


def get_try_else(id):
    response = requests.get(f"{BASE}/try-else/{id}")
    return response.json() if response.ok else None


def get_raise_again(id):
    response = requests.get(f"{BASE}/raise-again/{id}")
    return response.json() if response.ok else None


def get_two_arms(id):
    response = requests.get(f"{BASE}/two-arms/{id}")
    return response.json() if response.ok else None


def get_choice(id):
    response = requests.get(f"{BASE}/choice/{id}")
    return response.json() if response.ok else None


def get_changed_in_arm(id):
    response = requests.get(f"{BASE}/changed-in-arm/{id}")
    return response.json() if response.ok else None


def get_changed_in_loop(id):
    response = requests.get(f"{BASE}/changed-in-loop/{id}")
    return response.json() if response.ok else None


def get_match(id):
    response = requests.get(f"{BASE}/match/{id}")
    return response.json() if response.ok else None


def get_nonlocal(id):
    response = requests.get(f"{BASE}/nonlocal/{id}")
    return response.json() if response.ok else None


def get_unpacked(id):
    response = requests.get(f"{BASE}/unpacked/{id}")
    return response.json() if response.ok else None


def get_two_targets(id):
    response = requests.get(f"{BASE}/two-targets/{id}")
    return response.json() if response.ok else None


def get_or_default(id):
    response = requests.get(f"{BASE}/or-default/{id}")
    return response.json() if response.ok else None


def get_walrus(id):
    response = requests.get(f"{BASE}/walrus/{id}")
    return response.json() if response.ok else None
