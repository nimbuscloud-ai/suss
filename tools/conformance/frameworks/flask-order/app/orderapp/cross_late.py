from flask_restx import Resource

from .cross_bp import cross_api


@cross_api.route("/late")
class CrossLate(Resource):
    def get(self):
        return {"cross": "late"}
