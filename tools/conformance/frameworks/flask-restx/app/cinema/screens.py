from flask_restx import Namespace, Resource

api = Namespace("screens", description="The rooms")


class Screen(Resource):
    def get(self, number):
        return {"number": number, "seats": 90}


api.add_resource(Screen, "/<int:number>")
