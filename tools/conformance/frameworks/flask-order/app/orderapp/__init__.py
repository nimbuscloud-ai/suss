from flask import Flask
from flask_restx import Api

from .cross_index import cross_bp
from .part1_blueprints import register_part1_blueprints
from .part1_handlers import register_part1_handlers
from .part2_registrations import register_part2


def create_app() -> Flask:
    app = Flask(__name__)
    api = Api(app)
    register_part1_blueprints(api)
    register_part1_handlers(api)
    register_part2(app, api)
    app.register_blueprint(cross_bp, url_prefix="/cross-file")
    return app
