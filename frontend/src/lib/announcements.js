// Shared announcement labels, limits and helpers (admin, customer and worker portals).
import { formatShortDateTime } from './time';

export const MAX_ANNOUNCEMENT_IMAGES = 2;
export const MAX_TITLE_LENGTH = 150;
export const MAX_DESCRIPTION_LENGTH = 5000;

export const AUDIENCES = [
  { value: 'all', label: 'All Users', hint: 'Customers and workers' },
  { value: 'customers', label: 'Customers Only' },
  { value: 'workers', label: 'Workers Only' }
];

export const PRIORITIES = [
  { value: 'normal', label: 'Normal', className: 'bg-gray-100 text-gray-700' },
  { value: 'important', label: 'Important', className: 'bg-amber-100 text-amber-800' },
  { value: 'urgent', label: 'Urgent', className: 'bg-red-100 text-red-700' }
];

export const STATUSES = [
  { value: 'draft', label: 'Draft', className: 'bg-gray-100 text-gray-700' },
  { value: 'scheduled', label: 'Scheduled', className: 'bg-blue-100 text-blue-800' },
  { value: 'published', label: 'Published', className: 'bg-green-100 text-green-800' },
  { value: 'expired', label: 'Expired', className: 'bg-amber-100 text-amber-800' },
  { value: 'archived', label: 'Archived', className: 'bg-purple-100 text-purple-800' }
];

const find = (options, value) => options.find((o) => o.value === value) || options[0];
export const audienceLabel = (value) => find(AUDIENCES, value).label;
export const priorityOption = (value) => find(PRIORITIES, value);
export const statusOption = (value) => find(STATUSES, value);

// The address of an announcement: the Announcements page with that announcement open
export const announcementPath = (id) => `/announcements?open=${encodeURIComponent(id)}`;

// Lets the notification bell refresh straight away when an announcement has been read
const NOTIFICATIONS_CHANGED = 'sanyuth:notifications-changed';
export const notifyNotificationsChanged = () => window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED));
export const onNotificationsChanged = (handler) => {
  window.addEventListener(NOTIFICATIONS_CHANGED, handler);
  return () => window.removeEventListener(NOTIFICATIONS_CHANGED, handler);
};

// "12 Dec 2026, 3:08 PM", or "" when there is no date
export const formatWhen = (value) => (value ? formatShortDateTime(value) : '');

// ("2026-12-20", "18:30") in the viewer's time zone -> ISO timestamp, or null when incomplete
export const toIsoDateTime = (date, time) => {
  if (!date || !time) return null;
  const value = new Date(`${date}T${time}`);
  return Number.isNaN(value.getTime()) ? null : value.toISOString();
};

// ISO timestamp -> { date: "2026-12-20", time: "18:30" } in the viewer's time zone
export const fromIsoDateTime = (iso) => {
  const value = iso ? new Date(iso) : null;
  if (!value || Number.isNaN(value.getTime())) return { date: '', time: '' };
  const pad = (n) => String(n).padStart(2, '0');
  return {
    date: `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`,
    time: `${pad(value.getHours())}:${pad(value.getMinutes())}`
  };
};
