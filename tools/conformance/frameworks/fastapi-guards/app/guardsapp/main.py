from functools import partial
import os

import uvicorn
from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request
from guard_kit import protect

app = FastAPI()


def require_role(role: str, request: Request) -> None:
    if request.headers.get("x-role") != role:
        raise HTTPException(status_code=403, detail="forbidden")


def require_token(request: Request) -> None:
    if request.headers.get("x-token") != "ok":
        raise HTTPException(status_code=401, detail="unauthorized")


def allow_all() -> None:
    return None


# 1. guard-with-bound-arguments: dependency created with functools.partial.
bound_router = APIRouter(dependencies=[Depends(partial(require_role, "admin"))])


@bound_router.get("/secret")
async def bound_secret():
    return {"secret": True}


app.include_router(bound_router, prefix="/bound")


# 2. guard-suss-cannot-read: dependency chosen from a dict by an environment value.
GUARDS = {
    "strict": require_token,
    "open": allow_all,
}
guard_mode = os.environ.get("GUARD_MODE", "strict")
table_router = APIRouter(dependencies=[Depends(GUARDS[guard_mode])])


@table_router.get("/data")
async def table_guard_data():
    return {"ok": True}


app.include_router(table_router, prefix="/table-guard")


# 3. app-handed-to-unread-code: protect(app) from an unread package before the route.
protect(app)


@app.get("/pkg-guard/protected")
async def pkg_protected():
    return {"ok": True}


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=int(os.environ.get("PORT", "8000")))
