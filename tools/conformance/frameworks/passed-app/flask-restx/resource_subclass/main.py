from flask import Flask
from flask_restx import Api, Resource


class ShopResource(Resource):
    pass


app = Flask(__name__)
api = Api(app)


@api.route("/orders")
class Orders(Resource):
    def get(self):
        return []


@api.route("/notes")
class Notes(ShopResource):
    def get(self):
        return []
