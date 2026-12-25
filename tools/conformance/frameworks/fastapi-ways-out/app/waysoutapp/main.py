import logging
import os

import uvicorn
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

logger = logging.getLogger(__name__)
app = FastAPI()


class NotStored(Exception):
    status = 422


class ConflictError(Exception):
    status = 409


class LoopError(Exception):
    status = 502


class UnavailableError(Exception):
    status = 503


def _store_record(fail: bool) -> None:
    if fail:
        raise NotStored("not stored")


def _translate_store(fail: bool) -> None:
    try:
        _store_record(fail)
    except NotStored as err:
        raise ConflictError("conflict") from err


def _attempt_save(attempt: int, succeed_on: int) -> None:
    if attempt < succeed_on:
        raise UnavailableError("try again")


@app.exception_handler(NotStored)
async def handle_not_stored(_req: Request, exc: NotStored):
    return JSONResponse(status_code=422, content={"error": str(exc)})


@app.exception_handler(ConflictError)
async def handle_conflict(_req: Request, exc: ConflictError):
    return JSONResponse(status_code=409, content={"error": str(exc)})


@app.exception_handler(LoopError)
async def handle_loop_error(_req: Request, exc: LoopError):
    return JSONResponse(status_code=502, content={"error": str(exc)})


@app.exception_handler(UnavailableError)
async def handle_unavailable(_req: Request, exc: UnavailableError):
    return JSONResponse(status_code=503, content={"error": str(exc)})


# 1. cleanup-returns: finally returns 202 vs finally only logs.
@app.get("/cleanup-returns/override")
async def cleanup_override():
    try:
        return JSONResponse(status_code=200, content={"status": 200})
    finally:
        return JSONResponse(status_code=202, content={"status": 202})


@app.get("/cleanup-returns/log-only")
async def cleanup_log_only():
    try:
        return JSONResponse(status_code=200, content={"status": 200})
    finally:
        logger.debug("cleanup done")


# 2. error-becomes-another: catch NotStored and raise ConflictError from it,
#    and a second route catches ConflictError, reads __cause__, and sends its status.
@app.get("/error-becomes-another/rethrow")
async def error_rethrow(fail: str = "0"):
    _translate_store(fail == "1")
    return JSONResponse(status_code=200, content={"ok": True})


@app.get("/error-becomes-another/cause")
async def error_cause(fail: str = "0"):
    try:
        _translate_store(fail == "1")
        return JSONResponse(status_code=200, content={"ok": True})
    except ConflictError as err:
        if isinstance(err.__cause__, NotStored):
            return JSONResponse(
                status_code=err.__cause__.status,
                content={"error": str(err.__cause__)},
            )
        raise


# 3. loop-without-an-end: while True ending by return (200), break (404), or raise (502).
@app.get("/loop-without-an-end/run")
async def loop_run(mode: str = "ok"):
    while True:
        if mode == "ok":
            return JSONResponse(status_code=200, content={"ok": True})
        if mode == "missing":
            break
        raise LoopError("loop failed")
    return JSONResponse(status_code=404, content={"error": "not found"})


# 4. continue-in-a-catch: retry up to three times with continue, then re-raise for 503.
@app.get("/continue-in-a-catch/retry")
async def continue_retry(succeedOn: str = "1"):
    target = int(succeedOn)
    for attempt in range(1, 4):
        try:
            _attempt_save(attempt, target)
            return JSONResponse(status_code=200, content={"attempt": attempt})
        except UnavailableError:
            if attempt < 3:
                continue
            raise


# 5. process-ends-in-a-try: route hit inside try before os._exit().
@app.get("/process-ends-in-a-try/before")
async def process_ends_before():
    return JSONResponse(status_code=200, content={"ok": True})


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=int(os.environ.get("PORT", "8000")))
