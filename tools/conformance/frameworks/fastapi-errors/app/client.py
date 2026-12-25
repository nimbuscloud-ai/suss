import os

import requests

BASE = os.environ.get("SHOP_URL", "http://localhost:8000")


def get_from_constructor():
    response = requests.get(f"{BASE}/raised/constructor")
    if response.status_code == 429:
        return None
    return response.json()


def get_changed():
    response = requests.get(f"{BASE}/raised/changed")
    if response.status_code == 409:
        return None
    return response.json()


def get_not_raised():
    response = requests.get(f"{BASE}/raised/not-raised")
    return response.json()


def get_returned():
    response = requests.get(f"{BASE}/raised/returned")
    return response.json()


def get_table():
    response = requests.get(f"{BASE}/raised/table")
    if response.status_code in (410, 429):
        return None
    return response.json()


def get_argument():
    response = requests.get(f"{BASE}/raised/argument")
    if response.status_code == 410:
        return None
    return response.json()


def get_sold_out():
    response = requests.get(f"{BASE}/handled/sold-out")
    if response.status_code == 410:
        return None
    return response.json()


def get_by_status():
    response = requests.get(f"{BASE}/handled/status")
    if response.status_code == 404:
        return None
    return response.json()


def get_written_status():
    response = requests.get(f"{BASE}/handled/written-status")
    if response.status_code == 422:
        return None
    return response.json()


def get_raised_again():
    response = requests.get(f"{BASE}/handled/raised-again")
    if response.status_code == 504:
        return None
    return response.json()


def get_guarded():
    response = requests.get(f"{BASE}/handled/guarded")
    if response.status_code == 401:
        return None
    return response.json()


def get_http():
    response = requests.get(f"{BASE}/raised/http")
    if response.status_code == 404:
        return None
    return response.json()


def get_conflict():
    response = requests.get(f"{BASE}/handled/conflict")
    if response.status_code == 409:
        return None
    return response.json()


def get_plain():
    response = requests.get(f"{BASE}/handled/plain")
    if response.status_code == 502:
        return None
    return response.json()


def get_own_status():
    response = requests.get(f"{BASE}/handled/own-status")
    if response.status_code == 409:
        return None
    return response.json()


def get_busy():
    response = requests.get(f"{BASE}/handled/busy")
    if response.status_code == 503:
        return None
    return response.json()


def get_broken():
    response = requests.get(f"{BASE}/handled/broken")
    if response.status_code == 502:
        return None
    return response.json()


def get_ledger():
    response = requests.get(f"{BASE}/handled/ledger")
    if response.status_code == 503:
        return None
    return response.json()
