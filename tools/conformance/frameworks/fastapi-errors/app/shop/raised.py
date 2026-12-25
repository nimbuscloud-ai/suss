from fastapi import APIRouter, HTTPException

from .errors import ERRORS, GoneError, OrderError, TooManyOrders, check

router = APIRouter(prefix="/raised")


@router.get("/http")
def raise_http(fail: str = ""):
    if fail == "1":
        raise HTTPException(status_code=404)
    return {"ok": True}


@router.get("/constructor")
def raise_from_constructor(fail: str = ""):
    if fail == "1":
        raise TooManyOrders()
    return {"ok": True}


@router.get("/changed")
def raise_changed(fail: str = ""):
    if fail == "1":
        error = OrderError(404)
        error.status_code = 409
        raise error
    return {"ok": True}


@router.get("/not-raised")
def not_raised():
    error = HTTPException(status_code=404)
    return {"message": error.detail}


# FastAPI sends the error's fields as the body, with 200.
@router.get("/returned")
def returned():
    return HTTPException(status_code=404)


@router.get("/table")
def raise_from_table(kind: str = ""):
    failure = ERRORS.get(kind)
    if failure is not None:
        raise failure()
    return {"ok": True}


@router.get("/argument")
def raise_argument(fail: str = ""):
    check(fail != "1", GoneError())
    return {"ok": True}
