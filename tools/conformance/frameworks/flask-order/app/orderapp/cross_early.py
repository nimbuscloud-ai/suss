from flask_restx import Resource

from .cross_bp import cross_api


@cross_api.route("/early")
class CrossEarly(Resource):
    def get(self):
        return {"cross": "early"}
