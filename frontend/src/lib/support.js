// Shared labels and formatting for Help Center support tickets.
import { formatClockTime, formatShortDateTime } from './time';

export const TICKET_STATUSES = ['open', 'in_progress', 'waiting_for_user', 'resolved', 'closed'];
export const TICKET_PRIORITIES = ['low', 'medium', 'high', 'urgent'];

const STATUS_STYLES = {
  open: 'bg-blue-100 text-blue-800',
  in_progress: 'bg-amber-100 text-amber-800',
  waiting_for_user: 'bg-purple-100 text-purple-800',
  resolved: 'bg-green-100 text-green-800',
  closed: 'bg-gray-100 text-gray-700'
};

const PRIORITY_STYLES = {
  low: 'bg-gray-100 text-gray-700',
  medium: 'bg-blue-50 text-blue-700',
  high: 'bg-orange-100 text-orange-800',
  urgent: 'bg-red-100 text-red-800'
};

export const ticketStatusLabel = (status, userRole) => {
  if (status === 'waiting_for_user') {
    if (userRole === 'customer') return 'Waiting for Customer';
    if (userRole === 'worker') return 'Waiting for Worker';
    return 'Waiting for User';
  }
  return {
    open: 'Open',
    in_progress: 'In Progress',
    resolved: 'Resolved',
    closed: 'Closed'
  }[status] || status;
};

export const ticketStatusClass = (status) => STATUS_STYLES[status] || 'bg-gray-100 text-gray-700';

export const priorityLabel = (priority) =>
  priority ? priority.charAt(0).toUpperCase() + priority.slice(1) : '';

export const priorityClass = (priority) => PRIORITY_STYLES[priority] || 'bg-gray-100 text-gray-700';

export const isTicketClosed = (status) => status === 'resolved' || status === 'closed';

// The API returns naive UTC timestamps from the local mock database; treat them as UTC.
const toDate = (value) => {
  if (!value) return null;
  const text = String(value);
  const hasZone = /([zZ]|[+-]\d{2}:?\d{2})$/.test(text);
  const date = new Date(hasZone ? text : `${text}Z`);
  return Number.isNaN(date.getTime()) ? null : date;
};

// "3 Dec 2026, 6:30 PM" (12-hour time, like the time picker)
export const formatDateTime = (value) => {
  const date = toDate(value);
  return date ? formatShortDateTime(date) : '';
};

export const formatTime = (value) => {
  const date = toDate(value);
  return date ? formatClockTime(date) : '';
};

export const newClientId = () =>
  (window.crypto?.randomUUID ? window.crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);
