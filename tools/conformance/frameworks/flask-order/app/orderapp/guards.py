from flask import g, jsonify, request


def require_token():
    if request.headers.get("x-token") != "ok":
        return jsonify({"error": "token required"}), 401
    return None


def require_role():
    if request.headers.get("x-role") != "admin":
        return jsonify({"error": "admin role required"}), 403
    return None


def attach_member():
    if request.headers.get("x-member") == "ada":
        g.member = "ada"
    return None


def check_member():
    if getattr(g, "member", None) is None:
        return jsonify({"error": "no member"}), 401
    return None
