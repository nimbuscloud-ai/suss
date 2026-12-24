import os

from flask_restx import Api, Namespace, Resource


def _mount_by_prefix(api: Api, prefix: str, name: str) -> None:
    ns = Namespace(name)

    @ns.route("/item")
    class Item(Resource):
        def get(self):
            return {"prefix": prefix}

    api.add_namespace(ns, path=prefix)


def _mount_default_collection(api: Api, key: str | None = None) -> None:
    if key is None:
        key = "orders"

    @api.route(f"/default/{key}", endpoint=f"default_{key}")
    class DefaultCollection(Resource):
        def get(self):
            return {"key": key}


def _mount_explicit_collection(api: Api, key: str | None = None) -> None:
    if key is None:
        key = "orders"

    @api.route(f"/default/{key}", endpoint=f"default_{key}")
    class ExplicitCollection(Resource):
        def get(self):
            return {"key": key}


def register_namespace_variables(api: Api) -> None:
    # Namespace reassigned between two routes; only the second is added.
    ns = Namespace("reassign_dropped")

    @ns.route("/dropped")
    class Dropped(Resource):
        def get(self):
            return {"dropped": True}

    ns = Namespace("reassign_kept")

    @ns.route("/kept")
    class Kept(Resource):
        def get(self):
            return {"kept": True}

    api.add_namespace(ns, path="/reassign")

    # Namespace reassigned between two routes; both added.
    both = Namespace("both_first")

    @both.route("/a")
    class RouteA(Resource):
        def get(self):
            return {"route": "a"}

    api.add_namespace(both, path="/reassign-first")

    both = Namespace("both_second")

    @both.route("/b")
    class RouteB(Resource):
        def get(self):
            return {"route": "b"}

    api.add_namespace(both, path="/reassign-second")

    # Namespace reassigned only inside an if, with literal mount paths.
    kept_if = Namespace("if_kept_first")

    @kept_if.route("/base")
    class KeptBase(Resource):
        def get(self):
            return {"from": "base"}

    if os.environ.get("FORCE_REPLACE") == "1":
        kept_if = Namespace("if_kept_alt")

    @kept_if.route("/after-if")
    class KeptAfterIf(Resource):
        def get(self):
            return {"from": "after-if"}

    api.add_namespace(kept_if, path="/if-kept")

    replaced_if = Namespace("if_replaced_first")

    @replaced_if.route("/base")
    class ReplacedBase(Resource):
        def get(self):
            return {"from": "base"}

    if os.environ.get("KEEP_ORIGINAL") != "1":
        replaced_if = Namespace("if_replaced_alt")

    @replaced_if.route("/after-if")
    class ReplacedAfterIf(Resource):
        def get(self):
            return {"from": "after-if"}

    api.add_namespace(replaced_if, path="/if-replaced")

    # Helper mounting a Namespace under a path parameter, called twice with different paths.
    _mount_by_prefix(api, "/param-a", "param_a")
    _mount_by_prefix(api, "/param-b", "param_b")

    # Namespaces added in a loop using route decorators.
    for seg in ("alpha", "beta"):
        loop_ns = Namespace(f"loop_{seg}")

        @loop_ns.route("/ping")
        class Ping(Resource):
            seg_value = seg

            def get(self):
                return {"seg": self.seg_value}

        api.add_namespace(loop_ns, path=f"/loop/{seg}")

    # Default assignment on a route key, one helper per call so the fallback runs in isolation.
    _mount_default_collection(api)
    _mount_explicit_collection(api, "tickets")

    # Path key written twice before registering.
    route_key = "stale"
    route_key = "fresh"

    @api.route(f"/double-key/{route_key}")
    class DoubleKey(Resource):
        def get(self):
            return {"route_key": route_key}

    # Closure reassigns namespace variable via nonlocal when called vs uncalled.
    resettable = Namespace("reset_first")

    def reset() -> None:
        nonlocal resettable
        resettable = Namespace("reset_second")

    @resettable.route("/a")
    class ResetA(Resource):
        def get(self):
            return {"part": "a"}

    reset()

    @resettable.route("/b")
    class ResetB(Resource):
        def get(self):
            return {"part": "b"}

    api.add_namespace(resettable, path="/reset")

    uncalled = Namespace("uncalled_first")

    def never_called() -> None:
        nonlocal uncalled
        uncalled = Namespace("uncalled_second")

    _ = never_called

    @uncalled.route("/a")
    class UncalledA(Resource):
        def get(self):
            return {"part": "a"}

    @uncalled.route("/b")
    class UncalledB(Resource):
        def get(self):
            return {"part": "b"}

    api.add_namespace(uncalled, path="/uncalled-reset")
