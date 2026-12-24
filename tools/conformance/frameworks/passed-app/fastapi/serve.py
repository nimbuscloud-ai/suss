"""Starts every form on one port, to record what FastAPI sends.

A request for /typed/0/orders goes to the first app that typed builds, as
/orders. suss doesn't read this file.
"""

import importlib
import os
from pathlib import Path

import fastapi
import uvicorn


def apps_of(form: str) -> list[fastapi.FastAPI]:
    module = importlib.import_module(f"{form}.main")
    return [one for one in vars(module).values() if isinstance(one, fastapi.FastAPI)]


FORMS = [main.parent.name for main in Path(__file__).parent.glob("*/main.py")]
APPS = {form: apps_of(form) for form in FORMS}


async def dispatch(scope, receive, send):
    _, form, place, *rest = scope["path"].split("/")
    path = "/" + "/".join(rest)
    app = APPS[form][int(place)]
    await app({**scope, "path": path, "raw_path": path.encode()}, receive, send)


uvicorn.run(
    dispatch, host="127.0.0.1", port=int(os.environ["PORT"]), lifespan="off"
)
