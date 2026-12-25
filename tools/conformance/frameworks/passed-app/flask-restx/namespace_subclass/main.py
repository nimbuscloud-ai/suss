from flask import Flask
from flask_restx import Api, Namespace, Resource


class ShopNamespace(Namespace):
    pass


app = Flask(__name__)
api = Api(app)
orders = Namespace("orders", path="/orders")
notes = ShopNamespace("notes", path="/notes")


@orders.route("")
class Orders(Resource):
    def get(self):
        return []


@notes.route("")
class Notes(Resource):
    def get(self):
        return []


api.add_namespace(orders)
api.add_namespace(notes)
