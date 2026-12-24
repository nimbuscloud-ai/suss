from flask import request
from flask_restx import Api, Resource


def _load_item(item_id: str | None) -> dict[str, str]:
    if item_id == "missing":
        raise RuntimeError("item missing")
    return {"id": item_id or "1"}


class Reply:
    def __init__(self) -> None:
        self.status = 400


class Created(Reply):
    def __init__(self) -> None:
        super().__init__()
        self.status = 201


def register_handler_values(api: Api) -> None:
    @api.route("/if-status")
    class IfStatus(Resource):
        def get(self):
            code = 200
            if request.args.get("alt") == "1":
                code = 202
            return {"code": code}, code

    @api.route("/loop-status")
    class LoopStatus(Resource):
        def get(self):
            code = 200
            raw = request.args.get("items", "")
            for item in [part for part in raw.split(",") if part]:
                if item == "warn":
                    code = 202
                if item == "bad":
                    code = 422
            return {"code": code}, code

    @api.route("/default-status")
    class DefaultStatus(Resource):
        def get(self):
            code = 201 if request.args.get("created") == "1" else None
            if code is None:
                code = 200
            return {"code": code}, code

    @api.route("/overwrite-status")
    class OverwriteStatus(Resource):
        def get(self):
            code = 400
            code = 201
            return {"code": code}, code

    @api.route("/overwrite-both-arms")
    class OverwriteBothArms(Resource):
        def get(self):
            code = 500
            if request.args.get("mode") == "new":
                code = 201
            else:
                code = 200
            return {"code": code}, code

    @api.route("/overwrite-key")
    class OverwriteKey(Resource):
        def get(self):
            tier = "guest"
            tier = "member"
            if tier == "guest":
                return {"error": "forbidden"}, 403
            return {"tier": tier}, 200

    @api.route("/arm-ends")
    class ArmEnds(Resource):
        def get(self):
            code = 200
            if request.headers.get("x-allow") != "1":
                code = 403
                return {"error": "denied"}, code
            return {"ok": True}, code

    @api.route("/try-catch")
    class TryCatch(Resource):
        def get(self):
            code = 500
            try:
                _load_item(request.args.get("id"))
                code = 200
            except RuntimeError:
                pass
            return {"code": code}, code

    @api.route("/try-finally")
    class TryFinally(Resource):
        def get(self):
            code = 500
            try:
                _load_item(request.args.get("id"))
                code = 200
            except RuntimeError:
                code = 502
            finally:
                code = 202
            return {"code": code}, code

    @api.route("/subclass-field")
    class SubclassField(Resource):
        def get(self):
            reply = Created()
            return {"status": reply.status}, reply.status
