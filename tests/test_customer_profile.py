"""Customer Profile: GET/PUT /api/customers/profile and Google sign-in preservation."""
import io

from tests.helpers import DEMO_CUSTOMER, DEMO_WORKER, login, register

PROFILE = "/api/customers/profile"
PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
GOOGLE_PHOTO = "https://lh3.googleusercontent.com/a/test-photo"


def google_sign_in(client, email="gcustomer@example.com", name="Google Customer", photo=GOOGLE_PHOTO):
    response = client.post(
        "/api/auth/google",
        json={"email": email, "name": name, "role": "customer", "uid": "uid-" + email, "photo_url": photo},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    return {"Authorization": f"Bearer {body['access_token']}"}, body["user"]


def upload_photo(client, headers):
    response = client.post(
        "/api/upload", files={"file": ("me.png", io.BytesIO(PNG_BYTES), "image/png")}, headers=headers
    )
    assert response.status_code == 200, response.text
    return response.json()["url"]


def registered_customer(client, **overrides):
    payload = {"name": "Asha Verma", "phone": "9000000101", "password": "secret123", "email": "asha@example.com"}
    payload.update(overrides)
    response = register(client, **payload)
    assert response.status_code == 200, response.text
    body = response.json()
    return {"Authorization": f"Bearer {body['access_token']}"}, body["user"]


def test_registered_customer_profile_is_prefilled(client):
    headers, _ = registered_customer(client)
    response = client.get(PROFILE, headers=headers)
    assert response.status_code == 200, response.text
    profile = response.json()
    assert profile["name"] == "Asha Verma"
    assert profile["phone"] == "9000000101"
    assert profile["phone_editable"] is False
    assert profile["email"] == "asha@example.com"
    assert profile["email_editable"] is False
    assert profile["auth_provider"] == "password"
    assert profile["mobile_number_missing"] is False
    assert "password" not in profile and "password_hash" not in profile
    for field in ("profile_photo_url", "gender", "date_of_birth", "address", "city", "state", "pin_code"):
        assert profile[field] is None


def test_customer_saves_profile_and_it_persists_after_login(client):
    headers, _ = registered_customer(client)
    photo = upload_photo(client, headers)
    response = client.put(
        PROFILE,
        json={
            "name": "  Asha   K Verma ",
            "profile_photo_url": photo,
            "gender": "female",
            "date_of_birth": "1990-05-17",
            "address": "12, MG Road",
            "city": "Bengaluru",
            "state": "Karnataka",
            "pin_code": "560001",
        },
        headers=headers,
    )
    assert response.status_code == 200, response.text
    saved = response.json()
    assert saved["name"] == "Asha K Verma"
    assert saved["profile_photo_url"] == photo

    # New session: same details, and the new name/photo appear on the account itself
    headers2, user = login(client, {"phone": "9000000101", "password": "secret123"})
    assert user["name"] == "Asha K Verma"
    assert user["profile_photo_url"] == photo
    assert client.get("/api/auth/me", headers=headers2).json()["name"] == "Asha K Verma"
    profile = client.get(PROFILE, headers=headers2).json()
    assert {k: profile[k] for k in ("gender", "date_of_birth", "address", "city", "state", "pin_code")} == {
        "gender": "female", "date_of_birth": "1990-05-17", "address": "12, MG Road",
        "city": "Bengaluru", "state": "Karnataka", "pin_code": "560001",
    }

    # Optional fields can be cleared again, and the picture removed
    response = client.put(
        PROFILE, json={"gender": "", "date_of_birth": None, "city": "", "profile_photo_url": None}, headers=headers2
    )
    assert response.status_code == 200, response.text
    cleared = response.json()
    assert cleared["gender"] is None and cleared["date_of_birth"] is None and cleared["city"] is None
    assert cleared["profile_photo_url"] is None
    assert cleared["state"] == "Karnataka"


def test_registered_mobile_and_email_cannot_be_changed(client):
    headers, _ = registered_customer(client)
    response = client.put(PROFILE, json={"phone": "9000000999"}, headers=headers)
    assert response.status_code == 400
    assert "cannot be changed" in response.json()["detail"]
    response = client.put(PROFILE, json={"email": "other@example.com"}, headers=headers)
    assert response.status_code == 400
    # Sending the unchanged values back is fine
    response = client.put(PROFILE, json={"phone": "9000000101", "email": "ASHA@example.com"}, headers=headers)
    assert response.status_code == 200, response.text
    profile = client.get(PROFILE, headers=headers).json()
    assert profile["phone"] == "9000000101" and profile["email"] == "asha@example.com"


def test_customer_without_email_can_add_it_once(client):
    headers, _ = registered_customer(client, email=None, phone="9000000102")
    profile = client.get(PROFILE, headers=headers).json()
    assert profile["email"] is None and profile["email_editable"] is True

    # Already used by another account
    registered_customer(client, phone="9000000103", email="taken@example.com")
    response = client.put(PROFILE, json={"email": "Taken@example.com"}, headers=headers)
    assert response.status_code == 400
    assert "already registered" in response.json()["detail"]

    response = client.put(PROFILE, json={"email": "New.Mail@Example.com"}, headers=headers)
    assert response.status_code == 200, response.text
    assert response.json()["email"] == "new.mail@example.com"
    assert response.json()["email_editable"] is False
    response = client.put(PROFILE, json={"email": "again@example.com"}, headers=headers)
    assert response.status_code == 400


def test_profile_validation(client):
    headers, _ = registered_customer(client)
    bad_payloads = [
        {"name": "   "},
        {"name": "x" * 101},
        {"gender": "robot"},
        {"date_of_birth": "2999-01-01"},
        {"date_of_birth": "1990-02-30"},
        {"date_of_birth": "1800-01-01"},
        {"pin_code": "012345"},
        {"pin_code": "56001"},
        {"address": "a" * 301},
        {"role": "admin"},
        {"password": "newpass123"},
    ]
    for payload in bad_payloads:
        response = client.put(PROFILE, json=payload, headers=headers)
        assert response.status_code in (400, 422), (payload, response.status_code)
    # Photos must be files uploaded through the app
    for photo in ("https://evil.example.com/x.png", "/uploads/../server.py",
                  "/uploads/00000000-0000-0000-0000-000000000000.png"):
        response = client.put(PROFILE, json={"profile_photo_url": photo}, headers=headers)
        assert response.status_code == 400, photo
    profile = client.get(PROFILE, headers=headers).json()
    assert profile["name"] == "Asha Verma" and profile["pin_code"] is None


def test_profile_is_customer_only(client):
    assert client.get(PROFILE).status_code in (401, 403)
    worker_headers, _ = login(client, DEMO_WORKER)
    assert client.get(PROFILE, headers=worker_headers).status_code == 403
    assert client.put(PROFILE, json={"name": "Hacker"}, headers=worker_headers).status_code == 403


def test_demo_customer_profile(client):
    headers, user = login(client, DEMO_CUSTOMER)
    profile = client.get(PROFILE, headers=headers).json()
    assert profile["name"] == user["name"]
    assert profile["phone"] == "9876543210" and profile["phone_editable"] is False


def test_google_customer_profile_and_mobile_number(client):
    headers, user = google_sign_in(client)
    assert user["profile_photo_url"] == GOOGLE_PHOTO
    profile = client.get(PROFILE, headers=headers).json()
    assert profile["auth_provider"] == "google"
    assert profile["name"] == "Google Customer"
    assert profile["email"] == "gcustomer@example.com" and profile["email_editable"] is False
    assert profile["profile_photo_url"] == GOOGLE_PHOTO
    # The generated placeholder number is never shown as the customer's number
    assert profile["phone"] is None and profile["phone_editable"] is True
    assert profile["mobile_number_missing"] is True

    # A number already used by another account is refused
    response = client.put(PROFILE, json={"phone": "9876543210"}, headers=headers)
    assert response.status_code == 400
    response = client.put(PROFILE, json={"phone": "12345"}, headers=headers)
    assert response.status_code == 422

    response = client.put(PROFILE, json={"phone": "+91 90000 00201"}, headers=headers)
    assert response.status_code == 200, response.text
    saved = response.json()
    assert saved["phone"] == "9000000201"
    assert saved["phone_editable"] is False and saved["mobile_number_missing"] is False

    # Once saved, it is fixed
    response = client.put(PROFILE, json={"phone": "9000000202"}, headers=headers)
    assert response.status_code == 400
    assert client.get(PROFILE, headers=headers).json()["phone"] == "9000000201"


def test_google_sign_in_keeps_saved_profile(client):
    headers, _ = google_sign_in(client)
    photo = upload_photo(client, headers)
    response = client.put(
        PROFILE,
        json={"name": "Ravi Teja", "profile_photo_url": photo, "phone": "9000000301", "city": "Hyderabad"},
        headers=headers,
    )
    assert response.status_code == 200, response.text

    # Signing in with Google again brings the original Google name and picture
    headers2, user = google_sign_in(client, name="Google Customer", photo=GOOGLE_PHOTO + "-new")
    assert user["name"] == "Ravi Teja"
    assert user["profile_photo_url"] == photo
    assert user["phone"] == "9000000301"
    profile = client.get(PROFILE, headers=headers2).json()
    assert profile["name"] == "Ravi Teja"
    assert profile["profile_photo_url"] == photo
    assert profile["phone"] == "9000000301" and profile["phone_editable"] is False
    assert profile["city"] == "Hyderabad"


def test_google_sign_in_does_not_restore_removed_photo(client):
    headers, _ = google_sign_in(client, email="nophoto@example.com")
    response = client.put(PROFILE, json={"profile_photo_url": None}, headers=headers)
    assert response.status_code == 200, response.text
    headers2, user = google_sign_in(client, email="nophoto@example.com")
    assert user["profile_photo_url"] is None
    assert client.get(PROFILE, headers=headers2).json()["profile_photo_url"] is None


def test_google_sign_in_adds_photo_to_existing_account_without_one(client):
    registered_customer(client, phone="9000000401", email="both@example.com")
    headers, user = google_sign_in(client, email="both@example.com", name="Different Name")
    # The registered name and number stay; the Google picture fills the empty slot
    assert user["name"] == "Asha Verma"
    assert user["profile_photo_url"] == GOOGLE_PHOTO
    profile = client.get(PROFILE, headers=headers).json()
    assert profile["phone"] == "9000000401" and profile["phone_editable"] is False
    assert profile["auth_provider"] == "password"


def test_google_photo_must_be_https(client):
    _, user = google_sign_in(client, email="badphoto@example.com", photo="javascript:alert(1)")
    assert user["profile_photo_url"] is None


def test_legacy_google_account_placeholder_number_is_detected(client):
    """Google accounts created before this change have no phone_is_placeholder flag."""
    import server

    headers, user = google_sign_in(client, email="legacy@example.com")
    client.portal.call(
        server.db.users.update_one,
        {"id": user["id"]},
        {"$unset": {"phone_is_placeholder": "", "auth_provider": ""}},
    )
    profile = client.get(PROFILE, headers=headers).json()
    assert profile["phone"] is None and profile["phone_editable"] is True
    assert profile["auth_provider"] == "google"
