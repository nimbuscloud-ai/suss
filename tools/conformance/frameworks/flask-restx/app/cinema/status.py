from flask_restx import Resource


class Health(Resource):
    def get(self):
        return {"ok": True}


class DeskStatus(Resource):
    def get(self):
        return {"open": True}


class BoxOffice(DeskStatus):
    """The desk by the door."""


class SnackBar(DeskStatus):
    """The desk by the stairs."""


STATUS_ROUTES = [
    (BoxOffice, "/box-office"),
    (SnackBar, "/snack-bar"),
]
