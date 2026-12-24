import os

from flask import Blueprint, Flask, request
from flask_restx import Api, Resource

from .guards import attach_member, check_member, require_role, require_token


class BeforeBoomError(Exception):
    pass


class AfterBoomError(Exception):
    pass


class OverrideBoomError(Exception):
    pass


def register_order_cases(app: Flask) -> None:
    # Blueprint before_request registered after a route still runs for that route.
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

    # Conditional blueprint before_request hooks under literal url_prefixes.
    cond_on = Blueprint("cond_on", __name__)
    cond_on_api = Api(cond_on)
    if os.environ.get("SKIP_COND_ON") != "1":
        cond_on.before_request(require_token)

    @cond_on_api.route("/secret")
    class CondOnSecret(Resource):
        def get(self):
            return {"cond": "on"}

    app.register_blueprint(cond_on, url_prefix="/cond-on")

    cond_off = Blueprint("cond_off", __name__)
    cond_off_api = Api(cond_off)
    if os.environ.get("ENABLE_COND_OFF") == "1":
        cond_off.before_request(require_token)

    @cond_off_api.route("/secret")
    class CondOffSecret(Resource):
        def get(self):
            return {"cond": "off"}

    app.register_blueprint(cond_off, url_prefix="/cond-off")

    cond_env = Blueprint("cond_env", __name__)
    cond_env_api = Api(cond_env)
    if os.environ.get("DISABLE_GUARD") != "1":
        cond_env.before_request(require_token)

    @cond_env_api.route("/secret")
    class CondEnvSecret(Resource):
        def get(self):
            return {"env": True}

    app.register_blueprint(cond_env, url_prefix="/cond-env")

    # Error handlers: one exception class per blueprint (before, after, and overridden).
    err_before = Blueprint("err_before", __name__)
    err_before_api = Api(err_before)

    @err_before_api.errorhandler(BeforeBoomError)
    def handle_before(_err):
        return {"error": "before"}, 502

    @err_before_api.route("/item")
    class ErrBeforeItem(Resource):
        def get(self):
            if request.args.get("fail") == "1":
                raise BeforeBoomError("boom")
            return {"ok": True}

    app.register_blueprint(err_before, url_prefix="/err-before")

    err_after = Blueprint("err_after", __name__)
    err_after_api = Api(err_after)

    @err_after_api.route("/item")
    class ErrAfterItem(Resource):
        def get(self):
            if request.args.get("fail") == "1":
                raise AfterBoomError("boom")
            return {"ok": True}

    @err_after_api.errorhandler(AfterBoomError)
    def handle_after(_err):
        return {"error": "after"}, 503

    app.register_blueprint(err_after, url_prefix="/err-after")

    err_override = Blueprint("err_override", __name__)
    err_override_api = Api(err_override)

    @err_override_api.errorhandler(OverrideBoomError)
    def handle_first(_err):
        return {"error": "first"}, 502

    @err_override_api.route("/item")
    class ErrOverrideItem(Resource):
        def get(self):
            if request.args.get("fail") == "1":
                raise OverrideBoomError("boom")
            return {"ok": True}

    @err_override_api.errorhandler(OverrideBoomError)
    def handle_second(_err):
        return {"error": "second"}, 503

    app.register_blueprint(err_override, url_prefix="/err-override")
