import os

from flask import Blueprint, Flask, request
from flask_restx import Api, Resource

from .guards import attach_member, check_member, require_role, require_token


class BoomError(Exception):
    pass


class AppBoomError(Exception):
    pass


def _mount_optional_guard(app: Flask, prefix: str, name: str, enforce: bool) -> None:
    bp = Blueprint(name, __name__)
    bp_api = Api(bp)
    if enforce:
        bp.before_request(require_token)

    @bp_api.route("/secret")
    class Secret(Resource):
        def get(self):
            return {"prefix": prefix}

    app.register_blueprint(bp, url_prefix=prefix)


def register_part2(app: Flask, api: Api) -> None:
    # Blueprint before_request registered AFTER a route still runs for that route.
    hook_after = Blueprint("hook_after", __name__)
    hook_after_api = Api(hook_after)

    @hook_after_api.route("/item")
    class HookAfterItem(Resource):
        def get(self):
            return {"hook": "after"}

    hook_after.before_request(require_token)
    app.register_blueprint(hook_after, url_prefix="/bp-hook-after")

    # Multiple blueprint before_request hooks run in registration order.
    hook_order = Blueprint("hook_order", __name__)
    hook_order_api = Api(hook_order)
    hook_order.before_request(require_token)
    hook_order.before_request(require_role)

    @hook_order_api.route("/item")
    class HookOrderItem(Resource):
        def get(self):
            return {"ok": True}

    app.register_blueprint(hook_order, url_prefix="/bp-hook-order")

    # g writer before_request before vs after reader before_request.
    g_ok = Blueprint("g_ok", __name__)
    g_ok_api = Api(g_ok)
    g_ok.before_request(attach_member)
    g_ok.before_request(check_member)

    @g_ok_api.route("/item")
    class GOkItem(Resource):
        def get(self):
            return {"ok": True}

    app.register_blueprint(g_ok, url_prefix="/bp-g-ok")

    g_reversed = Blueprint("g_reversed", __name__)
    g_reversed_api = Api(g_reversed)
    g_reversed.before_request(check_member)
    g_reversed.before_request(attach_member)

    @g_reversed_api.route("/item")
    class GReversedItem(Resource):
        def get(self):
            return {"ok": True}

    app.register_blueprint(g_reversed, url_prefix="/bp-g-reversed")

    # Sibling blueprint without before_request does not inherit another blueprint's hook.
    sibling = Blueprint("sibling", __name__)
    sibling_api = Api(sibling)

    @sibling_api.route("/item")
    class SiblingItem(Resource):
        def get(self):
            return {"sibling": True}

    app.register_blueprint(sibling, url_prefix="/bp-sibling")

    # App-level before_request registered after route still runs for it.
    @api.route("/app-before/item")
    class AppBeforeItem(Resource):
        def get(self):
            return {"app_before": True}

    @app.before_request
    def guard_app_before():
        if request.path.startswith("/app-before/"):
            return require_token()
        return None

    # Conditional blueprint before_request.
    _mount_optional_guard(app, "/cond-on", "cond_on", True)
    _mount_optional_guard(app, "/cond-off", "cond_off", False)

    cond_env = Blueprint("cond_env", __name__)
    cond_env_api = Api(cond_env)
    if os.environ.get("DISABLE_GUARD") != "1":
        cond_env.before_request(require_token)

    @cond_env_api.route("/secret")
    class CondEnvSecret(Resource):
        def get(self):
            return {"env": True}

    app.register_blueprint(cond_env, url_prefix="/cond-env")

    # Error handlers: before route, after route, overridden on same api, blueprint api vs app api.
    err_before = Blueprint("err_before", __name__)
    err_before_api = Api(err_before)

    @err_before_api.errorhandler(BoomError)
    def handle_before(_err):
        return {"error": "before"}, 502

    @err_before_api.route("/item")
    class ErrBeforeItem(Resource):
        def get(self):
            if request.args.get("fail") == "1":
                raise BoomError("boom")
            return {"ok": True}

    app.register_blueprint(err_before, url_prefix="/err-before")

    err_after = Blueprint("err_after", __name__)
    err_after_api = Api(err_after)

    @err_after_api.route("/item")
    class ErrAfterItem(Resource):
        def get(self):
            if request.args.get("fail") == "1":
                raise BoomError("boom")
            return {"ok": True}

    @err_after_api.errorhandler(BoomError)
    def handle_after(_err):
        return {"error": "after"}, 503

    app.register_blueprint(err_after, url_prefix="/err-after")

    err_override = Blueprint("err_override", __name__)
    err_override_api = Api(err_override)

    @err_override_api.errorhandler(BoomError)
    def handle_first(_err):
        return {"error": "first"}, 502

    @err_override_api.route("/item")
    class ErrOverrideItem(Resource):
        def get(self):
            if request.args.get("fail") == "1":
                raise BoomError("boom")
            return {"ok": True}

    @err_override_api.errorhandler(BoomError)
    def handle_second(_err):
        return {"error": "second"}, 503

    app.register_blueprint(err_override, url_prefix="/err-override")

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
