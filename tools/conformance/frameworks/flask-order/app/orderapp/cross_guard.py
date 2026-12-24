from .cross_bp import cross_bp
from .guards import require_token

cross_bp.before_request(require_token)
