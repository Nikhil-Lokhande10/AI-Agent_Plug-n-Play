"""Wingman identity bridge: reference code for the HOST application's backend (Python 3.9+).

docs/contracts/identity-v1.md. Needs PyJWT >= 2.8 (MIT) and cryptography (Apache-2.0 / BSD).

Your backend has already signed the user in. It calls sign_assertion() and returns the result to
your page, which hands it to Wingman. Never accept the user, tenant or roles from the browser:
take them from your own server-side session.
"""

import time
import uuid

import jwt  # PyJWT

ASSERTION_TYPE = "wingman-assertion+jwt"


def sign_assertion(private_key_pem, kid, issuer, audience, user, tenant, roles, now_seconds=None):
    """Sign a 5-minute, single-use identity assertion with an Ed25519 key (PKCS#8 PEM)."""
    iat = int(now_seconds if now_seconds is not None else time.time())
    claims = {
        "iss": issuer,
        "aud": audience,  # agent:{projectId}:{environment}
        "sub": user,
        "tenant": tenant,
        "roles": list(roles),
        "jti": str(uuid.uuid4()),
        "iat": iat,
        "exp": iat + 300,
    }
    return jwt.encode(claims, private_key_pem, algorithm="EdDSA", headers={"kid": kid, "typ": ASSERTION_TYPE})


# Example (Flask), behind your own sign-in:
#
#   @app.get("/wingman/assertion")
#   @login_required
#   def wingman_assertion():
#       token = sign_assertion(KEY_PEM, "host-2026-12", "https://app.example.com", "agent:my-project:prod",
#                              current_user.id, current_user.tenant_slug, current_user.roles)
#       return {"assertion": token}, 200, {"Cache-Control": "no-store"}

if __name__ == "__main__":
    import json
    import sys

    # Used by the Wingman test suite: sign with the arguments given as one JSON object on stdin.
    a = json.load(sys.stdin)
    print(sign_assertion(**a))
