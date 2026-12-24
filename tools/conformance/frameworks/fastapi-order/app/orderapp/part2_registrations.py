import os

from fastapi import APIRouter, Depends, FastAPI, Request
from fastapi.responses import JSONResponse

from .guards import (
    attach_member_dep,
    check_member_dep,
    require_role,
    require_token,
)


class BeforeBoom(Exception):
    pass


class AfterBoom(Exception):
    pass


class OverrideBoom(Exception):
    pass


def _mount_optional_dep(app: FastAPI, prefix: str, enforce: bool) -> None:
    deps = [Depends(require_token)] if enforce else []
    router = APIRouter(dependencies=deps)

    @router.get("/secret")
    async def secret():
        return {"prefix": prefix}

    app.include_router(router, prefix=prefix)


def register_part2(app: FastAPI) -> None:
    # Router-level and route-level dependencies run in order (router then route).
    router_dep = APIRouter(dependencies=[Depends(require_token)])

    @router_dep.get("/item")
    async def router_dep_item():
        return {"ok": True}

    @router_dep.get("/both", dependencies=[Depends(require_role)])
    async def router_dep_both():
        return {"ok": True}

    app.include_router(router_dep, prefix="/router-dep")

    # Dependencies list runs left-to-right.
    dep_order = APIRouter()

    @dep_order.get(
        "/ok",
        dependencies=[Depends(attach_member_dep), Depends(check_member_dep)],
    )
    async def dep_order_ok():
        return {"ok": True}

    @dep_order.get(
        "/reversed",
        dependencies=[Depends(check_member_dep), Depends(attach_member_dep)],
    )
    async def dep_order_reversed():
        return {"ok": True}

    app.include_router(dep_order, prefix="/dep-order")

    # Dependencies added at include_router apply to all routes on the included router.
    inc_router = APIRouter()

    @inc_router.get("/item")
    async def inc_item():
        return {"included": True}

    app.include_router(
        inc_router, prefix="/include-dep", dependencies=[Depends(require_token)]
    )

    # Conditional dependencies.
    _mount_optional_dep(app, "/cond-on", True)
    _mount_optional_dep(app, "/cond-off", False)

    cond_env = APIRouter()
    if os.environ.get("DISABLE_GUARD") != "1":
        cond_env.dependencies.append(Depends(require_token))

    @cond_env.get("/secret")
    async def cond_env_secret():
        return {"env": True}

    app.include_router(cond_env, prefix="/cond-env")

    # HTTP middleware runs for routes registered before it, and stacks in LIFO order.
    @app.get("/mw-after/item")
    async def mw_after_item():
        return {"mw": "after"}

    @app.get("/mw-lifo/outer-writes")
    async def mw_lifo_outer_writes():
        return {"lifo": "outer-writes"}

    @app.get("/mw-lifo/inner-writes")
    async def mw_lifo_inner_writes():
        return {"lifo": "inner-writes"}

    # Registered first -> inner middleware (runs SECOND on request entry).
    @app.middleware("http")
    async def inner_middleware(request: Request, call_next):
        if request.url.path == "/mw-lifo/outer-writes":
            if getattr(request.state, "member", None) is None:
                return JSONResponse(status_code=401, content={"error": "no member"})
        if request.url.path == "/mw-lifo/inner-writes":
            if request.headers.get("x-member") == "ada":
                request.state.member = "ada"
        return await call_next(request)

    # Registered second -> outer middleware (runs FIRST on request entry).
    @app.middleware("http")
    async def outer_middleware(request: Request, call_next):
        if request.url.path == "/mw-lifo/outer-writes":
            if request.headers.get("x-member") == "ada":
                request.state.member = "ada"
        if request.url.path == "/mw-lifo/inner-writes":
            if getattr(request.state, "member", None) is None:
                return JSONResponse(status_code=401, content={"error": "no member"})
        if request.url.path.startswith("/mw-after/"):
            if request.headers.get("x-token") != "ok":
                return JSONResponse(status_code=401, content={"error": "token required"})
        return await call_next(request)

    # Exception handlers: before route, after route, and overridden by later registration.
    @app.exception_handler(BeforeBoom)
    async def handle_before_boom(_req: Request, _exc: BeforeBoom):
        return JSONResponse(status_code=502, content={"error": "before"})

    @app.get("/err-before/item")
    async def err_before_item(fail: str = "0"):
        if fail == "1":
            raise BeforeBoom("boom")
        return {"ok": True}

    @app.get("/err-after/item")
    async def err_after_item(fail: str = "0"):
        if fail == "1":
            raise AfterBoom("boom")
        return {"ok": True}

    @app.exception_handler(AfterBoom)
    async def handle_after_boom(_req: Request, _exc: AfterBoom):
        return JSONResponse(status_code=503, content={"error": "after"})

    @app.exception_handler(OverrideBoom)
    async def handle_override_first(_req: Request, _exc: OverrideBoom):
        return JSONResponse(status_code=502, content={"error": "first"})

    @app.get("/err-override/item")
    async def err_override_item(fail: str = "0"):
        if fail == "1":
            raise OverrideBoom("boom")
        return {"ok": True}

    @app.exception_handler(OverrideBoom)
    async def handle_override_second(_req: Request, _exc: OverrideBoom):
        return JSONResponse(status_code=503, content={"error": "second"})

    # Same path registered twice: first registration wins in FastAPI.
    @app.get("/twice")
    async def twice_first():
        return JSONResponse(status_code=200, content={"handler": "first"})

    @app.get("/twice")
    async def twice_second():
        return JSONResponse(status_code=201, content={"handler": "second"})
