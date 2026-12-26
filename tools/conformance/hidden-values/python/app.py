import os

import requests
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from accounts import find_accounts

DB_PASSWORD = "EXAMPLE_MARKER_CONSTANT"
API_TOKEN = "EXAMPLE_MARKER_LONE_CONSTANT"

app = FastAPI()


class Database:
    def connect(self, opts: dict) -> None:
        pass

    def login(self, key: str) -> None:
        pass


db = Database()


def sender(key: str):
    return lambda: key


def audit():
    return requests.get("https://api.example.com/audit")


@app.post("/secrets")
def handle_secrets(request: Request):
    sender("sk_live_EXAMPLE_MARKER_GAP")()
    db.connect({"user": "app", "password": "EXAMPLE_MARKER_ARG_FIELD"})
    db.connect({"user": "app", "password": DB_PASSWORD})
    db.connect({"ok": True, "token": "EXAMPLE_MARKER_OBJECT"})
    db.connect({"ok": True, "auth": {"retry": 3, "token": "EXAMPLE_MARKER_NESTED"}})
    db.connect(dict(ok=True, token="EXAMPLE_MARKER_KEYWORD"))
    db.connect(
        {"ok": True, "auth": {"retry": 3, "token": "EXAMPLE_MARKER_SOURCE_NESTED"}}
        if request.query_params
        else {'ok': True, 'token': 'EXAMPLE_MARKER_SOURCE_OBJECT'}
    )
    db.login("sk_live_EXAMPLE_MARKER_PLAIN_ARG")
    db.login(API_TOKEN)

    fallback_key = os.environ.get("API_KEY", "EXAMPLE_MARKER_ENV_DEFAULT")
    if request.headers.get("x-admin-token") == "EXAMPLE_MARKER_CONDITION":
        audit()
        requests.get(
            "https://app:EXAMPLE_MARKER_URL_PASS@api.example.com/items?api_key=EXAMPLE_MARKER_URL_QUERY&page=1",
            headers={"Authorization": "Bearer EXAMPLE_MARKER_HEADER"},
        )
        return JSONResponse(
            status_code=200,
            content={
                "ok": True,
                "token": "EXAMPLE_MARKER_BODY",
                "fallback_key": fallback_key,
            },
        )

    return JSONResponse(
        status_code=401,
        content={
            "ok": False,
            "password": "Password is required",
        },
    )


@app.get("/accounts/{table}")
def handle_accounts(table: str):
    find_accounts(table)
    requests.post("https://hooks.slack.com/services/T0/B0/EXAMPLE_MARKER_WEBHOOK")
    return JSONResponse(status_code=200, content={"ok": True})


@app.post("/readable")
def handle_readable(body: dict):
    if not body.get("password"):
        return JSONResponse(
            status_code=400,
            content={
                "password": "Password is required",
                "type": "password",
                "tokenType": "Bearer",
                "grant_type": "refresh_token",
            },
        )

    return JSONResponse(
        status_code=200,
        content={
            "password": "",
            "token": None,
            "secret": True,
            "echoed": {"password": body.get("password")},
            "type": "password",
            "tokenType": "Bearer",
            "grant_type": "refresh_token",
        },
    )
