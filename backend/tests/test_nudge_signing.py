"""The wake-up call to an outside assistant: signed for a `whsec_` key, bearer otherwise."""

import base64
import hashlib
import hmac

from app.modules.pa.adapters import nudge_headers


def test_plain_key_is_sent_as_bearer_token():
    assert nudge_headers("abc", "{}")["Authorization"] == "Bearer abc"


def test_signing_secret_signs_id_timestamp_and_body():
    secret = base64.b64encode(b"0123456789abcdef").decode()
    headers = nudge_headers(f"whsec_{secret}", '{"op":"notify"}', message_id="msg_1", timestamp=1700000000)
    expected = hmac.new(b"0123456789abcdef", b'msg_1.1700000000.{"op":"notify"}', hashlib.sha256).digest()
    assert headers["webhook-signature"] == "v1," + base64.b64encode(expected).decode()
    assert headers["webhook-id"] == "msg_1" and headers["webhook-timestamp"] == "1700000000"
    assert "Authorization" not in headers
