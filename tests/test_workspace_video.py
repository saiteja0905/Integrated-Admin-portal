import server
from tests.helpers import DEMO_CUSTOMER, DEMO_WORKER, create_open_job, login, register


def _box(box_type, payload=b""):
    return (8 + len(payload)).to_bytes(4, "big") + box_type + payload


def make_mp4(seconds=10, timescale=1000, video=True, audio=True, moov_last=False):
    """Build a minimal MP4 container with an mvhd duration and track handlers."""
    mvhd = _box(
        b"mvhd",
        b"\x00\x00\x00\x00"
        + b"\x00" * 8
        + timescale.to_bytes(4, "big")
        + int(seconds * timescale).to_bytes(4, "big")
        + b"\x00" * 80,
    )

    def trak(handler):
        hdlr = _box(b"hdlr", b"\x00" * 8 + handler + b"\x00" * 12 + b"\x00")
        return _box(b"trak", _box(b"mdia", hdlr))

    tracks = (trak(b"vide") if video else b"") + (trak(b"soun") if audio else b"")
    moov = _box(b"moov", mvhd + tracks)
    ftyp = _box(b"ftyp", b"isom\x00\x00\x02\x00isomiso2mp41")
    mdat = _box(b"mdat", b"\x00" * 256)
    return ftyp + (mdat + moov if moov_last else moov + mdat)


def upload_video(client, headers, data, name="workspace.mp4"):
    return client.post(
        "/api/upload/video", files={"file": (name, data, "video/mp4")}, headers=headers
    )


def test_valid_video_upload_and_job_association(client):
    customer_headers, _ = login(client, DEMO_CUSTOMER)
    worker_headers, _ = login(client, DEMO_WORKER)

    response = upload_video(client, customer_headers, make_mp4(seconds=30, moov_last=True))
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["url"].startswith("/uploads/") and body["url"].endswith(".mp4")
    assert body["duration_seconds"] == 30
    assert (server.UPLOAD_DIR / body["filename"]).exists()

    job = create_open_job(client, customer_headers, workspace_video=body["url"])
    assert job["workspace_video"] == body["url"]

    seen_by_worker = client.get(f"/api/jobs/{job['id']}", headers=worker_headers).json()
    assert seen_by_worker["workspace_video"] == body["url"]
    assert client.get(body["url"]).status_code == 200


def test_job_without_video_and_legacy_jobs_still_load(client):
    headers, _ = login(client, DEMO_CUSTOMER)
    job = create_open_job(client, headers)
    assert job["workspace_video"] is None
    assert job["photos"] == []

    photo_job = create_open_job(client, headers, photos=["/uploads/legacy.jpg"])
    loaded = client.get(f"/api/jobs/{photo_job['id']}", headers=headers).json()
    assert loaded["photos"] == ["/uploads/legacy.jpg"]
    assert loaded["workspace_video"] is None


def test_rejects_long_large_invalid_and_unsupported_videos(client):
    headers, _ = login(client, DEMO_CUSTOMER)
    files_before = set(server.UPLOAD_DIR.iterdir())

    too_long = upload_video(client, headers, make_mp4(seconds=61))
    assert too_long.status_code == 400
    assert "60 seconds" in too_long.json()["detail"]

    at_limit = upload_video(client, headers, make_mp4(seconds=60.2))
    assert at_limit.status_code == 200, at_limit.text

    too_big = upload_video(client, headers, make_mp4() + b"\x00" * (20 * 1024 * 1024))
    assert too_big.status_code == 400
    assert "20 MB" in too_big.json()["detail"]

    corrupt = upload_video(client, headers, b"\x00\x00\x00\x18ftypisom" + b"garbage" * 10)
    assert corrupt.status_code == 400

    not_video = upload_video(client, headers, b"<html>not a video</html>")
    assert not_video.status_code == 400

    audio_only = upload_video(client, headers, make_mp4(video=False))
    assert audio_only.status_code == 400

    webm = upload_video(client, headers, b"\x1a\x45\xdf\xa3" + b"\x00" * 64, name="clip.webm")
    assert webm.status_code == 400
    assert "MP4" in webm.json()["detail"]

    empty = upload_video(client, headers, b"")
    assert empty.status_code == 400

    new_files = set(server.UPLOAD_DIR.iterdir()) - files_before
    assert [p.name for p in new_files] == [at_limit.json()["filename"]]


def test_only_customers_upload_and_videos_must_be_owned(client):
    customer_headers, _ = login(client, DEMO_CUSTOMER)
    worker_headers, _ = login(client, DEMO_WORKER)

    assert upload_video(client, worker_headers, make_mp4()).status_code == 403
    assert client.post("/api/upload/video", files={"file": ("a.mp4", make_mp4())}).status_code == 401

    url = upload_video(client, customer_headers, make_mp4()).json()["url"]
    other = register(client, phone="9000000020").json()
    other_headers = {"Authorization": f"Bearer {other['access_token']}"}

    stolen = client.post(
        "/api/jobs",
        json={
            "type": "daily",
            "category": "skilled",
            "title": "Uses another customer's video",
            "description": "x",
            "location": {"lat": 28.6, "lng": 77.2, "address": "Delhi"},
            "budget_amount": 500,
            "workspace_video": url,
        },
        headers=other_headers,
    )
    assert stolen.status_code == 400

    external = client.post(
        "/api/jobs",
        json={
            "type": "daily",
            "category": "skilled",
            "title": "External video",
            "description": "x",
            "location": {"lat": 28.6, "lng": 77.2, "address": "Delhi"},
            "budget_amount": 500,
            "workspace_video": "https://example.com/video.mp4",
        },
        headers=customer_headers,
    )
    assert external.status_code == 422


def test_delete_video_only_when_owned_and_unused(client):
    headers, _ = login(client, DEMO_CUSTOMER)
    other = register(client, phone="9000000021").json()
    other_headers = {"Authorization": f"Bearer {other['access_token']}"}

    unused = upload_video(client, headers, make_mp4()).json()
    assert client.delete(f"/api/upload/video/{unused['filename']}", headers=other_headers).status_code == 404
    assert client.delete(f"/api/upload/video/{unused['filename']}", headers=headers).status_code == 200
    assert not (server.UPLOAD_DIR / unused["filename"]).exists()

    used = upload_video(client, headers, make_mp4()).json()
    create_open_job(client, headers, workspace_video=used["url"])
    assert client.delete(f"/api/upload/video/{used['filename']}", headers=headers).status_code == 409
    assert (server.UPLOAD_DIR / used["filename"]).exists()

    assert client.delete("/api/upload/video/..%2Fserver.py", headers=headers).status_code == 404
