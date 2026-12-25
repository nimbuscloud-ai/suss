import os

import requests

BASE = os.environ.get("SHOP_URL", "http://localhost:5000")


def get_http():
    response = requests.get(f"{BASE}/raised/http")
    if response.status_code == 404:
        return None
    return response.json()


def get_subclass():
    response = requests.get(f"{BASE}/raised/subclass")
    if response.status_code == 410:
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


def get_table():
    response = requests.get(f"{BASE}/raised/table")
    if response.status_code in (404, 410):
        return None
    return response.json()


def get_argument():
    response = requests.get(f"{BASE}/raised/argument")
    if response.status_code == 410:
        return None
    return response.json()


def get_plain():
    response = requests.get(f"{BASE}/raised/plain")
    if response.status_code == 500:
        return None
    return response.json()


def get_base_first():
    response = requests.get(f"{BASE}/handled/base-first")
    if response.status_code == 409:
        return None
    return response.json()


def get_subclass_first():
    response = requests.get(f"{BASE}/handled/subclass-first")
    if response.status_code == 412:
        return None
    return response.json()


def get_parent():
    response = requests.get(f"{BASE}/handled/parent")
    if response.status_code == 422:
        return None
    return response.json()


def get_own_status():
    response = requests.get(f"{BASE}/handled/own-status")
    if response.status_code == 409:
        return None
    return response.json()


def get_written_status():
    response = requests.get(f"{BASE}/handled/written-status")
    if response.status_code == 423:
        return None
    return response.json()


def get_busy():
    response = requests.get(f"{BASE}/handled/busy")
    if response.status_code == 503:
        return None
    return response.json()


def get_broken():
    response = requests.get(f"{BASE}/handled/broken")
    if response.status_code == 500:
        return None
    return response.json()


def get_raised_again():
    response = requests.get(f"{BASE}/handled/raised-again")
    if response.status_code == 504:
        return None
    return response.json()


def get_ledger():
    response = requests.get(f"{BASE}/handled/ledger")
    if response.status_code == 503:
        return None
    return response.json()


def get_app_handler():
    response = requests.get(f"{BASE}/handled/app-handler")
    if response.status_code == 500:
        return None
    return response.json()


def get_guarded():
    response = requests.get(f"{BASE}/handled/guarded")
    if response.status_code == 401:
        return None
    return response.json()
