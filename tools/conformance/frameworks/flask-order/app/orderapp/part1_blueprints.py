from flask_restx import Api, Namespace, Resource


def _mount_if_ns(api: Api, prefix: str, name: str, replace: bool) -> None:
    ns = Namespace(f"{name}_first")

    @ns.route("/base")
    class BaseRoute(Resource):
        def get(self):
            return {"from": "base"}

    if replace:
        ns = Namespace(f"{name}_alt")

    @ns.route("/after-if")
    class AfterIf(Resource):
        def get(self):
            return {"from": "after-if"}

    api.add_namespace(ns, path=prefix)


def _mount_collection(api: Api, key: str | None = None) -> None:
    if key is None:
        key = "orders"

    class Collection(Resource):
        def get(self):
            return {"key": key}

    api.add_resource(Collection, f"/default/{key}", endpoint=f"default_{key}")


def register_part1_blueprints(api: Api) -> None:
    # 1. Namespace reassigned between two routes; only the second is added.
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

    # 2. Namespace reassigned between two routes; both added.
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

    # 3. Namespace reassigned only inside an if.
    _mount_if_ns(api, "/if-kept", "if_kept", False)
    _mount_if_ns(api, "/if-replaced", "if_replaced", True)

    # 4. Namespaces added in a loop.
    for seg in ("alpha", "beta"):
        loop_ns = Namespace(f"loop_{seg}")

        class Ping(Resource):
            seg_value = seg

            def get(self):
                return {"seg": self.seg_value}

        loop_ns.add_resource(Ping, "/ping", endpoint=f"ping_{seg}")
        api.add_namespace(loop_ns, path=f"/loop/{seg}")

    # 5. Default assignment on a route key.
    _mount_collection(api)
    _mount_collection(api, "tickets")

    # 6. Path key written twice before registering.
    route_key = "stale"
    route_key = "fresh"

    @api.route(f"/double-key/{route_key}")
    class DoubleKey(Resource):
        def get(self):
            return {"route_key": route_key}

    # 7. Closure reassigns namespace variable via nonlocal when called vs uncalled.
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
