from functools import wraps

from flask import request
from flask_restx import Namespace, Resource

from .errors import (
    DeskError,
    LedgerError,
    LockError,
    OldPriceError,
    OrderError,
    PriceError,
    RetryError,
    SoldOutError,
    StorageError,
)
from .raised import failing

ns = Namespace("handled", path="/handled")


@ns.route("/base-first")
class BaseFirst(Resource):
    def get(self):
        if failing():
            raise SoldOutError
        return {"ok": True}


@ns.route("/subclass-first")
class SubclassFirst(Resource):
    def get(self):
        if failing():
            raise OldPriceError
        return {"ok": True}


@ns.route("/parent")
class Parent(Resource):
    def get(self):
        if failing():
            raise PriceError
        return {"ok": True}


@ns.route("/own-status")
class OwnStatus(Resource):
    def get(self):
        if failing():
            raise OrderError(409)
        return {"ok": True}


@ns.route("/written-status")
class WrittenStatus(Resource):
    def get(self):
        if failing():
            raise LockError
        return {"ok": True}


@ns.route("/busy")
class Busy(Resource):
    def get(self):
        if failing():
            raise StorageError(busy=True)
        return {"ok": True}


@ns.route("/broken")
class Broken(Resource):
    def get(self):
        if failing():
            raise StorageError(busy=False)
        return {"ok": True}


@ns.route("/raised-again")
class RaisedAgain(Resource):
    def get(self):
        if failing():
            raise RetryError
        return {"ok": True}


@ns.route("/ledger")
class Ledger(Resource):
    def get(self):
        if failing():
            raise LedgerError
        return {"ok": True}


@ns.route("/app-handler")
class AppHandler(Resource):
    def get(self):
        if failing():
            raise DeskError
        return {"ok": True}


def needs_token(method):
    @wraps(method)
    def with_token(*args, **kwargs):
        if request.headers.get("x-token") != "ok":
            raise OrderError(401)
        return method(*args, **kwargs)

    return with_token


# The decorator raises, and the handler for OrderError takes that error.
@ns.route("/guarded")
class Guarded(Resource):
    @needs_token
    def get(self):
        return {"ok": True}
