"""Test fixtures: run the FastAPI app against an in-memory MongoDB.

Install:  pip install -r backend/requirements-dev.txt
Run:      pytest tests      (from the repository root)
"""
import os
import sys
import tempfile
from pathlib import Path

import pytest

BACKEND_DIR = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND_DIR))

os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("DB_NAME", "sanyuth_test")
os.environ.setdefault("JWT_SECRET", "test-secret-" + "x" * 40)
os.environ.setdefault("UPLOAD_DIR", tempfile.mkdtemp(prefix="sanyuth-uploads-"))
# Never use the real Gemini key from backend/.env in tests (dotenv does not override this)
os.environ["GEMINI_API_KEY"] = "test-key-not-real"
# Never call the real Geoapify service from tests (tests stub the client instead)
os.environ["GEOAPIFY_API_KEY"] = ""
# No background deadline sweeps in tests: endpoints process due deadlines themselves,
# and tests call contract_bidding_routes.sweep_due_contract_jobs() directly
os.environ["CONTRACT_SWEEP_INTERVAL_SECONDS"] = "0"
# Likewise for scheduled announcements: tests call announcement_routes.process_due_announcements()
os.environ["ANNOUNCEMENT_SWEEP_INTERVAL_SECONDS"] = "0"

from fastapi.testclient import TestClient  # noqa: E402
from mongomock_motor import AsyncMongoMockClient  # noqa: E402

import server  # noqa: E402  (must be imported before admin_routes)
import admin_routes  # noqa: E402
import help_center_routes  # noqa: E402
import worker_profile_routes  # noqa: E402
import contract_bidding_routes  # noqa: E402
import customer_profile_routes  # noqa: E402
import announcement_routes  # noqa: E402


@pytest.fixture()
def client():
    """A test client with a fresh in-memory database, seeded with the demo data."""
    mock_db = AsyncMongoMockClient()["sanyuth_test"]
    server.db = mock_db
    admin_routes.db = mock_db
    help_center_routes.db = mock_db
    help_center_routes._indexes_ready = False
    worker_profile_routes.db = mock_db
    contract_bidding_routes.db = mock_db
    customer_profile_routes.db = mock_db
    announcement_routes.db = mock_db
    with TestClient(server.app) as test_client:
        yield test_client
