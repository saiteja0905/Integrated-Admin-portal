// 12-hour time display used everywhere in the app, matching the time picker ("9:05 AM").
// Display only: stored and API values stay "HH:MM" (24-hour) or ISO timestamps.
import { formatTime12 } from './workerProfile';

const HH_MM = /^(\d{1,2}):(\d{2})(?::\d{2})?$/;

// "14:30" -> "2:30 PM". Anything that is not a clock time is shown unchanged.
export const formatTime12h = (value) => {
  const text = String(value ?? '').trim();
  const match = HH_MM.exec(text);
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return text;
  return formatTime12(`${match[1]}:${match[2]}`);
};

// ("09:00", "17:00") -> "9:00 AM - 5:00 PM"
export const formatTimeRange = (start, end, separator = ' - ') =>
  `${formatTime12h(start)}${separator}${formatTime12h(end)}`;

// "14:30 - 15:15" (a range sent by the API as one text) -> "2:30 PM - 3:15 PM"
export const formatTimeRangeText = (text) => {
  const parts = String(text ?? '').split(' - ');
  return parts.length === 2 ? formatTimeRange(parts[0], parts[1]) : String(text ?? '');
};

const toDate = (value) => {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

// The clock time of a timestamp in the viewer's time zone, e.g. "6:30 PM"
export const formatClockTime = (value) => {
  const date = toDate(value);
  return date ? formatTime12(`${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`) : '';
};

// The browser's usual date followed by the 12-hour time, e.g. "3/12/2026, 6:30 PM"
export const formatLocalDateTime = (value) => {
  const date = toDate(value);
  return date ? `${date.toLocaleDateString()}, ${formatClockTime(date)}` : '';
};

// "3 Dec 2026, 6:30 PM" (Indian date style used by deadlines and tickets)
export const formatShortDateTime = (value) => {
  const date = toDate(value);
  return date
    ? `${date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}, ${formatClockTime(date)}`
    : '';
};
