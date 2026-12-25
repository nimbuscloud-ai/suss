from fastapi import APIRouter, Depends, Header, HTTPException

from .errors import (
    ConflictError,
    LedgerError,
    LockError,
    OrderError,
    RetryError,
    SoldOutError,
    StorageError,
)

router = APIRouter(prefix="/handled")


@router.get("/conflict")
def conflict(fail: str = ""):
    if fail == "1":
        raise ConflictError
    return {"ok": True}


@router.get("/sold-out")
def sold_out(fail: str = ""):
    if fail == "1":
        raise SoldOutError
    return {"ok": True}


@router.get("/plain")
def plain(fail: str = ""):
    if fail == "1":
        raise RuntimeError("no database")
    return {"ok": True}


# The app has a handler for this status.
@router.get("/status")
def by_status(fail: str = ""):
    if fail == "1":
        raise HTTPException(status_code=403)
    return {"ok": True}


@router.get("/own-status")
def own_status(fail: str = ""):
    if fail == "1":
        raise OrderError(409)
    return {"ok": True}


@router.get("/written-status")
def written_status(fail: str = ""):
    if fail == "1":
        raise LockError(404)
    return {"ok": True}


@router.get("/busy")
def busy(fail: str = ""):
    if fail == "1":
        raise StorageError(busy=True)
    return {"ok": True}


@router.get("/broken")
def broken(fail: str = ""):
    if fail == "1":
        raise StorageError(busy=False)
    return {"ok": True}


@router.get("/raised-again")
def raised_again(fail: str = ""):
    if fail == "1":
        raise RetryError
    return {"ok": True}


@router.get("/ledger")
def ledger(fail: str = ""):
    if fail == "1":
        raise LedgerError
    return {"ok": True}


def token(x_token: str = Header(default="")):
    if x_token != "ok":
        raise OrderError(401)


# The dependency raises, and the handler for OrderError takes that error.
@router.get("/guarded", dependencies=[Depends(token)])
def guarded():
    return {"ok": True}
