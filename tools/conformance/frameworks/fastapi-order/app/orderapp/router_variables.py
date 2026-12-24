import os

from fastapi import APIRouter, FastAPI


def _mount_by_prefix(app: FastAPI, prefix: str) -> None:
    router = APIRouter()

    @router.get("/item")
    async def item():
        return {"prefix": prefix}

    app.include_router(router, prefix=prefix)


def _mount_default_collection(app: FastAPI, key: str | None = None) -> None:
    if key is None:
        key = "orders"

    @app.get(f"/default/{key}")
    async def default_collection():
        return {"key": key}


def _mount_explicit_collection(app: FastAPI, key: str | None = None) -> None:
    if key is None:
        key = "orders"

    @app.get(f"/default/{key}")
    async def explicit_collection():
        return {"key": key}


def register_router_variables(app: FastAPI) -> None:
    # APIRouter reassigned between two routes; only the second is included.
    router = APIRouter()

    @router.get("/dropped")
    async def dropped():
        return {"dropped": True}

    router = APIRouter()

    @router.get("/kept")
    async def kept():
        return {"kept": True}

    app.include_router(router, prefix="/reassign")

    # APIRouter reassigned between two routes; both included.
    both = APIRouter()

    @both.get("/a")
    async def route_a():
        return {"route": "a"}

    app.include_router(both, prefix="/reassign-first")

    both = APIRouter()

    @both.get("/b")
    async def route_b():
        return {"route": "b"}

    app.include_router(both, prefix="/reassign-second")

    # Route added to an APIRouter after include_router is still served in this FastAPI version.
    late_router = APIRouter()

    @late_router.get("/before-include")
    async def before_include():
        return {"when": "before"}

    app.include_router(late_router, prefix="/late-include")

    @late_router.get("/after-include")
    async def after_include():
        return {"when": "after"}

    # APIRouter reassigned only inside an if, with literal mount prefixes.
    kept_if = APIRouter()

    @kept_if.get("/base")
    async def kept_base():
        return {"from": "base"}

    if os.environ.get("FORCE_REPLACE") == "1":
        kept_if = APIRouter()

    @kept_if.get("/after-if")
    async def kept_after_if():
        return {"from": "after-if"}

    app.include_router(kept_if, prefix="/if-kept")

    replaced_if = APIRouter()

    @replaced_if.get("/base")
    async def replaced_base():
        return {"from": "base"}

    if os.environ.get("KEEP_ORIGINAL") != "1":
        replaced_if = APIRouter()

    @replaced_if.get("/after-if")
    async def replaced_after_if():
        return {"from": "after-if"}

    app.include_router(replaced_if, prefix="/if-replaced")

    # Helper mounting a router under a prefix parameter, called twice with different prefixes.
    _mount_by_prefix(app, "/param-a")
    _mount_by_prefix(app, "/param-b")

    # APIRouters included in a loop using route decorators.
    for seg in ("alpha", "beta"):
        loop_router = APIRouter()

        @loop_router.get("/ping")
        async def ping(current: str = seg):
            return {"seg": current}

        app.include_router(loop_router, prefix=f"/loop/{seg}")

    # Default assignment on a route key, one helper per call so the fallback runs in isolation.
    _mount_default_collection(app)
    _mount_explicit_collection(app, "tickets")

    # Path key written twice before registering.
    route_key = "stale"
    route_key = "fresh"

    @app.get(f"/double-key/{route_key}")
    async def double_key():
        return {"route_key": route_key}

    # Closure reassigns router variable via nonlocal when called vs uncalled.
    resettable = APIRouter()

    def reset() -> None:
        nonlocal resettable
        resettable = APIRouter()

    @resettable.get("/a")
    async def reset_a():
        return {"part": "a"}

    reset()

    @resettable.get("/b")
    async def reset_b():
        return {"part": "b"}

    app.include_router(resettable, prefix="/reset")

    uncalled = APIRouter()

    def never_called() -> None:
        nonlocal uncalled
        uncalled = APIRouter()

    _ = never_called

    @uncalled.get("/a")
    async def uncalled_a():
        return {"part": "a"}

    @uncalled.get("/b")
    async def uncalled_b():
        return {"part": "b"}

    app.include_router(uncalled, prefix="/uncalled-reset")
