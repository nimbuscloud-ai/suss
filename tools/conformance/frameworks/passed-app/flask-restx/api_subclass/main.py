from flask import Flask
from flask_restx import Api, Resource


class ShopApi(Api):
    pass


app = Flask(__name__)
api = ShopApi(app)


@api.route("/orders")
class Orders(Resource):
    def get(self):
        return []
