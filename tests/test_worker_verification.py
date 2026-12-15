# Pytest Test Suite for Worker Identity Verification (Two-Stage & Offline Scheduling)
import io
from datetime import datetime, timezone, timedelta
import pytest
from tests.helpers import DEMO_WORKER, DEMO_ADMIN, DEMO_CUSTOMER, login

def test_worker_identity_verification_two_stage_flow(client):
    wrk_headers, wrk_user = login(client, DEMO_WORKER)
    adm_headers, adm_user = login(client, DEMO_ADMIN)
    cust_headers, cust_user = login(client, DEMO_CUSTOMER)

    # 1. Labour Certificates are no longer collected
    pdf_content = b"%PDF-1.4 Fake PDF Content for Labour Certificate"
    pdf_file = {"file": ("my_certificate.pdf", io.BytesIO(pdf_content), "application/pdf")}
    cert_upload_res = client.post("/api/worker/verification/upload-doc?doc_type=labour_certificate", files=pdf_file, headers=wrk_headers)
    assert cert_upload_res.status_code == 400

    # 2. Upload Live Photo
    photo_content = b"\xff\xd8\xff\xe0\x00\x10JFIF Fake JPG photo stream"
    photo_file = {"file": ("live_photo.jpg", io.BytesIO(photo_content), "image/jpeg")}
    photo_upload_res = client.post("/api/worker/verification/upload-doc?doc_type=live_photo", files=photo_file, headers=wrk_headers)
    assert photo_upload_res.status_code == 200, photo_upload_res.text
    photo_data = photo_upload_res.json()
    assert "filename" in photo_data

    # 3. Submit Worker Verification (Stage 1 begins)
    submit_res = client.post(
        "/api/worker/verification/submit",
        json={
            "aadhaar_number": "1234 5678 4521",
            "live_photo_filename": photo_data["filename"]
        },
        headers=wrk_headers
    )
    assert submit_res.status_code == 200, submit_res.text
    verif_res = submit_res.json()
    assert verif_res["status"] == "PENDING_VERIFICATION"
    assert verif_res["stage1_status"] == "PENDING_REVIEW"
    assert verif_res["stage2_status"] == "NOT_SCHEDULED"
    assert verif_res["is_verified"] is False
    assert verif_res["aadhaar_last_four"] == "4521"
    verif_id = verif_res["id"]

    # 4. Check status as worker
    status_res = client.get("/api/worker/verification/status", headers=wrk_headers)
    assert status_res.status_code == 200
    assert status_res.json()["status"] == "PENDING_VERIFICATION"
    assert status_res.json()["stage1_status"] == "PENDING_REVIEW"
    assert status_res.json()["is_verified"] is False

    # 5. Admin lists pending verifications
    admin_list = client.get("/api/admin/worker-verifications?status=pending_verification", headers=adm_headers)
    assert admin_list.status_code == 200
    list_items = admin_list.json()
    assert any(item["id"] == verif_id for item in list_items)

    # 6. Admin rejects verification with reason (Stage 1 rejection)
    reject_res = client.post(
        f"/api/admin/worker-verifications/{verif_id}/reject",
        json={"rejection_reason": "The live photograph is blurred."},
        headers=adm_headers
    )
    assert reject_res.status_code == 200

    # Verify status is REJECTED
    status_rejected = client.get("/api/worker/verification/status", headers=wrk_headers).json()
    assert status_rejected["status"] == "REJECTED"
    assert status_rejected["stage1_status"] == "REJECTED"
    assert "rejection_reason" in status_rejected

    # Business Rule: Cannot schedule when documents are rejected/pending
    tomorrow_date = (datetime.now(timezone.utc) + timedelta(days=1)).strftime("%Y-%m-%d")
    unapproved_sched = client.post(
        f"/api/admin/worker-verifications/{verif_id}/schedule-appointment",
        json={
            "location_name": "Sanyuth South Center",
            "venue_address": "Plot 42, Hitec City, Hyderabad",
            "appointment_date": tomorrow_date,
            "start_time": "10:00",
            "end_time": "11:30",
            "officer_name": "Ramesh Kumar",
            "officer_phone": "9876543210",
            "instructions": "Bring original Aadhaar card and certificate."
        },
        headers=adm_headers
    )
    assert unapproved_sched.status_code == 400
    assert "approved" in unapproved_sched.text.lower()

    # 7. Worker resubmits documents
    resubmit_res = client.post(
        "/api/worker/verification/submit",
        json={
            "aadhaar_number": "1234 5678 4521",
            "live_photo_filename": photo_data["filename"]
        },
        headers=wrk_headers
    )
    assert resubmit_res.status_code == 200
    assert resubmit_res.json()["status"] == "PENDING_VERIFICATION"
    assert resubmit_res.json()["stage1_status"] == "PENDING_REVIEW"

    # 8. Admin approves documents (Stage 1 Approved)
    approve_doc_res = client.post(f"/api/admin/worker-verifications/{verif_id}/approve-documents", headers=adm_headers)
    assert approve_doc_res.status_code == 200
    assert approve_doc_res.json()["status"] == "DOCUMENTS_APPROVED"

    # Check worker status after doc approval: Documents approved, but NOT fully verified yet!
    status_doc_appr = client.get("/api/worker/verification/status", headers=wrk_headers).json()
    assert status_doc_appr["status"] == "DOCUMENTS_APPROVED"
    assert status_doc_appr["stage1_status"] == "APPROVED"
    assert status_doc_appr["is_verified"] is False

    # 9. Test scheduling validations:
    # A. Past date rejected
    past_date = (datetime.now(timezone.utc) - timedelta(days=2)).strftime("%Y-%m-%d")
    past_sched = client.post(
        f"/api/admin/worker-verifications/{verif_id}/schedule-appointment",
        json={
            "location_name": "Sanyuth South Center",
            "venue_address": "Plot 42, Hitec City, Hyderabad",
            "appointment_date": past_date,
            "start_time": "10:00",
            "end_time": "11:00",
            "officer_name": "Ramesh Kumar",
            "officer_phone": "9876543210",
            "instructions": "Bring original Aadhaar."
        },
        headers=adm_headers
    )
    assert past_sched.status_code == 400
    assert "past" in past_sched.text.lower()

    # B. End time <= start time rejected
    invalid_time_sched = client.post(
        f"/api/admin/worker-verifications/{verif_id}/schedule-appointment",
        json={
            "location_name": "Sanyuth South Center",
            "venue_address": "Plot 42, Hitec City, Hyderabad",
            "appointment_date": tomorrow_date,
            "start_time": "14:00",
            "end_time": "13:00",
            "officer_name": "Ramesh Kumar",
            "officer_phone": "9876543210",
            "instructions": "Bring original Aadhaar."
        },
        headers=adm_headers
    )
    assert invalid_time_sched.status_code == 400
    assert "later than start time" in invalid_time_sched.text.lower()

    # 10. Admin schedules appointment with all required fields & internal admin notes
    sched_res = client.post(
        f"/api/admin/worker-verifications/{verif_id}/schedule-appointment",
        json={
            "location_name": "Sanyuth Central Verification Hub",
            "venue_address": "Building 5, Innovation Valley, Madhapur, Hyderabad - 500081",
            "appointment_date": tomorrow_date,
            "start_time": "10:00",
            "end_time": "11:30",
            "officer_name": "Suresh Verma - Lead Officer",
            "officer_phone": "+91 91234 56789",
            "instructions": "Please bring your physical Aadhaar card and a government photo ID.",
            "admin_notes": "Internal check: Compare the worker with the submitted live photograph."
        },
        headers=adm_headers
    )
    assert sched_res.status_code == 200, sched_res.text
    sched_data = sched_res.json()
    assert sched_data["status"] == "SCHEDULED"
    assert sched_data["location_name"] == "Sanyuth Central Verification Hub"
    assert len(sched_data["history"]) == 1

    # Duplicate scheduling attempt must be rejected
    dup_sched = client.post(
        f"/api/admin/worker-verifications/{verif_id}/schedule-appointment",
        json={
            "location_name": "Another Center",
            "venue_address": "Address 123",
            "appointment_date": tomorrow_date,
            "start_time": "10:00",
            "end_time": "11:30",
            "officer_name": "Suresh Verma",
            "officer_phone": "+91 91234 56789",
            "instructions": "Bring ID."
        },
        headers=adm_headers
    )
    assert dup_sched.status_code == 400
    assert "already scheduled" in dup_sched.text.lower()

    # 11. Worker sees appointment details card, but internal admin notes are STRIPPED
    wrk_view = client.get("/api/worker/verification/status", headers=wrk_headers).json()
    assert wrk_view["status"] == "IN_PERSON_SCHEDULED"
    assert wrk_view["stage2_status"] == "SCHEDULED"
    assert wrk_view["is_verified"] is False  # Scheduling alone does NOT make verified!
    assert "appointment" in wrk_view and wrk_view["appointment"] is not None
    appt = wrk_view["appointment"]
    assert appt["location_name"] == "Sanyuth Central Verification Hub"
    assert appt["appointment_date"] == tomorrow_date
    assert appt["start_time"] == "10:00"
    assert appt["end_time"] == "11:30"
    assert appt["officer_name"] == "Suresh Verma - Lead Officer"
    # Privacy check: internal admin_notes must not be present
    assert "admin_notes" not in appt

    # 12. Admin reschedules appointment
    resched_date = (datetime.now(timezone.utc) + timedelta(days=3)).strftime("%Y-%m-%d")
    resched_res = client.post(
        f"/api/admin/worker-verifications/{verif_id}/reschedule-appointment",
        json={
            "appointment_date": resched_date,
            "start_time": "14:00",
            "end_time": "15:30",
            "location_name": "Sanyuth West Verification Desk",
            "reschedule_reason": "Officer travelling; rescheduled to afternoon slot.",
            "admin_notes": "Worker confirmed via phone."
        },
        headers=adm_headers
    )
    assert resched_res.status_code == 200, resched_res.text
    resched_data = resched_res.json()
    assert resched_data["status"] == "RESCHEDULED"
    assert resched_data["appointment_date"] == resched_date
    assert resched_data["reschedule_reason"] == "Officer travelling; rescheduled to afternoon slot."
    assert len(resched_data["history"]) == 2  # History preserved!

    # Worker checks rescheduled appointment
    wrk_resched_view = client.get("/api/worker/verification/status", headers=wrk_headers).json()
    assert wrk_resched_view["status"] == "IN_PERSON_RESCHEDULED"
    assert wrk_resched_view["stage2_status"] == "RESCHEDULED"
    assert wrk_resched_view["appointment"]["appointment_date"] == resched_date
    assert wrk_resched_view["appointment"]["reschedule_reason"] == "Officer travelling; rescheduled to afternoon slot."

    # 13. Admin cancels appointment
    cancel_res = client.post(
        f"/api/admin/worker-verifications/{verif_id}/cancel-appointment",
        json={"cancellation_reason": "Heavy rain forecast; center temporarily closed."},
        headers=adm_headers
    )
    assert cancel_res.status_code == 200
    status_cancelled = client.get("/api/worker/verification/status", headers=wrk_headers).json()
    assert status_cancelled["stage2_status"] == "CANCELLED"
    assert status_cancelled["is_verified"] is False

    # 14. Admin schedules a new appointment after cancellation
    sched_new_date = (datetime.now(timezone.utc) + timedelta(days=2)).strftime("%Y-%m-%d")
    sched_new_res = client.post(
        f"/api/admin/worker-verifications/{verif_id}/schedule-appointment",
        json={
            "location_name": "Sanyuth Central Verification Hub",
            "venue_address": "Building 5, Innovation Valley, Madhapur, Hyderabad - 500081",
            "appointment_date": sched_new_date,
            "start_time": "11:00",
            "end_time": "12:00",
            "officer_name": "Priya Sharma",
            "officer_phone": "+91 99887 76655",
            "instructions": "Bring original Aadhaar card and certificate."
        },
        headers=adm_headers
    )
    assert sched_new_res.status_code == 200

    # 15. Outcome recording:
    # A. Failure requires a reason
    fail_no_reason = client.post(
        f"/api/admin/worker-verifications/{verif_id}/record-outcome",
        json={"outcome": "FAILED", "outcome_reason": ""},
        headers=adm_headers
    )
    assert fail_no_reason.status_code == 400

    # B. Record No-Show with reason
    noshow_res = client.post(
        f"/api/admin/worker-verifications/{verif_id}/record-outcome",
        json={"outcome": "NO_SHOW", "outcome_reason": "Worker did not appear for scheduled time."},
        headers=adm_headers
    )
    assert noshow_res.status_code == 200
    status_noshow = client.get("/api/worker/verification/status", headers=wrk_headers).json()
    assert status_noshow["stage2_status"] == "NO_SHOW"
    assert status_noshow["is_verified"] is False

    # C. Reschedule and record PASSED
    pass_date = (datetime.now(timezone.utc) + timedelta(days=1)).strftime("%Y-%m-%d")
    client.post(
        f"/api/admin/worker-verifications/{verif_id}/reschedule-appointment",
        json={
            "appointment_date": pass_date,
            "start_time": "10:00",
            "end_time": "11:00",
            "reschedule_reason": "Worker rescheduled after missing initial slot."
        },
        headers=adm_headers
    )

    pass_res = client.post(
        f"/api/admin/worker-verifications/{verif_id}/record-outcome",
        json={"outcome": "PASSED", "outcome_reason": "Aadhaar verified in person and matches the live photograph."},
        headers=adm_headers
    )
    assert pass_res.status_code == 200
    assert pass_res.json()["status"] == "FULLY_VERIFIED"
    assert pass_res.json()["stage2_status"] == "PASSED"

    # Worker is now FULLY VERIFIED!
    final_wrk = client.get("/api/worker/verification/status", headers=wrk_headers).json()
    assert final_wrk["status"] == "FULLY_VERIFIED"
    assert final_wrk["stage1_status"] == "APPROVED"
    assert final_wrk["stage2_status"] == "PASSED"
    assert final_wrk["is_verified"] is True

    # 16. Security & Authorization Checks:
    # Customer cannot schedule, reschedule, cancel, or record outcome
    unauth_sched = client.post(
        f"/api/admin/worker-verifications/{verif_id}/schedule-appointment",
        json={
            "location_name": "Hub Center",
            "venue_address": "Plot 42, Hitec City, Hyderabad",
            "appointment_date": tomorrow_date,
            "start_time": "10:00",
            "end_time": "11:00",
            "officer_name": "Officer Name",
            "officer_phone": "9876543210",
            "instructions": "Bring original ID cards."
        },
        headers=cust_headers
    )
    assert unauth_sched.status_code == 403

    unauth_outcome = client.post(
        f"/api/admin/worker-verifications/{verif_id}/record-outcome",
        json={"outcome": "PASSED"},
        headers=cust_headers
    )
    assert unauth_outcome.status_code == 403

    unauth_admin_list = client.get("/api/admin/worker-verifications", headers=wrk_headers)
    assert unauth_admin_list.status_code == 403


def test_worker_verification_document_view_and_appointment_editing(client):
    wrk_headers, wrk_user = login(client, DEMO_WORKER)
    adm_headers, adm_user = login(client, DEMO_ADMIN)

    # 1. Upload Live Photo
    photo_content = b"\xff\xd8\xff\xe0\x00\x10JFIF Live Photo"
    photo_file = {"file": ("selfie.jpg", io.BytesIO(photo_content), "image/jpeg")}
    photo_res = client.post("/api/worker/verification/upload-doc?doc_type=live_photo", files=photo_file, headers=wrk_headers)
    assert photo_res.status_code == 200

    # 2. Submit verification
    submit_res = client.post(
        "/api/worker/verification/submit",
        json={
            "aadhaar_number": "1098 7654 3210",
            "live_photo_filename": photo_res.json()["filename"]
        },
        headers=wrk_headers
    )
    assert submit_res.status_code == 200
    verif_id = submit_res.json()["id"]

    # 3. Test viewing live photo via query token (for img src tags)
    adm_token = adm_headers["Authorization"].split(" ")[1]
    photo_view_res = client.get(f"/api/admin/worker-verifications/{verif_id}/document/live_photo?token={adm_token}")
    assert photo_view_res.status_code == 200
    assert photo_view_res.headers["content-type"].startswith("image/")

    # Unauthenticated / invalid token should fail
    bad_view_res = client.get(f"/api/admin/worker-verifications/{verif_id}/document/live_photo?token=invalid_token")
    assert bad_view_res.status_code == 401

    # 4. Admin approves documents
    client.post(f"/api/admin/worker-verifications/{verif_id}/approve-documents", headers=adm_headers)

    # 5. Admin schedules appointment
    next_week = (datetime.now(timezone.utc) + timedelta(days=5)).strftime("%Y-%m-%d")
    sched_res = client.post(
        f"/api/admin/worker-verifications/{verif_id}/schedule-appointment",
        json={
            "location_name": "Initial Hub",
            "venue_address": "Old Street, Hyderabad",
            "appointment_date": next_week,
            "start_time": "10:00",
            "end_time": "11:00",
            "officer_name": "Officer Sharma",
            "officer_phone": "9876543210",
            "instructions": "Bring original Aadhaar card."
        },
        headers=adm_headers
    )
    assert sched_res.status_code == 200
    # Business Rule: officer_photo_url must be None (no random photo)
    assert sched_res.json().get("officer_photo_url") is None

    # Check worker view: officer_photo_url must be stripped
    wrk_view = client.get("/api/worker/verification/status", headers=wrk_headers).json()
    assert "officer_photo_url" not in wrk_view.get("appointment", {})

    # 6. Admin EDITS appointment details via PUT /appointment
    edit_res = client.put(
        f"/api/admin/worker-verifications/{verif_id}/appointment",
        json={
            "location_name": "Updated Sanyuth Center",
            "venue_address": "New Tech Boulevard, Hyderabad - 500081",
            "officer_name": "Officer Rajesh Verma",
            "officer_phone": "+91 99887 76655",
            "instructions": "Updated: Please bring your original Aadhaar card.",
            "admin_notes": "Officer updated due to shift rotation."
        },
        headers=adm_headers
    )
    assert edit_res.status_code == 200
    edited_data = edit_res.json()
    assert edited_data["location_name"] == "Updated Sanyuth Center"
    assert edited_data["venue_address"] == "New Tech Boulevard, Hyderabad - 500081"
    assert edited_data["officer_name"] == "Officer Rajesh Verma"
    assert edited_data["officer_phone"] == "+91 99887 76655"
    assert any(h["action"] == "DETAILS_UPDATED" for h in edited_data["history"])

    # Worker sees updated details immediately
    wrk_updated = client.get("/api/worker/verification/status", headers=wrk_headers).json()
    assert wrk_updated["appointment"]["location_name"] == "Updated Sanyuth Center"
    assert wrk_updated["appointment"]["officer_name"] == "Officer Rajesh Verma"


PNG_PHOTO = b"\x89PNG\r\n\x1a\n" + b"fake png body"


def upload_photo(client, headers, name="selfie.png", content=PNG_PHOTO):
    return client.post("/api/worker/verification/upload-doc?doc_type=live_photo",
                       files={"file": (name, io.BytesIO(content), "image/png")}, headers=headers)


def test_verification_needs_only_aadhaar_and_a_live_photo(client):
    from tests.test_contract_bidding import FREELANCER, make_worker
    wrk_headers, _ = make_worker(client, "9000000771", FREELANCER, "Kiran Kumar")
    adm_headers, _ = login(client, DEMO_ADMIN)

    # No Labour Certificate anywhere: upload and document requests for it are refused
    pdf = {"file": ("certificate.pdf", io.BytesIO(b"%PDF-1.4 certificate"), "application/pdf")}
    assert client.post("/api/worker/verification/upload-doc?doc_type=labour_certificate", files=pdf, headers=wrk_headers).status_code == 400
    assert client.post("/api/worker/verification/upload-doc?doc_type=live_photo", files=pdf, headers=wrk_headers).status_code == 400

    photo = upload_photo(client, wrk_headers)
    assert photo.status_code == 200, photo.text
    photo_name = photo.json()["filename"]

    # Only a photo saved by upload-doc can be submitted (no other file on the server)
    for bad in ("../../server.py", "..\\server.py", "photo.jpg", "/etc/passwd", ""):
        bad_res = client.post("/api/worker/verification/submit",
                              json={"aadhaar_number": "1234 5678 9012", "live_photo_filename": bad}, headers=wrk_headers)
        assert bad_res.status_code == 422, bad
    missing = client.post("/api/worker/verification/submit",
                          json={"aadhaar_number": "1234 5678 9012",
                                "live_photo_filename": "00000000-0000-4000-8000-000000000000.jpg"}, headers=wrk_headers)
    assert missing.status_code == 400

    submitted = client.post("/api/worker/verification/submit",
                            json={"aadhaar_number": "1234 5678 9012", "live_photo_filename": photo_name}, headers=wrk_headers)
    assert submitted.status_code == 200, submitted.text
    body = submitted.json()
    assert body["status"] == "PENDING_VERIFICATION" and body["aadhaar_last_four"] == "9012"
    assert not any("labour" in key for key in body)
    verif_id = body["id"]

    # Saved correctly: the Aadhaar is stored only encrypted, never as plain digits
    import asyncio
    import server
    record = asyncio.run(server.db.worker_verifications.find_one({"id": verif_id}))
    assert record["live_photo_filename"] == photo_name and "labour_certificate_filename" not in record
    assert "123456789012" not in str(record) and record["aadhaar_encrypted"]

    # The admin sees the request, the worker's real trade and the photograph (as PNG)
    listed = next(v for v in client.get("/api/admin/worker-verifications", headers=adm_headers).json() if v["id"] == verif_id)
    assert listed["worker_trade"] == "Electrical, Repair"
    assert not any("labour" in key for key in listed)
    detail = client.get(f"/api/admin/worker-verifications/{verif_id}", headers=adm_headers).json()
    assert not any("labour" in key for key in detail)
    admin_photo = client.get(f"/api/admin/worker-verifications/{verif_id}/document/live_photo", headers=adm_headers)
    assert admin_photo.status_code == 200 and admin_photo.headers["content-type"] == "image/png"
    assert admin_photo.content == PNG_PHOTO
    assert client.get(f"/api/admin/worker-verifications/{verif_id}/document/labour_certificate", headers=adm_headers).status_code == 400
    worker_photo = client.get("/api/worker/verification/document/live_photo", headers=wrk_headers)
    assert worker_photo.status_code == 200 and worker_photo.headers["content-type"] == "image/png"

    # Venue details go to this worker, with instructions that no longer mention a certificate
    approve = client.post(f"/api/admin/worker-verifications/{verif_id}/approve-documents", headers=adm_headers)
    assert approve.status_code == 200
    day = (datetime.now(timezone.utc) + timedelta(days=3)).strftime("%Y-%m-%d")
    scheduled = client.post(f"/api/admin/worker-verifications/{verif_id}/schedule-appointment", json={
        "location_name": "Vijayawada Verification Centre", "venue_address": "MG Road, Vijayawada",
        "appointment_date": day, "start_time": "11:00", "end_time": "12:00",
        "officer_name": "Officer Rao", "officer_phone": "9876500001", "instructions": ""}, headers=adm_headers)
    assert scheduled.status_code == 200, scheduled.text
    assert "Labour" not in scheduled.json()["instructions"]
    seen = client.get("/api/worker/verification/status", headers=wrk_headers).json()
    assert seen["status"] == "IN_PERSON_SCHEDULED"
    assert seen["appointment"]["location_name"] == "Vijayawada Verification Centre"
    assert seen["appointment"]["venue_address"] == "MG Road, Vijayawada"

    # Status updates reach the worker
    outcome = client.post(f"/api/admin/worker-verifications/{verif_id}/record-outcome",
                          json={"outcome": "PASSED", "outcome_reason": "Matched the live photograph."}, headers=adm_headers)
    assert outcome.status_code == 200, outcome.text
    final = client.get("/api/worker/verification/status", headers=wrk_headers).json()
    assert final["status"] == "FULLY_VERIFIED" and final["is_verified"] is True


def test_existing_labour_certificate_records_are_kept(client):
    import asyncio
    import uuid
    import server
    wrk_headers, wrk_user = login(client, DEMO_WORKER)
    adm_headers, _ = login(client, DEMO_ADMIN)
    old_id = str(uuid.uuid4())
    asyncio.run(server.db.worker_verifications.insert_one({
        "id": old_id, "worker_id": wrk_user["id"], "worker_name": wrk_user["name"], "worker_phone": wrk_user["phone"],
        "aadhaar_last_four": "0000", "labour_certificate_filename": "old-certificate.pdf",
        "labour_certificate_name": "my_certificate.pdf", "live_photo_filename": "old-photo.jpg",
        "status": "REJECTED", "stage1_status": "REJECTED", "stage2_status": "NOT_SCHEDULED",
        "submitted_at": datetime.now(timezone.utc)}))

    # Older records still open for the admin and the worker
    assert client.get(f"/api/admin/worker-verifications/{old_id}", headers=adm_headers).status_code == 200
    assert client.get("/api/worker/verification/status", headers=wrk_headers).json()["status"] == "REJECTED"

    # Resubmitting with only a live photo keeps the earlier certificate details in the record
    photo = upload_photo(client, wrk_headers).json()["filename"]
    resubmitted = client.post("/api/worker/verification/submit",
                              json={"aadhaar_number": "1234 5678 0001", "live_photo_filename": photo}, headers=wrk_headers)
    assert resubmitted.status_code == 200 and resubmitted.json()["id"] == old_id
    record = asyncio.run(server.db.worker_verifications.find_one({"id": old_id}))
    assert record["labour_certificate_filename"] == "old-certificate.pdf"
    assert record["labour_certificate_name"] == "my_certificate.pdf"
    assert record["live_photo_filename"] == photo and record["status"] == "PENDING_VERIFICATION"

