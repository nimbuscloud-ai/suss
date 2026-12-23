from flask import Blueprint, Flask, request
from flask_restx import Api

from .films import api as films
from .kiosk import api as kiosk
from .screens import api as screens
from .status import Health, STATUS_ROUTES


def create_app():
    app = Flask(__name__)
    blueprint = Blueprint("api", __name__, url_prefix="/api/v1")
    api = Api(blueprint, title="Cinema")

    api.add_namespace(films)
    api.add_namespace(screens, path="/rooms")
    api.add_resource(Health, "/health", "/healthz")
    for resource, url in STATUS_ROUTES:
        api.add_resource(resource, url)

    app.register_blueprint(blueprint)
    kiosk.init_app(app)

    @app.before_request
    def refuse_banned_visitors():
        if request.headers.get("X-Banned"):
            return {"message": "Not tonight"}, 403

    return app
