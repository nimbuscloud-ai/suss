from flask import Blueprint
from flask_restx import Api

cross_bp = Blueprint("cross_order", __name__)
cross_api = Api(cross_bp)
