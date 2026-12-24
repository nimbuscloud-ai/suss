from fastapi import APIRouter, FastAPI


def _mount_if_router(app: FastAPI, prefix: str, replace: bool) -> None:
    router = APIRouter()

    @router.get("/base")
    async def base_route():
        return {"from": "base"}

    if replace:
        router = APIRouter()

    @router.get("/after-if")
    async def after_if():
        return {"from": "after-if"}

    app.include_router(router, prefix=prefix)


def _mount_collection(app: FastAPI, key: str | None = None) -> None:
    if key is None:
        key = "orders"

    @app.get(f"/default/{key}")
    async def collection():
        return {"key": key}


def register_part1_routers(app: FastAPI) -> None:
    # 1. APIRouter reassigned between two routes; only the second is included.
    router = APIRouter()

    @router.get("/dropped")
    async def dropped():
        return {"dropped": True}

    router = APIRouter()

    @router.get("/kept")
    async def kept():
        return {"kept": True}

    app.include_router(router, prefix="/reassign")

    # 2. APIRouter reassigned between two routes; both included.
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

    # 2b. FastAPI snapshots router.routes on include_router; routes added after are not served.
    late_router = APIRouter()

    @late_router.get("/before-include")
    async def before_include():
        return {"when": "before"}

    app.include_router(late_router, prefix="/late-include")

    @late_router.get("/after-include")
    async def after_include():
        return {"when": "after"}

    # 3. APIRouter reassigned only inside an if.
    _mount_if_router(app, "/if-kept", False)
    _mount_if_router(app, "/if-replaced", True)

    # 4. APIRouters included in a loop.
    for seg in ("alpha", "beta"):
        loop_router = APIRouter()

        async def ping(current: str = seg):
            return {"seg": current}

        loop_router.add_api_route("/ping", ping, methods=["GET"])
        app.include_router(loop_router, prefix=f"/loop/{seg}")

    # 5. Default assignment on a route key.
    _mount_collection(app)
    _mount_collection(app, "tickets")

    # 6. Path key written twice before registering.
    route_key = "stale"
    route_key = "fresh"

    @app.get(f"/double-key/{route_key}")
    async def double_key():
        return {"route_key": route_key}

    # 7. Closure reassigns router variable via nonlocal when called vs uncalled.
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
