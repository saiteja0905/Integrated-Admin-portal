// Post a Job work location: search (Geoapify autocomplete), check the pin on the map,
// drag it if needed (the backend looks up the new address), then Confirm Location.
// If location search is unavailable the customer can type the address instead; it is
// saved and shown as an unverified address, never with made-up coordinates.
import React, { memo, useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle, Loader2, MapPin, Pencil, Search } from 'lucide-react';
import { getErrorMessage } from '../lib/api';
import {
  EMPTY_LOCATION,
  fetchGeoConfig,
  hasBrowserMapKey,
  normalizeSearchText,
  peekCachedPlaces,
  reverseGeocodePin,
  searchPlaces,
  useDebouncedValue,
  warmUpMapConnections
} from '../lib/geo';
import { Marker, SanyuthMap, destinationIcon } from './SanyuthMap';

const MIN_SEARCH_LENGTH = 3;
const inputClass =
  'w-full pl-10 pr-10 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-orange-500 focus:border-transparent';

// Address search box with a suggestion list (also used for a worker's starting point)
export const PlaceSearchInput = ({
  label,
  placeholder = 'Search for an area, street or landmark',
  initialText = '',
  onSelect,
  onTextChange,
  onStatusChange,
  autoFocus = false
}) => {
  const inputId = useId();
  const listId = `${inputId}-list`;
  const [text, setText] = useState(initialText);
  const [results, setResults] = useState([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');
  const [searched, setSearched] = useState(false);
  const skipNextSearch = useRef(Boolean(initialText));
  // Searches run on the normalised text, so extra spaces don't start a duplicate request
  const query = normalizeSearchText(useDebouncedValue(text));

  useEffect(() => {
    warmUpMapConnections();
  }, []);

  useEffect(() => {
    if (skipNextSearch.current) {
      skipNextSearch.current = false;
      return undefined;
    }
    if (query.length < MIN_SEARCH_LENGTH) {
      setResults([]);
      setSearched(false);
      setError('');
      return undefined;
    }
    const controller = new AbortController();
    setSearching(true);
    setError('');
    searchPlaces(query, controller.signal)
      .then((places) => {
        setResults(places);
        setSearched(true);
        setActive(-1);
        setOpen(true);
        onStatusChange?.({ error: '', empty: places.length === 0 });
      })
      .catch((err) => {
        if (err?.name === 'AbortError') return;
        setResults([]);
        setError(err.message || 'Location search failed. Please try again.');
        onStatusChange?.({ error: err.message, empty: false });
      })
      .finally(() => {
        if (!controller.signal.aborted) setSearching(false);
      });
    // A newer query (or leaving the page) cancels this request
    return () => controller.abort();
  }, [query]);

  const choose = (place) => {
    // Don't search for the chosen address itself (only when that changes the query)
    skipNextSearch.current = normalizeSearchText(place.address) !== query;
    setText(place.address);
    setOpen(false);
    setResults([]);
    onSelect(place);
  };

  const onKeyDown = (event) => {
    if (!open || results.length === 0) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive((i) => (i + 1) % results.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((i) => (i <= 0 ? results.length - 1 : i - 1));
    } else if (event.key === 'Enter' && active >= 0) {
      event.preventDefault();
      choose(results[active]);
    } else if (event.key === 'Escape') {
      setOpen(false);
    }
  };

  const showNoResults = open && searched && !searching && !error && results.length === 0;

  return (
    <div>
      {label && (
        <label htmlFor={inputId} className="block text-sm font-medium text-gray-700 mb-2">
          {label}
        </label>
      )}
      <div className="relative">
        <Search className="absolute left-3 top-3.5 w-5 h-5 text-gray-400" aria-hidden="true" />
        <input
          id={inputId}
          type="text"
          role="combobox"
          aria-expanded={open && results.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
          autoComplete="off"
          autoFocus={autoFocus}
          value={text}
          placeholder={placeholder}
          onChange={(e) => {
            const next = e.target.value;
            setText(next);
            onTextChange?.(next);
            // A search the user already made shows again at once, with no request
            const cached = normalizeSearchText(next).length >= MIN_SEARCH_LENGTH ? peekCachedPlaces(next) : null;
            if (cached) {
              setResults(cached);
              setSearched(true);
              setError('');
              setActive(-1);
              setOpen(true);
            }
          }}
          onKeyDown={onKeyDown}
          onFocus={() => results.length > 0 && setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          className={inputClass}
        />
        {searching && (
          <Loader2 className="absolute right-3 top-3.5 w-5 h-5 text-orange-500 animate-spin" aria-label="Searching" />
        )}
        {open && results.length > 0 && (
          <ul
            id={listId}
            role="listbox"
            className="absolute z-[1000] mt-1 w-full max-h-72 overflow-auto rounded-lg border border-gray-200 bg-white shadow-lg"
          >
            {results.map((place, index) => (
              <li
                key={`${place.place_id || place.address}-${index}`}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={index === active}
                onMouseDown={(e) => {
                  e.preventDefault();
                  choose(place);
                }}
                onMouseEnter={() => setActive(index)}
                className={`flex items-start gap-2 px-4 py-3 text-sm cursor-pointer ${
                  index === active ? 'bg-orange-50 text-orange-900' : 'text-gray-700 hover:bg-gray-50'
                }`}
              >
                <MapPin className="w-4 h-4 mt-0.5 flex-shrink-0 text-orange-500" aria-hidden="true" />
                <span>{place.address}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {text.trim().length > 0 && text.trim().length < MIN_SEARCH_LENGTH && (
        <p className="mt-1 text-xs text-gray-500">Type at least {MIN_SEARCH_LENGTH} characters to search.</p>
      )}
      {showNoResults && (
        <p className="mt-1 text-sm text-gray-600" role="status">
          No places found. Try a nearby landmark, area or street name.
        </p>
      )}
      {error && (
        <p className="mt-1 text-sm text-red-600" role="alert">{error}</p>
      )}
    </div>
  );
};

export const isLocationReady = (location) =>
  Boolean(
    location &&
      ((location.confirmed && location.lat != null && location.lng != null && location.address) ||
        (location.manual && location.address && location.address.trim()))
  );

const PIN_MOVE_THRESHOLD = 0.00001; // about 1 m: a smaller move keeps the current address

const LocationPickerComponent = ({ value, onChange }) => {
  const location = value || EMPTY_LOCATION;
  const [mode, setMode] = useState(location.manual || !hasBrowserMapKey ? 'manual' : 'search');
  const [pending, setPending] = useState(location.confirmed ? location : null);
  const [markerKey, setMarkerKey] = useState(0);
  const [resolving, setResolving] = useState(false);
  const [pinMessage, setPinMessage] = useState('');
  const [searchTrouble, setSearchTrouble] = useState(false);
  const [serverLookup, setServerLookup] = useState(null);
  // Increases with every new search result or pin move; an older lookup's answer is ignored
  const lookupRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    warmUpMapConnections();
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    fetchGeoConfig().then((config) => active && setServerLookup(Boolean(config?.server_geocoding_enabled)));
    return () => {
      active = false;
    };
  }, []);

  const clearConfirmation = () => {
    if (location.confirmed || location.manual) onChange({ ...EMPTY_LOCATION });
  };

  const handleSelect = (place) => {
    lookupRef.current += 1;
    setResolving(false);
    setPending(place);
    setPinMessage('');
    setMarkerKey((k) => k + 1);
    onChange({ ...EMPTY_LOCATION }); // not confirmed until the customer clicks Confirm
  };

  const handleDragEnd = async (event) => {
    const { lat, lng } = event.target.getLatLng();
    if (
      pending &&
      Math.abs(lat - pending.lat) < PIN_MOVE_THRESHOLD &&
      Math.abs(lng - pending.lng) < PIN_MOVE_THRESHOLD
    ) {
      return; // the pin barely moved: keep the address, no new lookup
    }
    if (serverLookup === false) {
      setPinMessage('Moving the pin is unavailable because the address lookup service is not set up. Search for a more precise address instead.');
      setMarkerKey((k) => k + 1); // put the pin back where the address is
      return;
    }
    const lookup = ++lookupRef.current;
    const isCurrent = () => mountedRef.current && lookup === lookupRef.current;
    setResolving(true);
    setPinMessage('');
    onChange({ ...EMPTY_LOCATION });
    try {
      const place = await reverseGeocodePin(lat, lng);
      if (isCurrent()) setPending({ ...place, lat, lng });
    } catch (error) {
      if (isCurrent()) {
        setPinMessage(`${getErrorMessage(error, 'Could not find the address for that spot.')} The pin was moved back.`);
        setMarkerKey((k) => k + 1);
      }
    } finally {
      if (isCurrent()) setResolving(false);
    }
  };

  // Stable marker props: other form fields re-rendering must not reset the marker
  const dragEndRef = useRef(handleDragEnd);
  dragEndRef.current = handleDragEnd;
  const markerEvents = useMemo(() => ({ dragend: (event) => dragEndRef.current(event) }), []);
  const pendingLat = pending?.lat;
  const pendingLng = pending?.lng;
  const markerPosition = useMemo(() => [pendingLat, pendingLng], [pendingLat, pendingLng]);

  const confirm = () => {
    if (!pending) return;
    onChange({ ...EMPTY_LOCATION, ...pending, confirmed: true, manual: false });
  };

  if (mode === 'manual') {
    return (
      <div className="space-y-3">
        <label htmlFor="manual-job-address" className="block text-sm font-medium text-gray-700">
          Work Location *
        </label>
        <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0" aria-hidden="true" />
          <p>
            {hasBrowserMapKey
              ? 'You are typing the address yourself.'
              : 'Location search and the map are not available right now.'}{' '}
            This address will be saved as <strong>unverified</strong>: it is not checked on a map, so the hired worker
            gets the address text only, with no map pin or route.
          </p>
        </div>
        <div className="relative">
          <MapPin className="absolute left-3 top-3.5 w-5 h-5 text-gray-400" aria-hidden="true" />
          <input
            id="manual-job-address"
            type="text"
            value={location.manual ? location.address : ''}
            maxLength={500}
            onChange={(e) => onChange({ ...EMPTY_LOCATION, address: e.target.value, manual: true })}
            placeholder="House or flat, street, area, city"
            className={inputClass}
          />
        </div>
        {hasBrowserMapKey && (
          <button
            type="button"
            onClick={() => {
              setMode('search');
              onChange({ ...EMPTY_LOCATION });
            }}
            className="text-sm font-medium text-orange-600 hover:text-orange-700"
          >
            Search on the map instead
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <PlaceSearchInput
        label="Work Location *"
        placeholder="Search the work location (area, street or landmark)"
        initialText={pending?.address || ''}
        onSelect={handleSelect}
        onTextChange={clearConfirmation}
        onStatusChange={({ error, empty }) => setSearchTrouble(Boolean(error) || empty)}
      />

      {!pending && (
        <p className="text-sm text-gray-500">
          Pick a suggestion to see it on the map. You'll confirm the exact spot next.
        </p>
      )}

      {pending && (
        <div className="space-y-3">
          <SanyuthMap lat={pending.lat} lng={pending.lng} focusKey={markerKey} ariaLabel="Work location map" className="h-72">
            <Marker
              key={markerKey}
              position={markerPosition}
              icon={destinationIcon}
              draggable={!location.confirmed && !resolving}
              keyboard={false}
              eventHandlers={markerEvents}
            />
          </SanyuthMap>

          {location.confirmed ? (
            <div className="flex items-start justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 p-4">
              <div className="flex items-start gap-2">
                <CheckCircle className="w-5 h-5 mt-0.5 text-emerald-600 flex-shrink-0" aria-hidden="true" />
                <div>
                  <p className="text-sm font-semibold text-emerald-800">Location confirmed</p>
                  <p className="text-sm text-emerald-900">{location.address}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onChange({ ...EMPTY_LOCATION })}
                className="flex items-center text-sm font-medium text-orange-600 hover:text-orange-700 flex-shrink-0"
              >
                <Pencil className="w-4 h-4 mr-1" aria-hidden="true" />
                Change
              </button>
            </div>
          ) : (
            <div className="rounded-lg border border-gray-200 bg-gray-50 p-4 space-y-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">Selected address</p>
                <p className="text-sm text-gray-900" aria-live="polite">
                  {resolving ? 'Finding the address for the new pin position...' : pending.address}
                </p>
              </div>
              <p className="text-xs text-gray-500">
                {serverLookup === false
                  ? 'Check the pin. If it is not exactly right, search for a more precise address.'
                  : 'Not exactly right? Drag the pin to the work spot; the address updates automatically.'}
              </p>
              {pinMessage && <p className="text-sm text-red-600" role="alert">{pinMessage}</p>}
              <button
                type="button"
                onClick={confirm}
                disabled={resolving}
                className="inline-flex items-center px-4 py-2 rounded-lg bg-orange-600 text-white text-sm font-medium hover:bg-orange-700 disabled:opacity-50"
              >
                {resolving ? <Loader2 className="w-4 h-4 mr-2 animate-spin" aria-hidden="true" /> : <CheckCircle className="w-4 h-4 mr-2" aria-hidden="true" />}
                Confirm Location
              </button>
            </div>
          )}
        </div>
      )}

      {searchTrouble && !pending && (
        <button
          type="button"
          onClick={() => {
            setMode('manual');
            onChange({ ...EMPTY_LOCATION, manual: true });
          }}
          className="text-sm font-medium text-orange-600 hover:text-orange-700"
        >
          Can't find it? Type the address instead (saved as unverified)
        </button>
      )}
    </div>
  );
};

// Re-renders only when its own value or onChange changes, not on every keystroke
// in the other Post a Job fields
export const LocationPicker = memo(LocationPickerComponent);

export default LocationPicker;
