from flask import Blueprint, Flask, jsonify, request
from flask_restx import Api, Resource

from .cross_index import cross_bp
from .handler_values import register_handler_values
from .namespace_variables import register_namespace_variables
from .registration_order import register_order_cases


class AppBoomError(Exception):
    pass


def create_app() -> Flask:
    app = Flask(__name__)
    api = Api(app)
    register_namespace_variables(api)
    register_handler_values(api)
    register_order_cases(app)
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
                return jsonify({"error": "middleware rejected"}), 419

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
