import os

import uvicorn
from fastapi import APIRouter, Depends, FastAPI, Request
from fastapi.responses import JSONResponse

from .cross_index import cross_router
from .guards import require_role, require_token
from .handler_values import register_handler_values
from .registration_order import register_order_cases
from .router_variables import register_router_variables


class BeforeBoom(Exception):
    pass


class AfterBoom(Exception):
    pass


class OverrideBoom(Exception):
    pass


app = FastAPI()

register_router_variables(app)
register_handler_values(app)
register_order_cases(app)
app.include_router(cross_router, prefix="/cross-file")

# Router-level and route-level dependencies declared at module level run router then route.
router_dep = APIRouter(dependencies=[Depends(require_token)])


@router_dep.get("/item")
async def router_dep_item():
    return {"ok": True}


@router_dep.get("/both", dependencies=[Depends(require_role)])
async def router_dep_both():
    return {"ok": True}


app.include_router(router_dep, prefix="/router-dep")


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


# Registered first -> inner middleware (runs second on request entry).
@app.middleware("http")
async def inner_middleware(request: Request, call_next):
    if request.url.path == "/mw-lifo/outer-writes":
        if getattr(request.state, "member", None) is None:
            return JSONResponse(status_code=419, content={"detail": "middleware rejected"})
    if request.url.path == "/mw-lifo/inner-writes":
        if request.headers.get("x-member") == "ada":
            request.state.member = "ada"
    return await call_next(request)


# Registered second -> outer middleware (runs first on request entry).
@app.middleware("http")
async def outer_middleware(request: Request, call_next):
    if request.url.path == "/mw-lifo/outer-writes":
        if request.headers.get("x-member") == "ada":
            request.state.member = "ada"
    if request.url.path == "/mw-lifo/inner-writes":
        if getattr(request.state, "member", None) is None:
            return JSONResponse(status_code=419, content={"detail": "middleware rejected"})
    if request.url.path.startswith("/mw-after/"):
        if request.headers.get("x-token") != "ok":
            return JSONResponse(status_code=419, content={"detail": "middleware rejected"})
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


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=int(os.environ.get("PORT", "8000")))
