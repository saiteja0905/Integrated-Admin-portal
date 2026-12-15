// Map and location helpers (Geoapify + OpenStreetMap data, Leaflet, Google Maps links).
//
// Keys: REACT_APP_GEOAPIFY_API_KEY is the browser key (map tiles and address
// autocomplete; restrict it to your site's referrers in the Geoapify dashboard).
// Reverse geocoding of a moved pin and routing go through the Sanyuth backend, which
// uses its own server key, so exact job locations are only released by authorised
// endpoints. Nothing here stores job locations in localStorage or any shared cache.
import { useEffect, useState } from 'react';
import axios from 'axios';
import { API } from './api';

export const GEOAPIFY_BROWSER_KEY = (process.env.REACT_APP_GEOAPIFY_API_KEY || '').trim();
export const hasBrowserMapKey = Boolean(GEOAPIFY_BROWSER_KEY);

if (!hasBrowserMapKey && process.env.NODE_ENV === 'development') {
  console.warn('Sanyuth maps: REACT_APP_GEOAPIFY_API_KEY is not set, so map search and tiles are off.');
}

// Double-resolution (@2x) tiles are about 2.5x the download and much slower for
// Geoapify to serve, so they are used only on 2x (or sharper) screens on a fast
// connection. Leaflet's own {r} switch would load them on any screen above 1x.
const prefersRetinaTiles = () => {
  if (typeof window === 'undefined') return false;
  const connection = typeof navigator !== 'undefined' ? navigator.connection : null;
  if (connection && (connection.saveData || /2g|3g/.test(connection.effectiveType || ''))) return false;
  return (window.devicePixelRatio || 1) >= 2;
};

// Geoapify raster tiles (OpenStreetMap data)
export const TILE_URL = `https://maps.geoapify.com/v1/tile/osm-bright/{z}/{x}/{y}${prefersRetinaTiles() ? '@2x' : ''}.png?apiKey=${encodeURIComponent(GEOAPIFY_BROWSER_KEY)}`;
export const TILE_ATTRIBUTION =
  'Powered by <a href="https://www.geoapify.com/" target="_blank" rel="noopener noreferrer">Geoapify</a>' +
  ' | &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors';

export const EMPTY_LOCATION = {
  address: '',
  lat: null,
  lng: null,
  confirmed: false,
  manual: false,
  locality: null,
  city: null,
  district: null,
  state: null,
  postcode: null,
  country: null,
  place_id: null
};

export const isValidLatLng = (lat, lng) =>
  typeof lat === 'number' && typeof lng === 'number' &&
  Number.isFinite(lat) && Number.isFinite(lng) &&
  Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

const clean = (value) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() || null : null);
const pick = (result, ...keys) => {
  for (const key of keys) {
    const value = clean(result[key]);
    if (value) return value;
  }
  return null;
};

// Same mapping as the backend (geo_location.parse_geoapify_place)
export const parseGeoapifyPlace = (result) => {
  const locality = pick(result, 'suburb', 'neighbourhood', 'quarter', 'village', 'hamlet', 'district');
  let city = pick(result, 'city', 'town', 'municipality');
  if (!city) {
    const village = pick(result, 'village');
    city = village && village !== locality ? village : null;
  }
  return {
    address: clean(result.formatted) || '',
    lat: result.lat,
    lng: result.lon,
    locality,
    city,
    district: pick(result, 'state_district', 'county'),
    state: pick(result, 'state'),
    postcode: pick(result, 'postcode'),
    country: pick(result, 'country'),
    place_id: clean(result.place_id)
  };
};

// Open the HTTPS connections to Geoapify early (DNS, TCP and TLS take about 0.5 s),
// so the first search and the first map tiles don't wait for them. Runs once.
let mapConnectionsWarmed = false;
export const warmUpMapConnections = () => {
  if (mapConnectionsWarmed || !hasBrowserMapKey || typeof document === 'undefined') return;
  mapConnectionsWarmed = true;
  [
    ['https://api.geoapify.com', 'anonymous'], // address search uses fetch() (CORS)
    ['https://maps.geoapify.com', null] // map tiles are plain images
  ].forEach(([href, crossOrigin]) => {
    const link = document.createElement('link');
    link.rel = 'preconnect';
    link.href = href;
    if (crossOrigin) link.crossOrigin = crossOrigin;
    document.head.appendChild(link);
  });
};

// Search text as it is sent and cached: spacing and letter case don't change results
export const normalizeSearchText = (text) => (text || '').replace(/\s+/g, ' ').trim();

// Autocomplete results for the user's own search text (never job data), kept in memory
const suggestionCache = new Map();
const MAX_CACHED_SEARCHES = 100;

export const peekCachedPlaces = (text) => suggestionCache.get(normalizeSearchText(text).toLowerCase());

export const searchPlaces = async (text, signal) => {
  const query = normalizeSearchText(text);
  const cacheKey = query.toLowerCase();
  if (suggestionCache.has(cacheKey)) return suggestionCache.get(cacheKey);
  if (!hasBrowserMapKey) throw new Error('Location search is not available right now.');

  const url = new URL('https://api.geoapify.com/v1/geocode/autocomplete');
  url.searchParams.set('text', query);
  url.searchParams.set('filter', 'countrycode:in');
  url.searchParams.set('format', 'json');
  url.searchParams.set('limit', '6');
  url.searchParams.set('lang', 'en');
  url.searchParams.set('apiKey', GEOAPIFY_BROWSER_KEY);

  let response;
  try {
    response = await fetch(url.toString(), { signal });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new Error('Location search could not be reached. Check your connection and try again.');
  }
  if (response.status === 401 || response.status === 403) {
    throw new Error('Location search is not available: the map key is missing, invalid or not allowed for this site.');
  }
  if (response.status === 429) throw new Error('Location search is busy. Please try again in a moment.');
  if (!response.ok) throw new Error('Location search failed. Please try again.');

  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error('Location search returned an unreadable response. Please try again.');
  }
  const places = (data?.results || [])
    .map(parseGeoapifyPlace)
    .filter((place) => place.address && isValidLatLng(place.lat, place.lng));

  if (suggestionCache.size >= MAX_CACHED_SEARCHES) {
    suggestionCache.delete(suggestionCache.keys().next().value);
  }
  suggestionCache.set(cacheKey, places);
  return places;
};

// Server-side lookups (the backend holds the server key)
export const reverseGeocodePin = async (lat, lng) =>
  (await axios.post(`${API}/geo/reverse`, { lat, lng })).data;

let geoConfigPromise = null;
export const fetchGeoConfig = () => {
  if (!geoConfigPromise) {
    geoConfigPromise = axios
      .get(`${API}/geo/config`)
      .then((res) => res.data)
      .catch(() => {
        geoConfigPromise = null;
        return { server_geocoding_enabled: false };
      });
  }
  return geoConfigPromise;
};

export const googleMapsDirectionsUrl = (lat, lng) =>
  `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;

export const formatTravelTime = (minutes) => {
  if (!Number.isFinite(minutes)) return '';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
};

export const useDebouncedValue = (value, delay = 250) => {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
};
