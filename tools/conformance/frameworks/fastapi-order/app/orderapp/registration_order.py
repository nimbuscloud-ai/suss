import os

from fastapi import APIRouter, Depends, FastAPI

from .guards import (
    attach_member_dep,
    check_member_dep,
    require_token,
)


def register_order_cases(app: FastAPI) -> None:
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

    # Conditional dependencies under literal mount prefixes.
    cond_on_deps = [Depends(require_token)] if os.environ.get("SKIP_COND_ON") != "1" else []
    cond_on = APIRouter(dependencies=cond_on_deps)

    @cond_on.get("/secret")
    async def cond_on_secret():
        return {"cond": "on"}

    app.include_router(cond_on, prefix="/cond-on")

    cond_off_deps = [Depends(require_token)] if os.environ.get("ENABLE_COND_OFF") == "1" else []
    cond_off = APIRouter(dependencies=cond_off_deps)

    @cond_off.get("/secret")
    async def cond_off_secret():
        return {"cond": "off"}

    app.include_router(cond_off, prefix="/cond-off")

    cond_env = APIRouter()
    if os.environ.get("DISABLE_GUARD") != "1":
        cond_env.dependencies.append(Depends(require_token))

    @cond_env.get("/secret")
    async def cond_env_secret():
        return {"env": True}

    app.include_router(cond_env, prefix="/cond-env")
