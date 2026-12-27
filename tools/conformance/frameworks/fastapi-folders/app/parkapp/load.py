import importlib
import pkgutil


def include_all(target, package):
    for found in pkgutil.iter_modules(package.__path__):
        module = importlib.import_module(f"{package.__name__}.{found.name}")
        router = getattr(module, "router", None)
        if router is not None:
            target.include_router(router, prefix=f"/gates/{found.name}")
