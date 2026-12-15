// Announcements for customers and workers: the list page, the full-detail popup and the
// worker dashboard's Recent Announcements panel. Admins manage them in AdminAnnouncements.js.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import axios from 'axios';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { AlertCircle, Images, Loader2, Megaphone, X, ZoomIn } from 'lucide-react';
import { API, assetUrl, getErrorMessage } from '../lib/api';
import { announcementPath, formatWhen, notifyNotificationsChanged, priorityOption } from '../lib/announcements';

const PAGE_SIZE = 20;
const RECENT_LIMIT = 4;

export const PriorityBadge = ({ priority }) => {
  const option = priorityOption(priority);
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold whitespace-nowrap ${option.className}`}>
      {option.label}
    </span>
  );
};

// ---------------------------------------------------------------------------
// Full announcement (used by the popup and by the admin preview)
// ---------------------------------------------------------------------------

const ImageViewer = ({ image, onClose }) => (
  <DialogPrimitive.Root open={!!image} onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-[60] bg-black/80" />
      <DialogPrimitive.Content
        aria-describedby={undefined}
        data-testid="announcement-image-viewer"
        className="fixed inset-0 z-[60] flex items-center justify-center p-4 focus:outline-none"
        onClick={onClose}
      >
        <DialogPrimitive.Title className="sr-only">{image?.label}</DialogPrimitive.Title>
        {image && <img src={assetUrl(image.url)} alt={image.label} className="max-w-full max-h-full object-contain rounded-lg" />}
        <DialogPrimitive.Close
          aria-label="Close image"
          className="absolute top-4 right-4 w-11 h-11 flex items-center justify-center rounded-full bg-white text-gray-700 shadow hover:bg-gray-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-500"
        >
          <X className="w-5 h-5" />
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  </DialogPrimitive.Root>
);

export const AnnouncementImages = ({ images = [], title }) => {
  const [viewing, setViewing] = useState(null);
  if (!images.length) return null;
  const single = images.length === 1;
  return (
    <>
      <div className={`grid gap-3 ${single ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2'}`} data-testid="announcement-images">
        {images.map((url, index) => {
          const label = single ? `Image for ${title}` : `Image ${index + 1} of ${images.length} for ${title}`;
          return (
            <button
              key={url}
              type="button"
              onClick={() => setViewing({ url, label })}
              aria-label={`View larger: ${label}`}
              className={`group relative rounded-lg border border-gray-200 bg-gray-50 overflow-hidden focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-500 ${single ? 'h-64 sm:h-96' : 'h-56 sm:h-72'}`}
            >
              <img src={assetUrl(url)} alt={label} className="w-full h-full object-contain" />
              <span className="absolute bottom-2 right-2 p-1.5 rounded-md bg-white/90 text-gray-700 shadow-sm group-hover:text-orange-600">
                <ZoomIn className="w-4 h-4" aria-hidden="true" />
              </span>
            </button>
          );
        })}
      </div>
      <ImageViewer image={viewing} onClose={() => setViewing(null)} />
    </>
  );
};

// Opens the announcement with this id: shows it in full and marks it (and its notification) read
const AnnouncementDetailDialog = ({ announcementId, onClose, onRead }) => {
  const [announcement, setAnnouncement] = useState(null);
  const [error, setError] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const onReadRef = useRef(onRead);
  onReadRef.current = onRead;

  useEffect(() => {
    if (!announcementId) return undefined;
    let current = true;
    setAnnouncement(null);
    setError(null);
    axios.get(`${API}/announcements/${announcementId}`)
      .then(async (response) => {
        if (!current) return;
        setAnnouncement(response.data);
        await axios.put(`${API}/announcements/${announcementId}/read`);
        notifyNotificationsChanged();
        onReadRef.current(announcementId);
      })
      .catch((err) => {
        // Failing to record the read must not hide an announcement that has loaded
        if (current) setError({ gone: err?.response?.status === 404, message: getErrorMessage(err, 'Could not load this announcement.') });
      });
    return () => { current = false; };
  }, [announcementId, attempt]);

  return (
    <DialogPrimitive.Root open={!!announcementId} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          data-testid="announcement-dialog"
          className="fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2 w-[calc(100%-2rem)] max-w-3xl max-h-[90vh] flex flex-col bg-white rounded-xl shadow-xl focus:outline-none"
        >
          <div className="flex items-start justify-between gap-4 px-5 sm:px-6 py-4 border-b border-gray-100">
            <div className="min-w-0">
              <DialogPrimitive.Title className="text-xl font-bold text-gray-900 break-words">
                {announcement?.title || 'Announcement'}
              </DialogPrimitive.Title>
              {announcement && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-2 text-sm text-gray-500">
                  <PriorityBadge priority={announcement.priority} />
                  <span>{formatWhen(announcement.published_at)}</span>
                  {announcement.corrected_at && <span>Updated {formatWhen(announcement.corrected_at)}</span>}
                </div>
              )}
            </div>
            <DialogPrimitive.Close
              aria-label="Close"
              className="p-1 rounded-md text-gray-400 hover:text-gray-600 hover:bg-gray-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-500"
            >
              <X className="w-5 h-5" />
            </DialogPrimitive.Close>
          </div>

          <div className="overflow-y-auto px-5 sm:px-6 py-5 space-y-5">
            {announcement ? (
              <>
                <AnnouncementImages images={announcement.images} title={announcement.title} />
                <p className="text-gray-800 whitespace-pre-line break-words leading-relaxed">{announcement.description}</p>
              </>
            ) : error ? (
              <div className="py-8 text-center" role="alert">
                <AlertCircle className="w-8 h-8 text-gray-400 mx-auto mb-2" />
                <p className="text-gray-700">{error.message}</p>
                {!error.gone && (
                  <button type="button" onClick={() => setAttempt((n) => n + 1)} className="mt-4 px-4 py-2 bg-orange-600 text-white rounded-lg hover:bg-orange-700">
                    Try Again
                  </button>
                )}
              </div>
            ) : (
              <div className="animate-pulse space-y-3" aria-busy="true">
                <div className="h-56 bg-gray-100 rounded-lg" />
                <div className="h-4 bg-gray-100 rounded w-full" />
                <div className="h-4 bg-gray-100 rounded w-2/3" />
              </div>
            )}
          </div>

          <div className="flex justify-end px-5 sm:px-6 py-3 border-t border-gray-100">
            <DialogPrimitive.Close className="px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50">
              Close
            </DialogPrimitive.Close>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
};

// ---------------------------------------------------------------------------
// Announcement previews
// ---------------------------------------------------------------------------

const Thumbnail = ({ announcement, size }) => {
  if (!announcement.thumbnail) return null;
  return (
    <span className={`relative ${size} rounded-md overflow-hidden bg-gray-100 flex-shrink-0`}>
      <img src={assetUrl(announcement.thumbnail)} alt="" className="w-full h-full object-cover" />
      {announcement.image_count > 1 && (
        <span className="absolute bottom-1 right-1 inline-flex items-center gap-0.5 px-1 py-0.5 rounded bg-black/60 text-white text-[10px] font-medium">
          <Images className="w-3 h-3" aria-hidden="true" />{announcement.image_count}
        </span>
      )}
    </span>
  );
};

const AnnouncementCard = ({ announcement, onOpen }) => (
  <button
    type="button"
    onClick={() => onOpen(announcement.id)}
    data-testid={`announcement-${announcement.id}`}
    className={`w-full text-left flex items-start gap-4 p-4 sm:p-5 rounded-lg shadow-sm border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-500 ${
      announcement.is_read ? 'bg-white hover:bg-gray-50' : 'bg-orange-50 border-orange-200 hover:bg-orange-100/60'
    }`}
  >
    <Thumbnail announcement={announcement} size="w-20 h-20 sm:w-24 sm:h-24" />
    <span className="flex-1 min-w-0">
      <span className={`block break-words text-gray-900 ${announcement.is_read ? 'font-medium' : 'font-bold'}`}>{announcement.title}</span>
      <span className="block text-sm text-gray-600 mt-1 line-clamp-2 break-words">{announcement.excerpt}</span>
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-2 text-xs text-gray-500">
        <PriorityBadge priority={announcement.priority} />
        <span>{formatWhen(announcement.published_at)}</span>
        {announcement.is_read ? (
          <span>Read</span>
        ) : (
          <span className="inline-flex items-center font-semibold text-orange-700">
            <span className="w-2 h-2 mr-1.5 rounded-full bg-orange-500" aria-hidden="true" />
            Unread
          </span>
        )}
      </span>
    </span>
  </button>
);

const ListSkeleton = () => (
  <div className="space-y-3 animate-pulse" aria-busy="true">
    {[1, 2, 3].map((i) => <div key={i} className="h-28 bg-gray-100 rounded-lg border" />)}
  </div>
);

// ---------------------------------------------------------------------------
// Announcements page (customers and workers; the server decides what each may see)
// ---------------------------------------------------------------------------

export const AnnouncementsPage = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const openId = searchParams.get('open');
  const [announcements, setAnnouncements] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState(null);
  // Read during this visit; kept apart so a list request already on its way cannot undo it
  const [readIds, setReadIds] = useState(() => new Set());

  const load = useCallback(async (skip = 0) => {
    if (skip) setLoadingMore(true); else setLoading(true);
    setError(null);
    try {
      const response = await axios.get(`${API}/announcements`, { params: { limit: PAGE_SIZE, skip } });
      const items = response.data.announcements;
      setAnnouncements((prev) => (skip ? [...prev, ...items.filter((a) => !prev.some((p) => p.id === a.id))] : items));
      setTotal(response.data.total);
    } catch (err) {
      setError(getErrorMessage(err, 'Could not load announcements.'));
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // The open announcement lives in the address, so the dashboard and the bell can link to it
  const open = (id) => setSearchParams({ open: id }, { replace: true });
  const close = () => setSearchParams({}, { replace: true });
  const markRead = (id) => {
    setReadIds((prev) => new Set(prev).add(id));
    // Opened from a notification that arrived after this list was loaded
    if (!loading && !announcements.some((a) => a.id === id)) load();
  };

  return (
    <div className="p-6 max-w-4xl mx-auto">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-900">Announcements</h1>
        <p className="text-gray-600">News and updates from Sanyuth</p>
      </div>

      {loading ? (
        <ListSkeleton />
      ) : error && announcements.length === 0 ? (
        <div className="bg-white rounded-lg shadow-sm border px-6 py-10 text-center" role="alert">
          <AlertCircle className="w-8 h-8 text-red-500 mx-auto mb-2" />
          <p className="text-gray-700 mb-4">{error}</p>
          <button type="button" onClick={() => load()} className="px-4 py-2 bg-orange-600 text-white rounded-lg hover:bg-orange-700">Try Again</button>
        </div>
      ) : announcements.length === 0 ? (
        <div className="bg-white rounded-lg shadow-sm border px-6 py-12 text-center">
          <Megaphone className="w-12 h-12 text-gray-300 mx-auto mb-3" />
          <p className="text-gray-700 font-medium">No announcements right now</p>
          <p className="text-sm text-gray-500 mt-1">New announcements will appear here and in your notifications.</p>
        </div>
      ) : (
        <div className="space-y-3" data-testid="announcement-list">
          {announcements.map((a) => <AnnouncementCard key={a.id} announcement={{ ...a, is_read: a.is_read || readIds.has(a.id) }} onOpen={open} />)}
          {error && <p className="text-sm text-red-600 text-center" role="alert">{error}</p>}
          {announcements.length < total && (
            <div className="text-center pt-2">
              <button
                type="button"
                onClick={() => load(announcements.length)}
                disabled={loadingMore}
                className="inline-flex items-center px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 disabled:opacity-60"
              >
                {loadingMore && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                Show More
              </button>
            </div>
          )}
        </div>
      )}

      <AnnouncementDetailDialog announcementId={openId} onClose={close} onRead={markRead} />
    </div>
  );
};

// ---------------------------------------------------------------------------
// Worker dashboard panel
// ---------------------------------------------------------------------------

export const RecentAnnouncements = () => {
  const navigate = useNavigate();
  const [announcements, setAnnouncements] = useState(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    axios.get(`${API}/announcements`, { params: { limit: RECENT_LIMIT } })
      .then((response) => setAnnouncements(response.data.announcements))
      .catch(() => setError(true));
  }, []);

  return (
    <div className="bg-white rounded-lg shadow-sm border overflow-hidden" data-testid="recent-announcements">
      <div className="px-6 py-4 border-b border-gray-100 flex justify-between items-center bg-gray-50">
        <h2 className="text-lg font-bold text-gray-900">Recent Announcements</h2>
        <button onClick={() => navigate('/announcements')} className="text-sm text-orange-600 font-semibold hover:text-orange-700">
          View All
        </button>
      </div>
      <div className="divide-y divide-gray-100">
        {error ? (
          <p className="p-8 text-center text-gray-500">Could not load announcements.</p>
        ) : !announcements ? (
          <div className="p-4 space-y-3 animate-pulse" aria-busy="true">
            {[1, 2].map((i) => <div key={i} className="h-16 bg-gray-100 rounded" />)}
          </div>
        ) : announcements.length === 0 ? (
          <p className="p-8 text-center text-gray-500 italic">No announcements right now.</p>
        ) : (
          announcements.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => navigate(announcementPath(a.id))}
              data-testid={`recent-announcement-${a.id}`}
              className="w-full text-left p-4 flex items-start gap-3 hover:bg-gray-50 transition-colors group focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-orange-500"
            >
              <Thumbnail announcement={a} size="w-14 h-14" />
              <span className="flex-1 min-w-0">
                <span className="flex items-start justify-between gap-2">
                  <span className={`text-gray-900 group-hover:text-orange-600 transition-colors line-clamp-1 break-words ${a.is_read ? 'font-medium' : 'font-bold'}`}>{a.title}</span>
                  {!a.is_read && (
                    <span className="w-2 h-2 mt-2 bg-orange-500 rounded-full flex-shrink-0"><span className="sr-only">Unread</span></span>
                  )}
                </span>
                <span className="block text-sm text-gray-500 line-clamp-1 break-words">{a.excerpt}</span>
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1.5 text-xs text-gray-500">
                  <PriorityBadge priority={a.priority} />
                  <span>{formatWhen(a.published_at)}</span>
                </span>
              </span>
            </button>
          ))
        )}
      </div>
    </div>
  );
};
