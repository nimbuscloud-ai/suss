from fastapi import Depends

from .cross_router import cross_router
from .guards import require_token

cross_router.dependencies.append(Depends(require_token))
