// Shared Leaflet map for Sanyuth: Geoapify tiles (OpenStreetMap data) with attribution,
// an orange pin marker, and helpers to keep the view on the marker or route.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { MapContainer, Marker, Polyline, TileLayer, useMap } from 'react-leaflet';
import { TILE_ATTRIBUTION, TILE_URL } from '../lib/geo';

const pinSvg = (fill) => `
<svg xmlns="http://www.w3.org/2000/svg" width="32" height="42" viewBox="0 0 32 42" aria-hidden="true">
  <path d="M16 0C7.2 0 0 7.1 0 15.9 0 27.8 16 42 16 42s16-14.2 16-26.1C32 7.1 24.8 0 16 0z" fill="${fill}"/>
  <circle cx="16" cy="16" r="6.5" fill="#fff"/>
</svg>`;

export const destinationIcon = L.divIcon({
  className: 'sanyuth-map-pin',
  html: pinSvg('#ea580c'),
  iconSize: [32, 42],
  iconAnchor: [16, 42]
});

export const startIcon = L.divIcon({
  className: 'sanyuth-map-pin',
  html: `<span style="display:block;width:18px;height:18px;border-radius:9999px;background:#2563eb;border:3px solid #fff;box-shadow:0 0 0 1px rgba(0,0,0,.25)"></span>`,
  iconSize: [18, 18],
  iconAnchor: [9, 9]
});

// Keep the map centred on the point. With a focusKey it re-centres only when the key
// changes (a new search result), not when the customer has just dragged the pin.
const Recenter = ({ lat, lng, focusKey }) => {
  const map = useMap();
  const target = useRef([lat, lng]);
  target.current = [lat, lng];
  const trigger = focusKey === undefined ? `${lat},${lng}` : focusKey;
  useEffect(() => {
    map.setView(target.current, map.getZoom(), { animate: false });
  }, [map, trigger]);
  return null;
};

// Fit the view to a set of [lat, lng] points (route preview)
export const FitBounds = ({ points }) => {
  const map = useMap();
  const lastKey = useRef('');
  useEffect(() => {
    if (!points || points.length < 2) return;
    const key = `${points.length}:${points[0]}:${points[points.length - 1]}`;
    if (key === lastKey.current) return;
    lastKey.current = key;
    map.fitBounds(L.latLngBounds(points), { padding: [28, 28] });
  }, [map, points]);
  return null;
};

export const SanyuthMap = ({
  lat,
  lng,
  zoom = 16,
  recenter = true,
  focusKey,
  className = 'h-64',
  ariaLabel = 'Map',
  children
}) => {
  const [tilesFailed, setTilesFailed] = useState(false);
  const [tilesLoading, setTilesLoading] = useState(true);
  // Stable handlers, so re-renders don't detach and re-attach Leaflet listeners
  const tileEvents = useMemo(
    () => ({
      loading: () => setTilesLoading(true),
      load: () => setTilesLoading(false),
      tileerror: () => setTilesFailed(true)
    }),
    []
  );
  return (
    // isolate + z-0 keep Leaflet's panes below the app header, menus and dialogs
    <div
      className={`relative isolate z-0 overflow-hidden rounded-lg border border-gray-200 bg-gray-100 ${className}`}
      role="region"
      aria-label={ariaLabel}
    >
      <MapContainer center={[lat, lng]} zoom={zoom} scrollWheelZoom={false} className="h-full w-full">
        <TileLayer
          url={TILE_URL}
          attribution={TILE_ATTRIBUTION}
          maxZoom={20}
          updateWhenZooming={false}
          eventHandlers={tileEvents}
        />
        {recenter && <Recenter lat={lat} lng={lng} focusKey={focusKey} />}
        {children}
      </MapContainer>
      {tilesLoading && !tilesFailed && (
        <div className="pointer-events-none absolute right-2 top-2 z-[500] flex items-center gap-1.5 rounded-md bg-white/95 px-2 py-1 text-xs text-gray-600 shadow-sm border border-gray-200" role="status">
          <span className="h-3 w-3 animate-spin rounded-full border-2 border-orange-500 border-t-transparent" aria-hidden="true" />
          Loading map...
        </div>
      )}
      {tilesFailed && (
        <div className="absolute left-12 right-2 top-2 z-[500] rounded-md bg-white/95 px-3 py-2 text-xs text-amber-800 shadow-sm border border-amber-200">
          Map tiles could not load. The location details below are still correct.
        </div>
      )}
    </div>
  );
};

export { Marker, Polyline };
