import os

import uvicorn
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse

from . import handled, raised
from .errors import ConflictError, LockError, OrderError, RetryError, SoldOutError, StorageError
from .handlers import add_handlers

app = FastAPI()
app.include_router(raised.router)
app.include_router(handled.router)
add_handlers(app)


# FastAPI looks for the nearest class, so the order of these two doesn't matter.
@app.exception_handler(ConflictError)
async def on_conflict(request: Request, exc: ConflictError):
    return JSONResponse(status_code=409, content={"error": "conflict"})


@app.exception_handler(SoldOutError)
async def on_sold_out(request: Request, exc: SoldOutError):
    return JSONResponse(status_code=410, content={"error": "sold out"})


# HTTPException has a handler of its own, so this one doesn't get it.
@app.exception_handler(Exception)
async def on_anything(request: Request, exc: Exception):
    return JSONResponse(status_code=502, content={"error": "failed"})


@app.exception_handler(OrderError)
async def on_order_error(request: Request, exc: OrderError):
    return JSONResponse(status_code=exc.status_code, content={"error": "order failed"})


@app.exception_handler(LockError)
async def on_lock(request: Request, exc: LockError):
    exc.status_code = 422
    return JSONResponse(status_code=exc.status_code, content={"error": "locked"})


@app.exception_handler(StorageError)
async def on_storage(request: Request, exc: StorageError):
    if exc.busy:
        return JSONResponse(status_code=503, content={"error": "busy"})
    raise exc


# Starlette asks the handlers around the route and again around the app, so
# the second error gets its own handler and sends 504.
@app.exception_handler(RetryError)
async def on_retry(request: Request, exc: RetryError):
    raise HTTPException(status_code=504)


if __name__ == "__main__":
    uvicorn.run(app, port=int(os.environ.get("PORT", "8000")), log_level="critical")
