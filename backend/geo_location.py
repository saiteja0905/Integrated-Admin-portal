"""Job work-location helpers: validation, privacy masking and the Geoapify client.

Privacy rules (enforced by the API, not only the UI):
- Before hiring, workers see only the approximate area (locality, city, district,
  state). Never the house number, street, exact coordinates or a route.
- Only the currently assigned worker (checked against the database on every request),
  the job owner and admins get the exact location, through no-store endpoints.
- Coordinates are only ever "confirmed" when the backend received valid coordinates
  and the customer explicitly confirmed the spot on the map. Older jobs were saved
  with placeholder coordinates, so a location without that status is "unverified":
  its coordinates are never shown, mapped or used for routes or distances.

This module has no dependency on server.py, so server.py can import it at the top.
The Geoapify server key is read from GEOAPIFY_API_KEY and never returned or logged.
"""
import asyncio
import http.cookiejar
import logging
import math
import os
import time
from collections import OrderedDict
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import quote

import requests
from requests.adapters import HTTPAdapter
from pydantic import BaseModel, ConfigDict, Field

logger = logging.getLogger(__name__)
# urllib3 logs full request URLs (which carry the API key) at DEBUG level
logging.getLogger("urllib3.connectionpool").setLevel(logging.WARNING)

GEOAPIFY_BASE = "https://api.geoapify.com/v1"
GEOAPIFY_TIMEOUT_SECONDS = 8

LOCATION_CONFIRMED = "confirmed"
LOCATION_UNVERIFIED = "unverified"

# Sanyuth serves India; confirmed job sites must fall inside this bounding box.
INDIA_BOUNDS = {"min_lat": 6.0, "max_lat": 37.6, "min_lng": 68.0, "max_lng": 97.5}

# Placeholder coordinates that older builds saved for every job (Delhi) and for
# family bookings (Hyderabad). They are never treated as a real customer location.
PLACEHOLDER_COORDINATES: Tuple[Tuple[float, float], ...] = (
    (28.6139, 77.2090),
    (17.44, 78.38),
)

APPROXIMATE_FALLBACK_LABEL = "Area shared after hiring"
PART_FIELDS = ("locality", "city", "district", "state", "postcode", "country")
MAX_PART_LENGTH = 120
MAX_ADDRESS_LENGTH = 500


class LocationError(ValueError):
    """A submitted location that cannot be accepted (shown to the customer)."""


class GeoapifyError(Exception):
    def __init__(self, status_code: int, message: str):
        super().__init__(message)
        self.status_code = status_code
        self.message = message


# =============================================================================
# MODELS
# =============================================================================


class JobLocation(BaseModel):
    """A job's work location as stored, and as returned (exact or masked)."""

    model_config = ConfigDict(extra="ignore")

    address: str = ""
    lat: Optional[float] = None
    lng: Optional[float] = None
    location_status: Optional[str] = None
    locality: Optional[str] = None
    city: Optional[str] = None
    district: Optional[str] = None
    state: Optional[str] = None
    postcode: Optional[str] = None
    country: Optional[str] = None
    place_id: Optional[str] = None
    # True when this is the masked, approximate-area view of the location
    is_approximate: bool = False


class JobLocationInput(BaseModel):
    """What the Post a Job form submits. `confirmed` is the customer's explicit
    confirmation; the backend still validates the coordinates itself."""

    model_config = ConfigDict(extra="ignore")

    address: str = Field(default="", max_length=MAX_ADDRESS_LENGTH)
    lat: Optional[float] = None
    lng: Optional[float] = None
    confirmed: bool = False
    locality: Optional[str] = None
    city: Optional[str] = None
    district: Optional[str] = None
    state: Optional[str] = None
    postcode: Optional[str] = None
    country: Optional[str] = None
    place_id: Optional[str] = None


class CoordinatesInput(BaseModel):
    lat: float
    lng: float


class RouteRequest(BaseModel):
    start_lat: float
    start_lng: float


# =============================================================================
# VALIDATION
# =============================================================================


def _clean_text(value: Any, limit: int = MAX_PART_LENGTH) -> Optional[str]:
    if not isinstance(value, str):
        return None
    text = " ".join(value.split())
    return text[:limit] or None


def is_placeholder(lat: Any, lng: Any) -> bool:
    try:
        return any(
            abs(float(lat) - p_lat) < 1e-4 and abs(float(lng) - p_lng) < 1e-4
            for p_lat, p_lng in PLACEHOLDER_COORDINATES
        )
    except (TypeError, ValueError):
        return False


def valid_coordinates(lat: Any, lng: Any) -> bool:
    """Finite numbers in range (any country)."""
    if isinstance(lat, bool) or isinstance(lng, bool):
        return False
    try:
        lat_f, lng_f = float(lat), float(lng)
    except (TypeError, ValueError):
        return False
    if not (math.isfinite(lat_f) and math.isfinite(lng_f)):
        return False
    return -90.0 <= lat_f <= 90.0 and -180.0 <= lng_f <= 180.0


def within_service_area(lat: float, lng: float) -> bool:
    b = INDIA_BOUNDS
    return b["min_lat"] <= lat <= b["max_lat"] and b["min_lng"] <= lng <= b["max_lng"]


def validate_site_coordinates(lat: Any, lng: Any) -> Tuple[float, float]:
    """Coordinates that may be confirmed as a job site, or LocationError."""
    if not valid_coordinates(lat, lng):
        raise LocationError("The selected location has invalid coordinates. Please choose it on the map again.")
    lat_f, lng_f = float(lat), float(lng)
    if not within_service_area(lat_f, lng_f):
        raise LocationError("Please choose a work location in India.")
    if is_placeholder(lat_f, lng_f):
        raise LocationError("Please search for the work location and confirm it on the map.")
    return round(lat_f, 6), round(lng_f, 6)


def normalize_submitted_location(loc: JobLocationInput) -> Dict[str, Any]:
    """Turn the form's location into the stored document.

    Confirmed only with valid coordinates AND the customer's explicit confirmation.
    Without confirmation any coordinates are discarded: the typed address is stored
    as unverified, with no coordinates (never placeholders).
    """
    address = _clean_text(loc.address, MAX_ADDRESS_LENGTH)
    if not address:
        raise LocationError("Enter the work location.")

    doc: Dict[str, Any] = {"address": address}
    for field in PART_FIELDS:
        doc[field] = _clean_text(getattr(loc, field))
    doc["place_id"] = _clean_text(loc.place_id, 300)

    if loc.confirmed:
        if loc.lat is None or loc.lng is None:
            raise LocationError("Choose the work location on the map and confirm it.")
        doc["lat"], doc["lng"] = validate_site_coordinates(loc.lat, loc.lng)
        doc["location_status"] = LOCATION_CONFIRMED
    else:
        doc["lat"] = None
        doc["lng"] = None
        doc["place_id"] = None
        doc["location_status"] = LOCATION_UNVERIFIED
    return doc


def location_is_confirmed(location: Optional[Dict[str, Any]]) -> bool:
    if not isinstance(location, dict):
        return False
    return (
        location.get("location_status") == LOCATION_CONFIRMED
        and valid_coordinates(location.get("lat"), location.get("lng"))
        and not is_placeholder(location.get("lat"), location.get("lng"))
    )


def confirmed_coordinates(location: Optional[Dict[str, Any]]) -> Optional[Tuple[float, float]]:
    """(lat, lng) only for a confirmed location; None for anything unverified."""
    if not location_is_confirmed(location):
        return None
    return float(location["lat"]), float(location["lng"])


# =============================================================================
# PRIVACY VIEWS
# =============================================================================


def _has_digit(text: str) -> bool:
    return any(ch.isdigit() for ch in text)


def approximate_area_label(location: Optional[Dict[str, Any]]) -> str:
    """'Locality, City, District' (no house number, street or postcode)."""
    if not isinstance(location, dict):
        return APPROXIMATE_FALLBACK_LABEL
    parts: List[str] = []
    seen = set()
    for field in ("locality", "city", "district"):
        value = _clean_text(location.get(field))
        if value and value.lower() not in seen:
            seen.add(value.lower())
            parts.append(value)
    if len(parts) < 2:
        state = _clean_text(location.get("state"))
        if state and state.lower() not in seen:
            parts.append(state)
    if parts:
        return ", ".join(parts)

    # Older jobs only have free text: keep the last two comma-separated parts when the
    # address has at least three, skipping any part with digits (house no., PIN code).
    segments = [s.strip() for s in str(location.get("address") or "").split(",") if s.strip()]
    if len(segments) >= 3:
        safe = [s for s in segments[1:] if not _has_digit(s)]
        if safe:
            return ", ".join(safe[-2:])
    return APPROXIMATE_FALLBACK_LABEL


def public_location(location: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """The approximate-area view for anyone who is not the owner, an admin or the
    currently assigned worker. No coordinates, street, house number or postcode."""
    location = location if isinstance(location, dict) else {}
    return {
        "address": approximate_area_label(location),
        "lat": None,
        "lng": None,
        "location_status": LOCATION_CONFIRMED if location_is_confirmed(location) else LOCATION_UNVERIFIED,
        "locality": _clean_text(location.get("locality")),
        "city": _clean_text(location.get("city")),
        "district": _clean_text(location.get("district")),
        "state": _clean_text(location.get("state")),
        "postcode": None,
        "country": _clean_text(location.get("country")),
        "place_id": None,
        "is_approximate": True,
    }


def exact_location(location: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """The full view. Coordinates are included only when they are confirmed."""
    location = location if isinstance(location, dict) else {}
    coords = confirmed_coordinates(location)
    view = {
        "address": str(location.get("address") or ""),
        "lat": coords[0] if coords else None,
        "lng": coords[1] if coords else None,
        "location_status": LOCATION_CONFIRMED if coords else LOCATION_UNVERIFIED,
        "place_id": _clean_text(location.get("place_id"), 300) if coords else None,
        "is_approximate": False,
    }
    for field in PART_FIELDS:
        view[field] = _clean_text(location.get(field))
    return view


def google_maps_directions_url(location: Dict[str, Any]) -> Optional[str]:
    """Navigate link (no Google API key). Coordinates when confirmed, otherwise the
    address text (the UI labels that case as unverified)."""
    coords = confirmed_coordinates(location)
    if coords:
        return f"https://www.google.com/maps/dir/?api=1&destination={coords[0]},{coords[1]}"
    address = str(location.get("address") or "").strip()
    if address:
        return f"https://www.google.com/maps/dir/?api=1&destination={quote(address)}"
    return None


# =============================================================================
# GEOAPIFY CLIENT (server key; never sent to the browser, never logged)
# =============================================================================


def server_key() -> str:
    return (os.environ.get("GEOAPIFY_API_KEY") or "").strip()


def _new_http_session() -> requests.Session:
    """One pooled HTTPS session for all Geoapify calls: reusing the connection skips
    the DNS, TCP and TLS setup (about 0.5 s) that a new connection costs on every call.
    It holds no user data: cookies are refused, and the key is sent per request."""
    session = requests.Session()
    session.cookies.set_policy(http.cookiejar.DefaultCookiePolicy(allowed_domains=[]))
    adapter = HTTPAdapter(pool_connections=2, pool_maxsize=16, max_retries=0)
    session.mount("https://", adapter)
    return session


_http = _new_http_session()


def _fetch_json(path: str, params: Dict[str, Any]) -> Dict[str, Any]:
    key = server_key()
    if not key:
        raise GeoapifyError(503, "The map service is not configured on the server.")
    try:
        response = _http.get(
            f"{GEOAPIFY_BASE}{path}",
            params={**params, "apiKey": key},
            timeout=GEOAPIFY_TIMEOUT_SECONDS,
        )
    except requests.RequestException as exc:
        # The exception text contains the request URL (and so the key): log the type only
        logger.warning("Geoapify request failed: %s", type(exc).__name__)
        raise GeoapifyError(502, "The map service could not be reached. Please try again.")
    if response.status_code in (401, 403):
        logger.warning("Geoapify rejected the server key (HTTP %s)", response.status_code)
        raise GeoapifyError(503, "The map service key is missing, invalid or not allowed.")
    if response.status_code == 429:
        raise GeoapifyError(503, "The map service is busy. Please try again in a moment.")
    if response.status_code != 200:
        logger.warning("Geoapify returned HTTP %s", response.status_code)
        raise GeoapifyError(502, "The map service returned an error. Please try again.")
    try:
        return response.json()
    except ValueError:
        raise GeoapifyError(502, "The map service returned an unreadable response.")


async def fetch_json(path: str, params: Dict[str, Any]) -> Dict[str, Any]:
    return await asyncio.to_thread(_fetch_json, path, params)


def parse_geoapify_place(result: Dict[str, Any]) -> Dict[str, Any]:
    """Map a Geoapify geocoding result onto Sanyuth's address parts."""
    def pick(*keys: str) -> Optional[str]:
        for key in keys:
            value = _clean_text(result.get(key))
            if value:
                return value
        return None

    locality = pick("suburb", "neighbourhood", "quarter", "village", "hamlet", "district")
    city = pick("city", "town", "municipality")
    if not city:
        village = pick("village")
        city = village if village and village != locality else None
    return {
        "address": _clean_text(result.get("formatted"), MAX_ADDRESS_LENGTH) or "",
        "lat": result.get("lat"),
        "lng": result.get("lon"),
        "locality": locality,
        "city": city,
        "district": pick("state_district", "county"),
        "state": pick("state"),
        "postcode": pick("postcode"),
        "country": pick("country"),
        "place_id": _clean_text(result.get("place_id"), 300),
    }


async def reverse_geocode(lat: float, lng: float) -> Dict[str, Any]:
    data = await fetch_json(
        "/geocode/reverse", {"lat": lat, "lon": lng, "format": "json", "lang": "en"}
    )
    results = data.get("results") if isinstance(data, dict) else None
    if not results:
        raise GeoapifyError(404, "No address was found for this spot. Try moving the pin.")
    place = parse_geoapify_place(results[0])
    if not place["address"]:
        raise GeoapifyError(404, "No address was found for this spot. Try moving the pin.")
    place["lat"], place["lng"] = lat, lng
    return place


def _route_points(geometry: Dict[str, Any], max_points: int = 1500) -> List[List[float]]:
    """GeoJSON LineString/MultiLineString -> [[lat, lng], ...], thinned for the browser."""
    coords = geometry.get("coordinates") or []
    if geometry.get("type") == "LineString":
        lines = [coords]
    else:
        lines = coords
    points = [[pt[1], pt[0]] for line in lines for pt in line if isinstance(pt, (list, tuple)) and len(pt) >= 2]
    if len(points) > max_points:
        step = math.ceil(len(points) / max_points)
        points = points[::step] + [points[-1]]
    return points


async def fetch_route(start: Tuple[float, float], dest: Tuple[float, float]) -> Dict[str, Any]:
    data = await fetch_json(
        "/routing",
        {"waypoints": f"{start[0]},{start[1]}|{dest[0]},{dest[1]}", "mode": "drive"},
    )
    features = data.get("features") if isinstance(data, dict) else None
    if not features:
        raise GeoapifyError(404, "No driving route was found from this starting point.")
    feature = features[0]
    props = feature.get("properties") or {}
    distance_m = props.get("distance")
    time_s = props.get("time")
    if not isinstance(distance_m, (int, float)) or not isinstance(time_s, (int, float)):
        raise GeoapifyError(502, "The map service returned an incomplete route.")
    return {
        "distance_km": round(distance_m / 1000.0, 1),
        "duration_minutes": max(1, int(round(time_s / 60.0))),
        "geometry": _route_points(feature.get("geometry") or {}),
    }


# =============================================================================
# ROUTE CACHE (private: keyed by worker, job, assignment, destination and start)
# =============================================================================


class PrivateRouteCache:
    """In-process cache. A worker can only ever hit entries created for that same
    worker, job, assignment, destination and starting point."""

    def __init__(self, ttl_seconds: int = 600, max_entries: int = 500):
        self.ttl = ttl_seconds
        self.max_entries = max_entries
        self._entries: "OrderedDict[tuple, Tuple[float, Dict[str, Any]]]" = OrderedDict()

    @staticmethod
    def key(worker_id: str, job_id: str, assignment_id: str, dest: Tuple[float, float], start: Tuple[float, float]) -> tuple:
        return (
            worker_id,
            job_id,
            assignment_id,
            round(dest[0], 6),
            round(dest[1], 6),
            round(start[0], 4),  # ~11 m: tiny GPS jitter reuses the same route
            round(start[1], 4),
        )

    def get(self, key: tuple) -> Optional[Dict[str, Any]]:
        entry = self._entries.get(key)
        if not entry:
            return None
        stored_at, value = entry
        if time.monotonic() - stored_at > self.ttl:
            self._entries.pop(key, None)
            return None
        self._entries.move_to_end(key)
        return value

    def set(self, key: tuple, value: Dict[str, Any]) -> None:
        self._entries[key] = (time.monotonic(), value)
        self._entries.move_to_end(key)
        while len(self._entries) > self.max_entries:
            self._entries.popitem(last=False)

    def clear(self) -> None:
        self._entries.clear()


route_cache = PrivateRouteCache()

# Address lookups for a customer's own map pin. Entries are keyed by that customer's
# id, so one customer never receives a lookup made by (or for) anyone else.
reverse_cache = PrivateRouteCache(ttl_seconds=600, max_entries=500)


async def reverse_geocode_for_user(user_id: str, lat: float, lng: float) -> Dict[str, Any]:
    """reverse_geocode() with a short per-user cache, so the same spot is not looked up
    twice (for example a dragged pin, then the same spot again when the job is posted)."""
    key = ("reverse", user_id, round(lat, 6), round(lng, 6))
    cached = reverse_cache.get(key)
    if cached is not None:
        return dict(cached)
    place = await reverse_geocode(lat, lng)
    reverse_cache.set(key, dict(place))
    return place
