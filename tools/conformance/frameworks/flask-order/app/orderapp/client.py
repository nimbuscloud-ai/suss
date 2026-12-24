import os

import requests

BASE = os.environ.get("ORDER_URL", "http://127.0.0.1:5000")


def get_reassign_kept():
    return requests.get(f"{BASE}/reassign/kept").json()


def get_reassign_first():
    return requests.get(f"{BASE}/reassign-first/a").json()


def get_reassign_second():
    return requests.get(f"{BASE}/reassign-second/b").json()


def get_if_kept_base():
    return requests.get(f"{BASE}/if-kept/base").json()


def get_if_kept_after():
    return requests.get(f"{BASE}/if-kept/after-if").json()


def get_if_replaced_after():
    return requests.get(f"{BASE}/if-replaced/after-if").json()


def get_param_a():
    return requests.get(f"{BASE}/param-a/item").json()


def get_param_b():
    return requests.get(f"{BASE}/param-b/item").json()


def get_loop_alpha():
    return requests.get(f"{BASE}/loop/alpha/ping").json()


def get_loop_beta():
    return requests.get(f"{BASE}/loop/beta/ping").json()


def get_default_orders():
    return requests.get(f"{BASE}/default/orders").json()


def get_default_tickets():
    return requests.get(f"{BASE}/default/tickets").json()


def get_double_key_fresh():
    return requests.get(f"{BASE}/double-key/fresh").json()


def get_reset_b():
    return requests.get(f"{BASE}/reset/b").json()


def get_uncalled_reset_a():
    return requests.get(f"{BASE}/uncalled-reset/a").json()


def get_uncalled_reset_b():
    return requests.get(f"{BASE}/uncalled-reset/b").json()


def get_if_status(alt: str):
    resp = requests.get(f"{BASE}/if-status?alt={alt}")
    if resp.status_code == 202:
        return "accepted"
    return resp.json()


def get_loop_status(items: str):
    resp = requests.get(f"{BASE}/loop-status?items={items}")
    if resp.status_code == 422:
        return "invalid"
    if resp.status_code == 202:
        return "warn"
    return resp.json()


def get_default_status(created: str):
    resp = requests.get(f"{BASE}/default-status?created={created}")
    if resp.status_code == 201:
        return "created"
    return resp.json()


def get_overwrite_status():
    resp = requests.get(f"{BASE}/overwrite-status")
    if resp.status_code == 201:
        return resp.json()
    return None


def get_overwrite_both_arms(mode: str):
    resp = requests.get(f"{BASE}/overwrite-both-arms?mode={mode}")
    if resp.status_code == 201:
        return "new"
    return resp.json()


def get_overwrite_key():
    return requests.get(f"{BASE}/overwrite-key").json()


def get_arm_ends(allow: str):
    resp = requests.get(f"{BASE}/arm-ends", headers={"x-allow": allow})
    if resp.status_code == 403:
        return None
    return resp.json()


def get_try_catch(item_id: str):
    resp = requests.get(f"{BASE}/try-catch?id={item_id}")
    if resp.status_code == 500:
        return None
    return resp.json()


def get_try_finally(item_id: str):
    resp = requests.get(f"{BASE}/try-finally?id={item_id}")
    if resp.status_code == 202:
        return resp.json()
    return None


def get_subclass_field():
    resp = requests.get(f"{BASE}/subclass-field")
    if resp.status_code == 201:
        return resp.json()
    return None


def get_bp_hook_after(token: str):
    resp = requests.get(f"{BASE}/bp-hook-after/item", headers={"x-token": token})
    if resp.status_code == 401:
        return None
    return resp.json()


def get_bp_hook_order(token: str, role: str):
    resp = requests.get(
        f"{BASE}/bp-hook-order/item", headers={"x-token": token, "x-role": role}
    )
    if resp.status_code in (401, 403):
        return None
    return resp.json()


def get_bp_g_ok(member: str):
    resp = requests.get(f"{BASE}/bp-g-ok/item", headers={"x-member": member})
    if resp.status_code == 401:
        return None
    return resp.json()


def get_bp_g_reversed(member: str):
    resp = requests.get(f"{BASE}/bp-g-reversed/item", headers={"x-member": member})
    if resp.status_code == 401:
        return None
    return resp.json()


def get_bp_sibling():
    return requests.get(f"{BASE}/bp-sibling/item").json()


def get_app_before(token: str):
    resp = requests.get(f"{BASE}/app-before/item", headers={"x-token": token})
    if resp.status_code == 419:
        return None
    return resp.json()


def get_cond_on(token: str):
    resp = requests.get(f"{BASE}/cond-on/secret", headers={"x-token": token})
    if resp.status_code == 401:
        return None
    return resp.json()


def get_cond_off():
    return requests.get(f"{BASE}/cond-off/secret").json()


def get_cond_env(token: str):
    resp = requests.get(f"{BASE}/cond-env/secret", headers={"x-token": token})
    if resp.status_code == 401:
        return None
    return resp.json()


def get_cross_early(token: str):
    resp = requests.get(f"{BASE}/cross-file/early", headers={"x-token": token})
    if resp.status_code == 401:
        return None
    return resp.json()


def get_cross_late(token: str):
    resp = requests.get(f"{BASE}/cross-file/late", headers={"x-token": token})
    if resp.status_code == 401:
        return None
    return resp.json()


def get_err_before(fail: str):
    resp = requests.get(f"{BASE}/err-before/item?fail={fail}")
    if resp.status_code == 502:
        return None
    return resp.json()


def get_err_after(fail: str):
    resp = requests.get(f"{BASE}/err-after/item?fail={fail}")
    if resp.status_code == 503:
        return None
    return resp.json()


def get_err_override(fail: str):
    resp = requests.get(f"{BASE}/err-override/item?fail={fail}")
    if resp.status_code == 503:
        return None
    return resp.json()


def get_err_scope_app(fail: str):
    resp = requests.get(f"{BASE}/err-scope/app?fail={fail}")
    if resp.status_code == 502:
        return None
    return resp.json()


def get_err_scope_bp(fail: str):
    resp = requests.get(f"{BASE}/err-scope/bp?fail={fail}")
    if resp.status_code == 503:
        return None
    return resp.json()
