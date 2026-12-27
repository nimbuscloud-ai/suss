import os

import requests
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from accounts import find_accounts
from tokens import api_key, current_token

DB_PASSWORD = "EXAMPLE_MARKER_CONSTANT"
API_TOKEN = "EXAMPLE_MARKER_LONE_CONSTANT"
LISTED_TOKEN = "EXAMPLE_MARKER_IN_LIST"
TEMPLATE_TOKEN = "EXAMPLE_MARKER_IN_TEMPLATE"
JOINED_TOKEN = "EXAMPLE_MARKER_JOINED_1"
COMPARED_TOKEN = "EXAMPLE_MARKER_COMPARED"
SENT_TOKEN = "EXAMPLE_MARKER_SENT"
ISSUED_TOKEN = "EXAMPLE_MARKER_ISSUED"
ADMIN_PASSWORD = "admin"
HOOK_TOKEN = "Readable-Path-Part-1"
TOKENS = ["EXAMPLE_MARKER_FROM_LIST"]
SETTINGS = {"password": "EXAMPLE_MARKER_FROM_OBJECT", "retry": 3}

app = FastAPI()


class Settings:
    password = "EXAMPLE_MARKER_CLASS_FIELD"


class Login(BaseModel):
    user: str
    password: str = "EXAMPLE_MARKER_MODEL_FIELD"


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


def sign_in(password: str = "EXAMPLE_MARKER_PARAMETER"):
    db.login(password)


def issued_token():
    return ISSUED_TOKEN


def call_hook():
    return requests.post(f"https://api.example.com/hooks/{HOOK_TOKEN}")


@app.post("/hooks/Readable-Path-Part-1")
def handle_hook():
    return JSONResponse(status_code=200, content={"ok": True})


@app.get("/admin")
def handle_admin():
    db.login(ADMIN_PASSWORD)
    return JSONResponse(
        status_code=200, content={"role": "admin", "current": ADMIN_PASSWORD}
    )


@app.post("/passed-on")
def handle_passed_on(login: Login, token: str = "EXAMPLE_MARKER_QUERY_DEFAULT"):
    password = "EXAMPLE_MARKER_LOCAL"
    db.login(password)
    sign_in()
    db.login(TOKENS[0])
    db.login(SETTINGS["password"])
    db.login(Settings.password)
    db.connect({"ok": True, "entries": [LISTED_TOKEN, "orders"]})
    db.login(f"v1:{TEMPLATE_TOKEN}")
    db.login("v1:" + JOINED_TOKEN)
    db.login(current_token())
    db.login(api_key())
    token = "EXAMPLE_MARKER_WRITTEN_FIRST"
    if login.user:
        token = "EXAMPLE_MARKER_WRITTEN_AGAIN"
    db.login(token)
    db.connect({"ok": True, "entries": [("api_key", "EXAMPLE_MARKER_PAIR_1")]})
    requests.get(
        "https://api.example.com/audit",
        auth=requests.auth.HTTPBasicAuth("app", "EXAMPLE_MARKER_BASIC_AUTH"),
    )
    return JSONResponse(status_code=200, content={"ok": True})


@app.post("/returned")
def handle_returned(request: Request):
    if request.headers.get("x-caller") == COMPARED_TOKEN:
        return JSONResponse(
            status_code=200, content={"ok": True, "current": SENT_TOKEN}
        )
    return JSONResponse(
        status_code=200, content={"ok": True, "current": issued_token()}
    )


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
