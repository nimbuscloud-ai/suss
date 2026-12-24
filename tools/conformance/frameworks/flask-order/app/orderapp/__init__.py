from flask import Blueprint, Flask, jsonify, request
from flask_restx import Api, Resource

from .cross_index import cross_bp
from .part1_blueprints import register_part1_blueprints
from .part1_handlers import register_part1_handlers
from .part2_registrations import register_part2


class AppBoomError(Exception):
    pass


def create_app() -> Flask:
    app = Flask(__name__)
    api = Api(app)
    register_part1_blueprints(api)
    register_part1_handlers(api)
    register_part2(app)
    app.register_blueprint(cross_bp, url_prefix="/cross-file")

    # App-level before_request registered after route still runs for it.
    @api.route("/app-before/item")
    class AppBeforeItem(Resource):
        def get(self):
            return {"app_before": True}

    @app.before_request
    def guard_app_before():
        if request.path.startswith("/app-before/"):
            if request.headers.get("x-token") != "ok":
                return jsonify({"error": "token required"}), 401

    # App-level errorhandler vs blueprint-level errorhandler for the same exception class.
    @api.errorhandler(AppBoomError)
    def handle_app_boom(_err):
        return {"error": "app"}, 502

    @api.route("/err-scope/app")
    class ErrScopeApp(Resource):
        def get(self):
            if request.args.get("fail") == "1":
                raise AppBoomError("boom")
            return {"ok": True}

    err_scope = Blueprint("err_scope", __name__)
    err_scope_api = Api(err_scope)

    @err_scope_api.errorhandler(AppBoomError)
    def handle_bp_boom(_err):
        return {"error": "blueprint"}, 503

    @err_scope_api.route("/bp")
    class ErrScopeBp(Resource):
        def get(self):
            if request.args.get("fail") == "1":
                raise AppBoomError("boom")
            return {"ok": True}

    app.register_blueprint(err_scope, url_prefix="/err-scope")
    return app
