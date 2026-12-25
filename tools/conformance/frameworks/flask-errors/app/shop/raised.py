from flask import request
from flask_restx import Namespace, Resource
from werkzeug.exceptions import NotFound

from .errors import ERRORS, GoneError, check

ns = Namespace("raised", path="/raised")


def failing() -> bool:
    return request.args.get("fail") == "1"


@ns.route("/http")
class Http(Resource):
    def get(self):
        if failing():
            raise NotFound()
        return {"ok": True}


@ns.route("/subclass")
class Subclass(Resource):
    def get(self):
        if failing():
            raise GoneError()
        return {"ok": True}


@ns.route("/changed")
class Changed(Resource):
    def get(self):
        if failing():
            error = NotFound()
            error.code = 409
            raise error
        return {"ok": True}


@ns.route("/not-raised")
class NotRaised(Resource):
    def get(self):
        error = NotFound()
        return {"message": error.description}


@ns.route("/table")
class FromTable(Resource):
    def get(self):
        failure = ERRORS.get(request.args.get("kind", ""))
        if failure is not None:
            raise failure()
        return {"ok": True}


@ns.route("/argument")
class Argument(Resource):
    def get(self):
        check(not failing(), GoneError())
        return {"ok": True}


@ns.route("/plain")
class Plain(Resource):
    def get(self):
        if failing():
            raise RuntimeError("no database")
        return {"ok": True}
