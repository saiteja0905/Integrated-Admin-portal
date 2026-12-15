// Admin Announcement Management: summary, list, create/edit/correct form, preview and statistics.
// Customers and workers read announcements in Announcements.js.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { toast } from 'sonner';
import {
  AlertCircle, Archive, ArrowLeft, CalendarClock, CalendarX, CheckCircle, ChevronLeft, ChevronRight, Edit, Eye,
  FileText, ImagePlus, Loader2, Megaphone, Plus, RefreshCw, Search, Send, Trash2, X
} from 'lucide-react';
import { API, assetUrl, getErrorMessage } from '../lib/api';
import {
  AUDIENCES, MAX_ANNOUNCEMENT_IMAGES, MAX_DESCRIPTION_LENGTH, MAX_TITLE_LENGTH, PRIORITIES, STATUSES,
  audienceLabel, formatWhen, fromIsoDateTime, statusOption, toIsoDateTime
} from '../lib/announcements';
import { AnnouncementImages, PriorityBadge } from './Announcements';
import { IconAction, Modal, newRequestId } from './AdminUserManagement';
import { TimePickerField } from './TimePickerField';

const ADMIN_API = `${API}/admin/announcements`;
const PAGE_SIZE = 20;
const REFRESH_MS = 30000; // scheduled announcements go out, and people read, while this page is open
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const NONE = '—';

const FIELD = 'w-full px-3 py-2 border rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-orange-500 focus:border-transparent';
const fieldClass = (error) => `${FIELD} ${error ? 'border-red-400' : 'border-gray-300'}`;
const PRIMARY = 'inline-flex items-center justify-center px-4 py-2 bg-orange-600 text-white rounded-lg hover:bg-orange-700 disabled:opacity-60';
const SECONDARY = 'inline-flex items-center justify-center px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 disabled:opacity-50';

const StatusBadge = ({ status }) => {
  const option = statusOption(status);
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium whitespace-nowrap ${option.className}`}>{option.label}</span>
  );
};

// ---------------------------------------------------------------------------
// Preview and details
// ---------------------------------------------------------------------------

const Facts = ({ rows }) => (
  <dl className="grid grid-cols-[minmax(0,8rem)_1fr] gap-x-3 gap-y-2 text-sm">
    {rows.filter(([, value]) => value).map(([label, value]) => (
      <React.Fragment key={label}>
        <dt className="text-gray-500">{label}</dt>
        <dd className="text-gray-900 min-w-0 break-words">{value}</dd>
      </React.Fragment>
    ))}
  </dl>
);

const Content = ({ announcement }) => (
  <div className="rounded-lg border border-gray-200 p-4 sm:p-5 space-y-4">
    <div>
      <h3 className="text-xl font-bold text-gray-900 break-words">{announcement.title}</h3>
      <div className="mt-2"><PriorityBadge priority={announcement.priority} /></div>
    </div>
    <AnnouncementImages images={announcement.images} title={announcement.title} />
    {announcement.description
      ? <p className="text-gray-800 whitespace-pre-line break-words leading-relaxed">{announcement.description}</p>
      : <p className="text-gray-400 italic">No description yet</p>}
  </div>
);

// mode: 'publish' | 'schedule' | 'correct'
const PreviewDialog = ({ preview, busy, error, onClose, onConfirm }) => {
  const { announcement, mode } = preview || {};
  const label = { publish: 'Publish Now', schedule: 'Schedule Announcement', correct: 'Publish Correction' }[mode];
  return (
    <Modal open={!!preview} onClose={onClose} busy={busy} title="Preview Announcement" description="Check it before it goes out." size="max-w-3xl" testId="announcement-preview">
      {announcement && (
        <div className="overflow-y-auto px-5 sm:px-6 py-4 space-y-4">
          <Content announcement={announcement} />
          <Facts rows={[
            ['Audience', audienceLabel(announcement.target_audience)],
            ['Publication', {
              publish: 'Immediately. Everyone in this audience is notified.',
              schedule: `${formatWhen(announcement.scheduled_at)} (automatic)`,
              correct: `Published ${formatWhen(announcement.published_at)}. Nobody is notified again.`
            }[mode]],
            ['Expires', announcement.expires_at ? formatWhen(announcement.expires_at) : 'Never'],
            ['What changed', announcement.note]
          ]} />
          {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
        </div>
      )}
      <div className="flex flex-wrap justify-end gap-2 px-5 sm:px-6 py-3 border-t border-gray-100">
        <button type="button" onClick={onClose} disabled={busy} className={SECONDARY}>Go Back</button>
        <button type="button" onClick={onConfirm} disabled={busy} className={PRIMARY} data-testid="confirm-publish">
          {busy ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Send className="w-4 h-4 mr-2" />}
          {label}
        </button>
      </div>
    </Modal>
  );
};

const ReadStatistics = ({ stats }) => (
  <section className="rounded-lg border border-gray-200 p-4" data-testid="read-statistics">
    <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-3">Read Statistics</h3>
    <dl className="grid grid-cols-2 sm:grid-cols-4 gap-4">
      {[
        ['Recipients', stats.total_recipients],
        ['Read', stats.read_count],
        ['Not read', stats.unread_count],
        ['Read percentage', `${stats.read_percentage}%`]
      ].map(([label, value]) => (
        <div key={label}>
          <dt className="text-sm text-gray-500">{label}</dt>
          <dd className="text-xl font-bold text-gray-900">{value}</dd>
        </div>
      ))}
    </dl>
    <div className="mt-3 h-2 rounded-full bg-gray-100 overflow-hidden" aria-hidden="true">
      <div className="h-full bg-orange-500" style={{ width: `${stats.read_percentage}%` }} />
    </div>
  </section>
);

const ViewDialog = ({ announcement, onClose }) => (
  <Modal open={!!announcement} onClose={onClose} title="Announcement Details" size="max-w-3xl" testId="announcement-details">
    {announcement && (
      <div className="overflow-y-auto px-5 sm:px-6 py-4 space-y-4">
        {announcement.stats && <ReadStatistics stats={announcement.stats} />}
        <Content announcement={announcement} />
        <Facts rows={[
          ['Status', <StatusBadge key="s" status={announcement.status} />],
          ['Audience', audienceLabel(announcement.target_audience)],
          ['Scheduled for', formatWhen(announcement.scheduled_at)],
          ['Published', formatWhen(announcement.published_at)],
          ['Expires', formatWhen(announcement.expires_at) || 'Never'],
          ['Corrected', formatWhen(announcement.corrected_at)],
          ['Archived', formatWhen(announcement.archived_at)],
          ['Created', `${formatWhen(announcement.created_at)} by ${announcement.created_by_name}`]
        ]} />
        {announcement.revisions.length > 0 && (
          <section className="rounded-lg border border-gray-200 p-4" data-testid="announcement-revisions">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-3">Earlier Versions</h3>
            <ul className="divide-y divide-gray-100">
              {announcement.revisions.map((r) => (
                <li key={r.replaced_at} className="py-3 first:pt-0 last:pb-0 text-sm">
                  <p className="text-xs text-gray-500">
                    Replaced {formatWhen(r.replaced_at)} by {r.replaced_by_name}: {r.note}
                  </p>
                  <p className="font-medium text-gray-900 mt-1 break-words">{r.title}</p>
                  <p className="text-gray-600 whitespace-pre-line break-words">{r.description}</p>
                  {r.images?.length > 0 && (
                    <div className="flex gap-2 mt-2">
                      {r.images.map((url) => <img key={url} src={assetUrl(url)} alt="Earlier attachment" className="w-16 h-16 rounded-md object-cover border border-gray-200" />)}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    )}
  </Modal>
);

const ConfirmDialog = ({ confirm, onClose, onDone }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const running = useRef(false);
  useEffect(() => { setBusy(false); setError(null); running.current = false; }, [confirm]);

  const run = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await confirm.run();
      onDone();
    } catch (err) {
      setError(getErrorMessage(err, 'That did not work. Please try again.'));
      setBusy(false);
      running.current = false;
    }
  };

  return (
    <Modal open={!!confirm} onClose={onClose} busy={busy} title={confirm?.title} description={confirm?.description} testId="announcement-confirm">
      {error && <p className="px-5 sm:px-6 pt-4 text-sm text-red-600" role="alert">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2 px-5 sm:px-6 py-4">
        <button type="button" onClick={onClose} disabled={busy} className={SECONDARY}>{confirm?.cancelLabel || 'Cancel'}</button>
        <button
          type="button"
          onClick={run}
          disabled={busy}
          data-testid="confirm-action"
          className="inline-flex items-center justify-center px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 disabled:opacity-60"
        >
          {busy && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
          {confirm?.label}
        </button>
      </div>
    </Modal>
  );
};

// ---------------------------------------------------------------------------
// Image attachments
// ---------------------------------------------------------------------------

const checkImage = (file) => {
  if (!IMAGE_TYPES.includes(file.type)) return `${file.name}: choose a JPG, PNG or WEBP image.`;
  if (file.size > MAX_IMAGE_BYTES) return `${file.name} is larger than 10 MB. Choose a smaller image.`;
  return null;
};

const ImageAttachments = ({ images, onChange, onUploaded, onRemoved, onBusy }) => {
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState(null);
  const inputRef = useRef(null);
  const replaceIndex = useRef(null);
  const free = MAX_ANNOUNCEMENT_IMAGES - images.length;

  const choose = (index = null) => {
    replaceIndex.current = index;
    inputRef.current.multiple = index === null && free > 1;
    inputRef.current.click();
  };

  const handleFiles = async (event) => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (!files.length) return;
    setError(null);
    const index = replaceIndex.current;
    if (files.length > (index === null ? free : 1)) {
      setError(`You can attach at most ${MAX_ANNOUNCEMENT_IMAGES} images.`);
      return;
    }
    const problem = files.map(checkImage).find(Boolean);
    if (problem) {
      setError(problem);
      return;
    }
    setUploading(true);
    onBusy(true);
    const next = [...images];
    try {
      for (const file of files) {
        const body = new FormData();
        body.append('file', file);
        const { data } = await axios.post(`${ADMIN_API}/images`, body);
        onUploaded(data.url);
        if (index === null) next.push(data.url);
        else {
          onRemoved(next[index]);
          next[index] = data.url;
        }
      }
    } catch (err) {
      setError(getErrorMessage(err, 'The image could not be uploaded. Please try again.'));
    } finally {
      onChange(next);
      setUploading(false);
      onBusy(false);
    }
  };

  const remove = (index) => {
    setError(null);
    onRemoved(images[index]);
    onChange(images.filter((_, i) => i !== index));
  };

  return (
    <div>
      <p className="block text-sm font-medium text-gray-700 mb-1">Images <span className="font-normal text-gray-400">(optional, up to {MAX_ANNOUNCEMENT_IMAGES})</span></p>
      <div className="flex flex-wrap gap-3" data-testid="announcement-attachments">
        {images.map((url, index) => (
          <div key={url} className="w-44">
            <img src={assetUrl(url)} alt={`Attachment ${index + 1}`} className="w-44 h-28 rounded-lg border border-gray-200 bg-gray-50 object-contain" />
            <div className="flex justify-between mt-1 text-sm">
              <button type="button" onClick={() => choose(index)} disabled={uploading} aria-label={`Replace image ${index + 1}`} className="inline-flex items-center py-1 text-gray-600 hover:text-orange-600 disabled:opacity-50">
                <RefreshCw className="w-3.5 h-3.5 mr-1" />Replace
              </button>
              <button type="button" onClick={() => remove(index)} disabled={uploading} aria-label={`Remove image ${index + 1}`} className="inline-flex items-center py-1 text-gray-600 hover:text-red-600 disabled:opacity-50">
                <Trash2 className="w-3.5 h-3.5 mr-1" />Remove
              </button>
            </div>
          </div>
        ))}
        {free > 0 && (
          <button
            type="button"
            onClick={() => choose()}
            disabled={uploading}
            className="w-44 h-28 flex flex-col items-center justify-center rounded-lg border-2 border-dashed border-gray-300 text-sm text-gray-600 hover:border-orange-400 hover:text-orange-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-500 disabled:opacity-60"
          >
            {uploading ? <Loader2 className="w-6 h-6 mb-1 animate-spin" /> : <ImagePlus className="w-6 h-6 mb-1" />}
            {uploading ? 'Uploading...' : 'Add Image'}
          </button>
        )}
      </div>
      <input ref={inputRef} type="file" accept={IMAGE_TYPES.join(',')} onChange={handleFiles} className="hidden" data-testid="announcement-image-input" />
      <p className="mt-1 text-xs text-gray-500">JPG, PNG or WEBP, up to 10 MB each.</p>
      {error && <p className="mt-1 text-sm text-red-600" role="alert">{error}</p>}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Create / edit / correct form
// ---------------------------------------------------------------------------

const toForm = (a) => {
  const publish = fromIsoDateTime(a?.scheduled_at);
  const expiry = fromIsoDateTime(a?.expires_at);
  return {
    title: a?.title || '',
    description: a?.description || '',
    images: a?.images || [],
    target_audience: a?.target_audience || 'all',
    priority: a?.priority || 'normal',
    when: a?.scheduled_at ? 'later' : 'now',
    publishDate: publish.date,
    publishTime: publish.time,
    expiryDate: expiry.date,
    expiryTime: expiry.time,
    note: ''
  };
};

const FieldError = ({ id, message }) => (message ? <p id={id} className="mt-1 text-sm text-red-600">{message}</p> : null);

const DateAndTime = ({ idPrefix, dateLabel, timeLabel, date, time, error, onDate, onTime }) => (
  <div>
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div>
        <label htmlFor={`${idPrefix}-date`} className="block text-sm font-medium text-gray-700 mb-1">{dateLabel}</label>
        <input
          id={`${idPrefix}-date`}
          type="date"
          min={fromIsoDateTime(new Date().toISOString()).date}
          value={date}
          onChange={(e) => onDate(e.target.value)}
          aria-invalid={!!error}
          aria-describedby={error ? `${idPrefix}-error` : undefined}
          className={fieldClass(error)}
        />
      </div>
      <div>
        <label htmlFor={`${idPrefix}-time`} className="block text-sm font-medium text-gray-700 mb-1">{timeLabel}</label>
        <TimePickerField id={`${idPrefix}-time`} label={timeLabel} value={time} onChange={onTime} clearable iconClassName="w-4 h-4" className={fieldClass(error)} />
      </div>
    </div>
    <FieldError id={`${idPrefix}-error`} message={error} />
  </div>
);

// announcement: null to create; a draft or scheduled one to edit; a published one to correct
const AnnouncementForm = ({ announcement, onClose, onSaved }) => {
  const correcting = announcement?.status === 'published';
  const initial = useRef(toForm(announcement));
  const [form, setForm] = useState(initial.current);
  const [errors, setErrors] = useState({});
  const [preview, setPreview] = useState(null);
  const [saving, setSaving] = useState(null); // 'draft' | 'confirm'
  const [saveError, setSaveError] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [leaving, setLeaving] = useState(null);
  const uploaded = useRef(new Set()); // files added on this form and not saved yet
  const sending = useRef(false); // blocks a second click before the button is redrawn as disabled
  const requestId = useRef(newRequestId());

  const set = (changes) => {
    setForm((prev) => ({ ...prev, ...changes }));
    setErrors((prev) => {
      const next = { ...prev };
      Object.keys(changes).forEach((key) => {
        delete next[key];
        if (key.startsWith('publish') || key === 'when') delete next.publish;
        if (key.startsWith('expiry')) delete next.expiry;
      });
      return next;
    });
  };

  // Files that were saved with an announcement are cleaned up by the server when it is saved again
  const discardFile = (url) => {
    if (!uploaded.current.delete(url)) return;
    axios.delete(`${ADMIN_API}/images/${url.split('/').pop()}`).catch(() => {});
  };

  const action = form.when === 'later' ? 'schedule' : 'publish';
  const scheduledAt = form.when === 'later' ? toIsoDateTime(form.publishDate, form.publishTime) : null;
  const expiresAt = toIsoDateTime(form.expiryDate, form.expiryTime);

  const validate = (forDraft) => {
    const found = {};
    if (!form.title.trim()) found.title = 'Enter a title.';
    if (!!form.expiryDate !== !!form.expiryTime) found.expiry = 'Choose both a date and a time, or leave both empty.';
    if (!forDraft) {
      if (!form.description.trim()) found.description = 'Enter the announcement message.';
      if (correcting && !form.note.trim()) found.note = 'Say what you corrected.';
      if (!correcting && form.when === 'later') {
        if (!scheduledAt) found.publish = 'Choose the date and time to publish.';
        else if (new Date(scheduledAt) <= new Date()) found.publish = 'Choose a time in the future.';
      }
      if (expiresAt) {
        if (new Date(expiresAt) <= new Date()) found.expiry = 'Choose an expiry time in the future.';
        else if (scheduledAt && expiresAt <= scheduledAt) found.expiry = 'The expiry must be after the publication time.';
      }
    }
    setErrors(found);
    const first = { title: 'announcement-title', description: 'announcement-description', note: 'announcement-note', publish: 'publish-date', expiry: 'expiry-date' };
    const key = ['title', 'description', 'publish', 'expiry', 'note'].find((k) => found[k]);
    if (key) document.getElementById(first[key])?.focus();
    return !key;
  };

  const send = async (step, requestedAction) => {
    if (sending.current) return;
    sending.current = true;
    setSaving(step);
    setSaveError(null);
    const body = {
      title: form.title.trim(),
      description: form.description.trim(),
      images: form.images,
      priority: form.priority,
      expires_at: expiresAt
    };
    try {
      let response;
      if (correcting) {
        response = await axios.post(`${ADMIN_API}/${announcement.id}/correct`, { ...body, note: form.note.trim() });
      } else {
        Object.assign(body, { target_audience: form.target_audience, scheduled_at: scheduledAt, action: requestedAction });
        response = announcement
          ? await axios.put(`${ADMIN_API}/${announcement.id}`, body)
          : await axios.post(ADMIN_API, { ...body, request_id: requestId.current });
      }
      toast.success(response.data.message);
      onSaved();
    } catch (err) {
      setSaveError(getErrorMessage(err, 'The announcement could not be saved. Please try again.'));
      setSaving(null);
      sending.current = false;
    }
  };

  const openPreview = () => {
    if (!validate(false)) return;
    setSaveError(null);
    setPreview({
      mode: correcting ? 'correct' : action,
      announcement: {
        ...form,
        title: form.title.trim(),
        description: form.description.trim(),
        note: correcting ? form.note.trim() : null,
        scheduled_at: scheduledAt,
        published_at: announcement?.published_at,
        expires_at: expiresAt
      }
    });
  };

  const leave = () => {
    const changed = JSON.stringify(form) !== JSON.stringify(initial.current);
    const finish = () => {
      [...uploaded.current].forEach(discardFile);
      onClose();
    };
    if (!changed) return finish();
    return setLeaving({
      title: 'Discard your changes?',
      description: 'What you entered on this page has not been saved.',
      label: 'Discard Changes',
      cancelLabel: 'Keep Editing',
      run: async () => finish()
    });
  };

  const busy = !!saving || uploading;
  const heading = correcting ? 'Correct Announcement' : announcement ? 'Edit Announcement' : 'Create Announcement';

  return (
    <div className="p-6 max-w-4xl mx-auto space-y-6">
      <div>
        <button type="button" onClick={leave} disabled={!!saving} className="inline-flex items-center text-sm text-gray-600 hover:text-gray-900 mb-2">
          <ArrowLeft className="w-4 h-4 mr-1" /> Back to Announcements
        </button>
        <h1 className="text-2xl font-bold text-gray-900">{heading}</h1>
        {correcting && (
          <p className="text-gray-600 mt-1">
            People have already received this announcement. The earlier version is kept on record, readers see that it was updated, and nobody is notified again.
          </p>
        )}
      </div>

      <div className="bg-white rounded-lg shadow-sm border p-4 sm:p-6 space-y-5">
        <div>
          <label htmlFor="announcement-title" className="block text-sm font-medium text-gray-700 mb-1">Title</label>
          <input
            id="announcement-title"
            type="text"
            maxLength={MAX_TITLE_LENGTH}
            value={form.title}
            onChange={(e) => set({ title: e.target.value })}
            aria-invalid={!!errors.title}
            aria-describedby={errors.title ? 'announcement-title-error' : undefined}
            className={fieldClass(errors.title)}
          />
          <FieldError id="announcement-title-error" message={errors.title} />
        </div>

        <div>
          <label htmlFor="announcement-description" className="block text-sm font-medium text-gray-700 mb-1">Description</label>
          <textarea
            id="announcement-description"
            rows={8}
            maxLength={MAX_DESCRIPTION_LENGTH}
            value={form.description}
            onChange={(e) => set({ description: e.target.value })}
            aria-invalid={!!errors.description}
            aria-describedby={errors.description ? 'announcement-description-error' : undefined}
            className={fieldClass(errors.description)}
          />
          <div className="flex justify-between gap-3">
            <FieldError id="announcement-description-error" message={errors.description} />
            <span className="ml-auto mt-1 text-xs text-gray-400">{form.description.length} / {MAX_DESCRIPTION_LENGTH}</span>
          </div>
        </div>

        <ImageAttachments
          images={form.images}
          onChange={(images) => set({ images })}
          onUploaded={(url) => uploaded.current.add(url)}
          onRemoved={discardFile}
          onBusy={setUploading}
        />

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
          {!correcting && (
            <div>
              <label htmlFor="announcement-audience" className="block text-sm font-medium text-gray-700 mb-1">Target audience</label>
              <select id="announcement-audience" value={form.target_audience} onChange={(e) => set({ target_audience: e.target.value })} className={fieldClass()}>
                {AUDIENCES.map((o) => <option key={o.value} value={o.value}>{o.hint ? `${o.label} (${o.hint.toLowerCase()})` : o.label}</option>)}
              </select>
            </div>
          )}
          <div>
            <label htmlFor="announcement-priority" className="block text-sm font-medium text-gray-700 mb-1">Priority</label>
            <select id="announcement-priority" value={form.priority} onChange={(e) => set({ priority: e.target.value })} className={fieldClass()}>
              {PRIORITIES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
        </div>

        {!correcting && (
          <fieldset>
            <legend className="block text-sm font-medium text-gray-700 mb-2">Publication</legend>
            <div className="flex flex-wrap gap-x-6 gap-y-2 mb-3">
              {[['now', 'Publish immediately'], ['later', 'Schedule for later']].map(([value, label]) => (
                <label key={value} className="inline-flex items-center text-sm text-gray-800 cursor-pointer">
                  <input type="radio" name="announcement-when" value={value} checked={form.when === value} onChange={() => set({ when: value })} className="mr-2 w-4 h-4 accent-orange-600" />
                  {label}
                </label>
              ))}
            </div>
            {form.when === 'later' && (
              <DateAndTime
                idPrefix="publish"
                dateLabel="Publication date"
                timeLabel="Publication time"
                date={form.publishDate}
                time={form.publishTime}
                error={errors.publish}
                onDate={(v) => set({ publishDate: v })}
                onTime={(v) => set({ publishTime: v })}
              />
            )}
          </fieldset>
        )}

        <div>
          <DateAndTime
            idPrefix="expiry"
            dateLabel="Expiry date (optional)"
            timeLabel="Expiry time (optional)"
            date={form.expiryDate}
            time={form.expiryTime}
            error={errors.expiry}
            onDate={(v) => set({ expiryDate: v })}
            onTime={(v) => set({ expiryTime: v })}
          />
          <p className="mt-1 text-xs text-gray-500">After this time it leaves the customer and worker lists.</p>
        </div>

        {correcting && (
          <div>
            <label htmlFor="announcement-note" className="block text-sm font-medium text-gray-700 mb-1">What did you correct?</label>
            <input
              id="announcement-note"
              type="text"
              maxLength={300}
              value={form.note}
              onChange={(e) => set({ note: e.target.value })}
              aria-invalid={!!errors.note}
              aria-describedby={errors.note ? 'announcement-note-error' : undefined}
              className={fieldClass(errors.note)}
            />
            <FieldError id="announcement-note-error" message={errors.note} />
            <p className="mt-1 text-xs text-gray-500">Kept in the history. Only admins see it.</p>
          </div>
        )}

        {saveError && !preview && <p className="text-sm text-red-600" role="alert">{saveError}</p>}

        <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-gray-100">
          <button type="button" onClick={leave} disabled={!!saving} className={`${SECONDARY} mt-3`}>Cancel</button>
          {!correcting && announcement?.status !== 'scheduled' && (
            <button type="button" onClick={() => { if (validate(true)) send('draft', 'draft'); }} disabled={busy} className={`${SECONDARY} mt-3`} data-testid="save-draft">
              {saving === 'draft' && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
              Save Draft
            </button>
          )}
          <button type="button" onClick={openPreview} disabled={busy} className={`${PRIMARY} mt-3`} data-testid="open-preview">
            <Eye className="w-4 h-4 mr-2" />
            {correcting ? 'Preview Correction' : action === 'schedule' ? 'Preview & Schedule' : 'Preview & Publish'}
          </button>
        </div>
      </div>

      <PreviewDialog preview={preview} busy={saving === 'confirm'} error={saveError} onClose={() => setPreview(null)} onConfirm={() => send('confirm', action)} />
      <ConfirmDialog confirm={leaving} onClose={() => setLeaving(null)} onDone={() => {}} />
    </div>
  );
};

// ---------------------------------------------------------------------------
// Management page
// ---------------------------------------------------------------------------

const SUMMARY = [
  ['total', 'Total Announcements', Megaphone, 'bg-orange-100 text-orange-600'],
  ['published', 'Published Announcements', CheckCircle, 'bg-green-100 text-green-600'],
  ['scheduled', 'Scheduled Announcements', CalendarClock, 'bg-blue-100 text-blue-600'],
  ['draft', 'Draft Announcements', FileText, 'bg-gray-100 text-gray-600']
];
const NO_FILTERS = { search: '', status: '', audience: '', priority: '' };
const COLUMNS = ['Title', 'Audience', 'Priority', 'Publication', 'Expiry', 'Status', 'Read', 'Actions'];

const FilterSelect = ({ id, label, value, options, onChange }) => (
  <div>
    <label htmlFor={id} className="block text-sm font-medium text-gray-700 mb-1.5">{label}</label>
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={fieldClass()}>
      <option value="">All</option>
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  </div>
);

export const AdminAnnouncements = () => {
  const [view, setView] = useState({ name: 'list' }); // or { name: 'form', announcement }
  const [filters, setFilters] = useState(NO_FILTERS);
  const [searchInput, setSearchInput] = useState('');
  const [page, setPage] = useState(0);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [viewing, setViewing] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [publishing, setPublishing] = useState(null); // preview of a draft about to be published
  const [publishBusy, setPublishBusy] = useState(false);
  const [publishError, setPublishError] = useState(null);
  const publishSent = useRef(false);
  const latest = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => {
      const search = searchInput.trim();
      if (search === filters.search) return;
      setFilters((prev) => ({ ...prev, search }));
      setPage(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput, filters.search]);

  const load = useCallback(async (quiet = false) => {
    const request = ++latest.current;
    if (!quiet) { setLoading(true); setError(null); }
    try {
      const params = { limit: PAGE_SIZE, skip: page * PAGE_SIZE };
      Object.entries(filters).forEach(([key, value]) => { if (value) params[key] = value; });
      const response = await axios.get(ADMIN_API, { params });
      if (request !== latest.current) return;
      // The last announcement on this page is gone (deleted, or no longer matching the filter)
      if (page > 0 && !response.data.announcements.length) { setPage(page - 1); return; }
      setData(response.data);
      setError(null);
      setLoading(false);
    } catch (err) {
      if (request !== latest.current) return;
      if (!quiet) setError(getErrorMessage(err, 'Announcements could not be loaded.'));
      setLoading(false);
    }
  }, [filters, page]);

  const listing = view.name === 'list';
  useEffect(() => {
    if (!listing) return undefined;
    load();
    const interval = setInterval(() => load(true), REFRESH_MS);
    return () => clearInterval(interval);
  }, [load, listing]);

  const setFilter = (key, value) => { setFilters((prev) => ({ ...prev, [key]: value })); setPage(0); };
  const clearFilters = () => { setSearchInput(''); setFilters(NO_FILTERS); setPage(0); };

  if (!listing) {
    const back = () => setView({ name: 'list' });
    return <AnnouncementForm announcement={view.announcement} onClose={back} onSaved={back} />;
  }

  const post = async (announcement, path) => {
    const response = await axios.post(`${ADMIN_API}/${announcement.id}/${path}`);
    toast.success(response.data.message);
  };

  const publishDraft = async () => {
    if (publishSent.current) return;
    publishSent.current = true;
    setPublishBusy(true);
    setPublishError(null);
    try {
      await post(publishing, 'publish');
      setPublishing(null);
      load(true);
    } catch (err) {
      setPublishError(getErrorMessage(err, 'The announcement could not be published. Please try again.'));
    } finally {
      setPublishBusy(false);
      publishSent.current = false;
    }
  };

  const askCancelSchedule = (a) => setConfirm({
    title: 'Cancel this schedule?',
    description: `"${a.title}" will not be published. It is kept as a draft.`,
    label: 'Cancel Schedule',
    cancelLabel: 'Keep Schedule',
    run: () => post(a, 'cancel-schedule')
  });
  const askArchive = (a) => setConfirm({
    title: 'Archive this announcement?',
    description: `"${a.title}" will leave the customer and worker lists. Its record and statistics are kept.`,
    label: 'Archive Announcement',
    run: () => post(a, 'archive')
  });
  const askDelete = (a) => setConfirm({
    title: 'Delete this draft?',
    description: `"${a.title}" has not been sent to anyone. Deleting it cannot be undone.`,
    label: 'Delete Draft',
    run: async () => {
      const response = await axios.delete(`${ADMIN_API}/${a.id}`);
      toast.success(response.data.message);
    }
  });

  const rows = data?.announcements || [];
  const total = data?.total || 0;
  const filtered = Object.values(filters).some(Boolean);

  return (
    <div className="p-6 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Announcement Management</h1>
          <p className="text-gray-600">Create, publish and manage announcements for customers and workers</p>
        </div>
        <button type="button" onClick={() => setView({ name: 'form', announcement: null })} className={PRIMARY} data-testid="create-announcement">
          <Plus className="w-4 h-4 mr-2" /> Create Announcement
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4" data-testid="announcement-summary">
        {SUMMARY.map(([key, label, Icon, color]) => (
          <div key={key} className="bg-white rounded-lg shadow-sm border p-5 flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-gray-600">{label}</p>
              <p className="text-2xl font-bold text-gray-900 mt-1">{data ? data.summary[key] : NONE}</p>
            </div>
            <div className={`p-3 rounded-lg ${color}`}><Icon className="w-6 h-6" /></div>
          </div>
        ))}
      </div>

      <div className="bg-white rounded-lg shadow-sm border p-4 sm:p-6">
        <div className="grid grid-cols-1 md:grid-cols-5 gap-4">
          <div className="md:col-span-2">
            <label htmlFor="announcement-search" className="block text-sm font-medium text-gray-700 mb-1.5">Search</label>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" aria-hidden="true" />
              <input id="announcement-search" type="search" value={searchInput} onChange={(e) => setSearchInput(e.target.value)} placeholder="Title or description" className={`${fieldClass()} pl-9`} />
            </div>
          </div>
          <FilterSelect id="announcement-status-filter" label="Status" value={filters.status} options={STATUSES} onChange={(v) => setFilter('status', v)} />
          <FilterSelect id="announcement-audience-filter" label="Audience" value={filters.audience} options={AUDIENCES} onChange={(v) => setFilter('audience', v)} />
          <FilterSelect id="announcement-priority-filter" label="Priority" value={filters.priority} options={PRIORITIES} onChange={(v) => setFilter('priority', v)} />
        </div>
        {filtered && (
          <button type="button" onClick={clearFilters} className="mt-3 inline-flex items-center text-sm font-medium text-orange-600 hover:text-orange-700">
            <X className="w-4 h-4 mr-1" /> Clear filters
          </button>
        )}
      </div>

      <div className="bg-white rounded-lg shadow-sm border" data-testid="announcement-table">
        {error ? (
          <div className="px-6 py-10 text-center" role="alert">
            <AlertCircle className="w-8 h-8 text-red-500 mx-auto mb-2" />
            <p className="text-gray-700 mb-4">{error}</p>
            <button type="button" onClick={() => load()} className={PRIMARY}>Try Again</button>
          </div>
        ) : !loading && rows.length === 0 ? (
          <div className="px-6 py-10 text-center">
            <Megaphone className="w-10 h-10 text-gray-300 mx-auto mb-2" />
            <p className="text-gray-700 font-medium">{filtered ? 'No announcements match these filters' : 'No announcements yet'}</p>
            {filtered
              ? <button type="button" onClick={clearFilters} className="mt-3 text-sm font-medium text-orange-600 hover:text-orange-700">Clear filters</button>
              : <p className="text-sm text-gray-500 mt-1">Create one to reach customers and workers.</p>}
          </div>
        ) : (
          <div className="relative overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50">
                <tr>
                  {COLUMNS.map((c) => (
                    <th key={c} scope="col" className="px-3 first:pl-4 sm:first:pl-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wide">{c}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {loading && !rows.length
                  ? [1, 2, 3, 4].map((i) => (
                    <tr key={i} className="animate-pulse">
                      {COLUMNS.map((c) => <td key={c} className="px-3 first:pl-4 sm:first:pl-6 py-4"><div className="h-3 bg-gray-100 rounded w-16" /></td>)}
                    </tr>
                  ))
                  : rows.map((a) => (
                    <tr key={a.id} className="hover:bg-gray-50" data-testid={`announcement-row-${a.id}`}>
                      <td className="pl-4 sm:pl-6 pr-3 py-3 min-w-[12rem]">
                        <div className="flex items-center gap-3">
                          {a.images[0] && <img src={assetUrl(a.images[0])} alt="" className="w-10 h-10 rounded-md object-cover bg-gray-100 flex-shrink-0" />}
                          <span className="font-medium text-gray-900 line-clamp-2 break-words">{a.title}</span>
                        </div>
                      </td>
                      <td className="px-3 py-3 text-gray-600 whitespace-nowrap">{audienceLabel(a.target_audience)}</td>
                      <td className="px-3 py-3"><PriorityBadge priority={a.priority} /></td>
                      <td className="px-3 py-3 text-gray-600 min-w-[7rem]">{formatWhen(a.published_at || a.scheduled_at) || NONE}</td>
                      <td className="px-3 py-3 text-gray-600 min-w-[7rem]">{formatWhen(a.expires_at) || NONE}</td>
                      <td className="px-3 py-3"><StatusBadge status={a.status} /></td>
                      <td className="px-3 py-3 text-gray-600 whitespace-nowrap">
                        {a.stats ? (
                          <>
                            <span className="font-medium text-gray-900">{a.stats.read_percentage}%</span>
                            <span className="block text-xs text-gray-500">{a.stats.read_count} of {a.stats.total_recipients}</span>
                          </>
                        ) : NONE}
                      </td>
                      <td className="px-3 py-3 pr-4 sm:pr-6">
                        <div className="flex items-center gap-0.5">
                          <IconAction label={`View ${a.title}`} onClick={() => setViewing(a)} className="text-blue-600" testId="action-view"><Eye className="w-4 h-4" /></IconAction>
                          {a.status === 'draft' && (
                            <IconAction label={`Publish ${a.title}`} onClick={() => { setPublishError(null); setPublishing(a); }} className="text-green-600" testId="action-publish"><Send className="w-4 h-4" /></IconAction>
                          )}
                          {['draft', 'scheduled', 'published'].includes(a.status) && (
                            <IconAction
                              label={a.status === 'published' ? `Correct ${a.title}` : `Edit ${a.title}`}
                              onClick={() => setView({ name: 'form', announcement: a })}
                              className="text-orange-600"
                              testId="action-edit"
                            >
                              <Edit className="w-4 h-4" />
                            </IconAction>
                          )}
                          {a.status === 'scheduled' && (
                            <IconAction label={`Cancel the schedule of ${a.title}`} onClick={() => askCancelSchedule(a)} className="text-red-600" testId="action-cancel"><CalendarX className="w-4 h-4" /></IconAction>
                          )}
                          {['published', 'expired'].includes(a.status) && (
                            <IconAction label={`Archive ${a.title}`} onClick={() => askArchive(a)} className="text-gray-600" testId="action-archive"><Archive className="w-4 h-4" /></IconAction>
                          )}
                          {a.status === 'draft' && (
                            <IconAction label={`Delete ${a.title}`} onClick={() => askDelete(a)} className="text-red-600" testId="action-delete"><Trash2 className="w-4 h-4" /></IconAction>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        )}

        {!error && total > PAGE_SIZE && (
          <div className="flex items-center justify-end gap-2 px-4 sm:px-6 py-3 border-t">
            <button type="button" onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={page === 0 || loading} className={`${SECONDARY} !px-3 !py-1.5 text-sm`}>
              <ChevronLeft className="w-4 h-4 mr-1" /> Previous
            </button>
            <span className="text-sm text-gray-500">Page {page + 1} of {Math.ceil(total / PAGE_SIZE)}</span>
            <button type="button" onClick={() => setPage((p) => p + 1)} disabled={(page + 1) * PAGE_SIZE >= total || loading} className={`${SECONDARY} !px-3 !py-1.5 text-sm`}>
              Next <ChevronRight className="w-4 h-4 ml-1" />
            </button>
          </div>
        )}
      </div>

      <ViewDialog announcement={viewing} onClose={() => setViewing(null)} />
      <PreviewDialog
        preview={publishing && { mode: 'publish', announcement: publishing }}
        busy={publishBusy}
        error={publishError}
        onClose={() => setPublishing(null)}
        onConfirm={publishDraft}
      />
      <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} onDone={() => { setConfirm(null); load(true); }} />
    </div>
  );
};
