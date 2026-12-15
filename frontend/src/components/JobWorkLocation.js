// "Work Location" on the job page.
// - The hired worker: exact address, map, route preview (distance and travel time)
//   from their current location or a typed starting point, and Navigate (Google Maps).
//   Everything comes from /api/jobs/{id}/location and /route, which check on every
//   request that this worker is still the one hired; nothing is cached on the device.
// - The job owner: their own confirmed location on the map.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { AlertTriangle, Crosshair, Loader2, MapPin, Navigation, Route, ShieldCheck } from 'lucide-react';
import { API, getErrorMessage } from '../lib/api';
import { formatTravelTime, hasBrowserMapKey, warmUpMapConnections } from '../lib/geo';
import { FitBounds, Marker, Polyline, SanyuthMap, destinationIcon, startIcon } from './SanyuthMap';
import { PlaceSearchInput } from './LocationPicker';

const NavigateButton = ({ url, unverified }) =>
  url ? (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center px-4 py-2 rounded-lg bg-orange-600 text-white text-sm font-medium hover:bg-orange-700"
    >
      <Navigation className="w-4 h-4 mr-2" aria-hidden="true" />
      {unverified ? 'Search Address in Google Maps' : 'Navigate'}
    </a>
  ) : null;

const UnverifiedNote = ({ forWorker }) => (
  <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
    <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0" aria-hidden="true" />
    <p>
      Unverified address: it was typed in and not confirmed on a map,
      {forWorker
        ? ' so no map or route can be shown. Google Maps will search for the address text.'
        : ' so it has no map position.'}
    </p>
  </div>
);

const WorkerLocation = ({ jobId, onRevoked }) => {
  const [data, setData] = useState(null);
  const [state, setState] = useState('loading'); // loading | ready | revoked | error
  const [message, setMessage] = useState('');
  const [route, setRoute] = useState(null);
  const [routing, setRouting] = useState(false);
  const [routeError, setRouteError] = useState('');
  const [showStartSearch, setShowStartSearch] = useState(false);
  const lastStartKey = useRef('');

  // Access was withdrawn on the server (job cancelled, completed or another worker hired)
  const revoke = useCallback(() => {
    setData(null);
    setRoute(null);
    setState('revoked');
    setMessage('You are no longer hired for this job, so its exact location is hidden.');
    onRevoked?.();
  }, [onRevoked]);

  useEffect(() => {
    let active = true;
    setState('loading');
    axios
      .get(`${API}/jobs/${jobId}/location`)
      .then((res) => {
        if (!active) return;
        setData(res.data);
        setState('ready');
      })
      .catch((error) => {
        if (!active) return;
        if (error?.response?.status === 403) {
          revoke(error);
        } else {
          setState('error');
          setMessage(getErrorMessage(error, 'Could not load the work location.'));
        }
      });
    return () => {
      active = false;
    };
  }, [jobId, revoke]);

  const requestRoute = useCallback(
    async (startLat, startLng) => {
      const key = `${startLat.toFixed(4)},${startLng.toFixed(4)}`;
      if (routing || key === lastStartKey.current) return; // never repeat the same route call
      setRouting(true);
      setRouteError('');
      try {
        const res = await axios.post(`${API}/jobs/${jobId}/route`, { start_lat: startLat, start_lng: startLng });
        lastStartKey.current = key;
        setRoute(res.data);
      } catch (error) {
        if (error?.response?.status === 403) {
          revoke(error);
        } else {
          setRoute(null);
          setRouteError(getErrorMessage(error, 'Could not calculate the route. You can still use Navigate.'));
        }
      } finally {
        setRouting(false);
      }
    },
    [jobId, routing, revoke]
  );

  const useCurrentLocation = () => {
    if (!navigator.geolocation) {
      setRouteError('Your browser cannot share its location. Enter a starting point instead.');
      setShowStartSearch(true);
      return;
    }
    setRouteError('');
    setRouting(true);
    // One reading only: no live tracking
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setRouting(false);
        requestRoute(position.coords.latitude, position.coords.longitude);
      },
      (error) => {
        setRouting(false);
        setRouteError(
          error.code === 1
            ? 'Location permission was denied. Enter a starting point instead.'
            : 'Your current location could not be found. Enter a starting point instead.'
        );
        setShowStartSearch(true);
      },
      { enableHighAccuracy: false, timeout: 15000, maximumAge: 60000 }
    );
  };

  if (state === 'loading') {
    return (
      <div className="flex items-center text-sm text-gray-500">
        <Loader2 className="w-4 h-4 mr-2 animate-spin text-orange-500" aria-hidden="true" />
        Loading the work location...
      </div>
    );
  }
  if (state !== 'ready') {
    return (
      <p className={`text-sm ${state === 'revoked' ? 'text-gray-600' : 'text-red-600'}`} role="status">
        {message}
      </p>
    );
  }

  const { location, google_maps_url: mapsUrl, can_route: canRoute } = data;
  const confirmed = location.location_status === 'confirmed' && location.lat != null;

  return (
    <div className="space-y-4">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">Exact address</p>
        <p className="text-gray-900 font-medium">{location.address}</p>
      </div>

      {!confirmed && <UnverifiedNote forWorker />}

      {confirmed && hasBrowserMapKey && (
        <SanyuthMap
          lat={location.lat}
          lng={location.lng}
          recenter={!route}
          className="h-72"
          ariaLabel="Map of the work location and route"
        >
          <Marker position={[location.lat, location.lng]} icon={destinationIcon} keyboard={false} />
          {route && (
            <>
              <Marker position={[route.start.lat, route.start.lng]} icon={startIcon} keyboard={false} />
              {route.geometry?.length > 1 && (
                <>
                  <Polyline positions={route.geometry} pathOptions={{ color: '#ea580c', weight: 5, opacity: 0.85 }} />
                  <FitBounds points={route.geometry} />
                </>
              )}
            </>
          )}
        </SanyuthMap>
      )}
      {confirmed && !hasBrowserMapKey && (
        <p className="text-sm text-gray-600">The map is not available right now. Use Navigate for directions.</p>
      )}

      {route && (
        <div className="grid grid-cols-2 gap-3">
          <div className="rounded-lg border border-gray-200 p-3">
            <p className="text-xs text-gray-500">Distance</p>
            <p className="text-lg font-bold text-gray-900">{route.distance_km} km</p>
          </div>
          <div className="rounded-lg border border-gray-200 p-3">
            <p className="text-xs text-gray-500">Travel time (driving)</p>
            <p className="text-lg font-bold text-gray-900">{formatTravelTime(route.duration_minutes)}</p>
          </div>
        </div>
      )}

      {canRoute && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={useCurrentLocation}
              disabled={routing}
              className="inline-flex items-center px-4 py-2 rounded-lg border border-orange-200 bg-white text-sm font-medium text-orange-700 hover:bg-orange-50 disabled:opacity-50"
            >
              {routing ? <Loader2 className="w-4 h-4 mr-2 animate-spin" aria-hidden="true" /> : <Crosshair className="w-4 h-4 mr-2" aria-hidden="true" />}
              Use My Current Location
            </button>
            <button
              type="button"
              onClick={() => setShowStartSearch((s) => !s)}
              className="inline-flex items-center px-4 py-2 rounded-lg border border-gray-200 bg-white text-sm font-medium text-gray-700 hover:bg-gray-50"
            >
              <Route className="w-4 h-4 mr-2" aria-hidden="true" />
              Enter Starting Point
            </button>
          </div>
          {showStartSearch &&
            (hasBrowserMapKey ? (
              <PlaceSearchInput
                label="Starting point"
                placeholder="Search where you are starting from"
                onSelect={(place) => requestRoute(place.lat, place.lng)}
              />
            ) : (
              <p className="text-sm text-gray-600">
                Starting-point search is not available right now. Use Navigate to get directions in Google Maps.
              </p>
            ))}
          {routeError && <p className="text-sm text-red-600" role="alert">{routeError}</p>}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <NavigateButton url={mapsUrl} unverified={!confirmed} />
        <span className="text-xs text-gray-500">Opens Google Maps in a new tab. No live tracking.</span>
      </div>
    </div>
  );
};

const OwnerLocation = ({ location }) => {
  const confirmed = location?.location_status === 'confirmed' && location?.lat != null;
  return (
    <div className="space-y-3">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">Address</p>
        <p className="text-gray-900 font-medium">{location?.address || 'Not specified'}</p>
      </div>
      {!confirmed && <UnverifiedNote />}
      {confirmed && hasBrowserMapKey && (
        <SanyuthMap lat={location.lat} lng={location.lng} className="h-56" ariaLabel="Map of your work location">
          <Marker position={[location.lat, location.lng]} icon={destinationIcon} keyboard={false} />
        </SanyuthMap>
      )}
      <p className="text-xs text-gray-500">
        Workers see only the approximate area until you hire one. The exact address is shared only with the worker
        you hire.
      </p>
    </div>
  );
};

export const JobWorkLocation = ({ job, viewer }) => {
  const [revoked, setRevoked] = useState(false);
  const handleRevoked = useCallback(() => setRevoked(true), []);
  // Start connecting to the map service while the location itself is being loaded
  useEffect(() => {
    warmUpMapConnections();
  }, []);
  return (
    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6 sm:p-8 mb-6">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <h3 className="text-lg font-bold text-gray-900 flex items-center">
          <MapPin className="w-5 h-5 mr-2 text-orange-600" aria-hidden="true" />
          Work Location
        </h3>
        {viewer === 'worker' && !revoked && (
          <span className="inline-flex items-center px-3 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700">
            <ShieldCheck className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
            Shared with you as the hired worker
          </span>
        )}
      </div>
      {viewer === 'worker' ? (
        <WorkerLocation jobId={job.id} onRevoked={handleRevoked} />
      ) : (
        <OwnerLocation location={job.location} />
      )}
    </div>
  );
};

export default JobWorkLocation;
