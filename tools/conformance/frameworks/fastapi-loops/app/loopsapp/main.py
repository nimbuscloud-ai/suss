import os

import uvicorn
from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse

from .wrappers import try_route

app = FastAPI()


def require_auth(request: Request) -> None:
    if request.headers.get("x-token") != "ok":
        raise HTTPException(status_code=401, detail="unauthorized")


async def list_items():
    return JSONResponse(status_code=200, content={"items": []})


async def create_item():
    return JSONResponse(status_code=201, content={"created": True})


async def show_first():
    return JSONResponse(status_code=200, content={"entry": "first"})


async def show_extra():
    return JSONResponse(status_code=200, content={"entry": "extra"})


async def show_wrapped_item(id: str = "1", fail: str = "0"):
    if fail == "1":
        raise RuntimeError("boom")
    if id == "missing":
        return JSONResponse(status_code=404, content={"error": "not found"})
    return JSONResponse(status_code=200, content={"id": id})


async def handle_ping():
    return JSONResponse(status_code=200, content={"pong": True})


async def show_rest_info():
    return JSONResponse(status_code=200, content={"ok": True})


# 1. loop-routes: method, path, guard and handler from a list on a mounted router.
ROUTE_SPECS = [
    ("GET", "/items", require_auth, list_items),
    ("POST", "/items", require_auth, create_item),
]
loop_router = APIRouter()
for method, route_path, guard, handler in ROUTE_SPECS:
    loop_router.add_api_route(
        route_path,
        handler,
        methods=[method],
        dependencies=[Depends(guard)],
    )
app.include_router(loop_router, prefix="/loop")


# 2. loop-list-changed: list may be changed before the loop.
dynamic_routes = [("/changed/first", show_first)]
if os.environ.get("EXTRA_ROUTE") == "1":
    dynamic_routes.append(("/changed/extra", show_extra))
for route_path, handler in dynamic_routes:
    app.add_api_route(route_path, handler, methods=["GET"])


# 3. wrapped-handler: handler wrapped by a helper imported from another file.
wrapped_router = APIRouter()
wrapped_router.get("/item")(try_route(show_wrapped_item))
app.include_router(wrapped_router, prefix="/wrapped")


# 4. method-by-name: HTTP verb chosen from a list via getattr.
by_name_router = APIRouter()
for name in ("get", "post"):
    getattr(by_name_router, name)("/ping")(handle_ping)
app.include_router(by_name_router, prefix="/by-name")


# 5. app-in-rest-parameter: app and prefix passed through *args.
def register_rest(*args) -> None:
    target, prefix = args
    target.add_api_route(f"{prefix}/info", show_rest_info, methods=["GET"])


register_rest(app, "/rest")


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=int(os.environ.get("PORT", "8000")))
