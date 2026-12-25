from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse

from .errors import LedgerError


async def ledger_down(request: Request, exc: LedgerError):
    return JSONResponse(status_code=503, content={"error": "the ledger is down"})


async def hide_forbidden(request: Request, exc: HTTPException):
    return JSONResponse(status_code=404, content={"error": "no such order"})


# main.py calls this with its app.
def add_handlers(app: FastAPI) -> None:
    app.add_exception_handler(LedgerError, ledger_down)
    app.add_exception_handler(403, hide_forbidden)
