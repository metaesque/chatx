"""Cross-platform ChelaX HTTP bridge server subpackage with zero todo dependency."""

import sys
from importlib import import_module
from types import ModuleType
from typing import Any

__all__ = [
    "AliasCliController",
    "WorkspacePaths",
    "PortableStager",
    "ProcessRunner",
    "TodoPluginHook",
    "HarnessRoute",
    "BridgeHandler",
    "ServiceLifecycle",
]


def _bindExportedClasses() -> None:
    """Eagerly export available server classes without submodule shadowing."""
    pkg_globals = globals()
    for sym in __all__:
        try:
            mod = import_module(f".{sym}", __name__)
        except ModuleNotFoundError as exc:
            if exc.name == f"{__name__}.{sym}":
                continue
            raise
        if hasattr(mod, sym):
            pkg_globals[sym] = getattr(mod, sym)
    for sym in __all__:
        mod = sys.modules.get(f"{__name__}.{sym}")
        if isinstance(mod, ModuleType) and hasattr(mod, sym):
            pkg_globals[sym] = getattr(mod, sym)


_bindExportedClasses()


def __getattr__(name: str) -> Any:
    """Resolve exported server classes and prevent submodule shadowing."""
    if name in __all__:
        mod = import_module(f".{name}", __name__)
        cls_obj = getattr(mod, name)
        globals()[name] = cls_obj
        return cls_obj
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
