import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import { toast } from 'sonner';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import {
  AlertCircle, AlertTriangle, CheckCircle, ChevronLeft, ChevronRight, Eye, Loader2, Search, Star,
  UserCheck, Users, X, XCircle
} from 'lucide-react';
import { API, getErrorMessage } from '../lib/api';
import { designationLabel, workerTypeLabel } from '../lib/workerProfile';
import { GENDER_OPTIONS, ProfileAvatar } from './CustomerProfile';

const PAGE_SIZE = 20;
const STRIKE_LIMIT = 3;
const NOT_AVAILABLE = '—';

const ROLE_STYLES = {
  customer: { label: 'Customer', className: 'bg-blue-100 text-blue-800' },
  worker: { label: 'Worker', className: 'bg-green-100 text-green-800' },
  admin: { label: 'Admin', className: 'bg-purple-100 text-purple-800' }
};

// Worker verification (from the Worker Verification workflow); separate from account status
const VERIFICATION_STYLES = {
  NOT_SUBMITTED: { label: 'Not Submitted', className: 'bg-gray-100 text-gray-700' },
  PENDING_VERIFICATION: { label: 'Pending Review', className: 'bg-amber-100 text-amber-800' },
  PENDING_REVIEW: { label: 'Pending Review', className: 'bg-amber-100 text-amber-800' },
  DOCUMENTS_APPROVED: { label: 'Documents Approved', className: 'bg-amber-100 text-amber-800' },
  IN_PERSON_SCHEDULED: { label: 'In-Person Scheduled', className: 'bg-amber-100 text-amber-800' },
  IN_PERSON_RESCHEDULED: { label: 'In-Person Rescheduled', className: 'bg-amber-100 text-amber-800' },
  IN_PERSON_FAILED: { label: 'In-Person Failed', className: 'bg-red-100 text-red-700' },
  NO_SHOW: { label: 'Missed Appointment', className: 'bg-red-100 text-red-700' },
  CANCELLED: { label: 'Appointment Cancelled', className: 'bg-gray-100 text-gray-700' },
  REJECTED: { label: 'Rejected', className: 'bg-red-100 text-red-700' },
  FULLY_VERIFIED: { label: 'Verified', className: 'bg-emerald-100 text-emerald-800' },
  VERIFIED: { label: 'Verified', className: 'bg-emerald-100 text-emerald-800' }
};

const verificationStyle = (status) =>
  VERIFICATION_STYLES[status] || { label: (status || 'Not Submitted').replace(/_/g, ' ').toLowerCase(), className: 'bg-gray-100 text-gray-700 capitalize' };

// Dates without a time zone come from the server in UTC
const parseServerDate = (value) => {
  if (!value) return null;
  const text = String(value);
  const date = new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(text) || !text.includes('T') ? text : `${text}Z`);
  return Number.isNaN(date.getTime()) ? null : date;
};

const formatDate = (value) => {
  const date = parseServerDate(value);
  return date ? date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : null;
};

const formatDateTime = (value) => {
  const date = parseServerDate(value);
  return date
    ? date.toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })
    : null;
};

const formatDob = (iso) => {
  if (!iso) return null;
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
};

const strikeText = (count) => `${count} ${count === 1 ? 'strike' : 'strikes'}`;

export const newRequestId = () =>
  (window.crypto?.randomUUID ? window.crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);

const Chip = ({ className, children }) => (
  <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium whitespace-nowrap ${className}`}>
    {children}
  </span>
);

const StatusChip = ({ status }) => (
  status === 'suspended'
    ? <Chip className="bg-red-100 text-red-800">Suspended</Chip>
    : <Chip className="bg-green-100 text-green-800">Active</Chip>
);

export const IconAction = ({ label, onClick, disabled, className, children, testId }) => (
  <button
    type="button"
    onClick={onClick}
    disabled={disabled}
    title={label}
    aria-label={label}
    data-testid={testId}
    className={`inline-flex items-center justify-center w-8 h-8 rounded-md hover:bg-gray-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-500 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent ${className}`}
  >
    {children}
  </button>
);

// ---------------------------------------------------------------------------
// Dialog shell (Radix: focus is trapped inside and returns to the opener)
// ---------------------------------------------------------------------------

export const Modal = ({ open, onClose, title, description, size = 'max-w-md', busy, children, testId }) => (
  <DialogPrimitive.Root open={open} onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/50" />
      <DialogPrimitive.Content
        data-testid={testId}
        {...(description ? {} : { 'aria-describedby': undefined })}
        className={`fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2 w-[calc(100%-2rem)] ${size} max-h-[90vh] flex flex-col bg-white rounded-xl shadow-xl focus:outline-none`}
      >
        <div className="flex items-start justify-between gap-4 px-5 sm:px-6 py-4 border-b border-gray-100">
          <div className="min-w-0">
            <DialogPrimitive.Title className="text-lg font-semibold text-gray-900">{title}</DialogPrimitive.Title>
            {description && (
              <DialogPrimitive.Description className="text-sm text-gray-500 mt-0.5">{description}</DialogPrimitive.Description>
            )}
          </div>
          <DialogPrimitive.Close
            disabled={busy}
            className="p-1 rounded-md text-gray-400 hover:text-gray-600 hover:bg-gray-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-500"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </DialogPrimitive.Close>
        </div>
        {children}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  </DialogPrimitive.Root>
);

// ---------------------------------------------------------------------------
// User details (eye icon)
// ---------------------------------------------------------------------------

const DetailSection = ({ title, rows, children, wide }) => {
  const shown = (rows || []).filter(([, value]) => value !== null && value !== undefined && value !== '' && !(Array.isArray(value) && !value.length));
  if (!shown.length && !children) return null;
  return (
    <section className={`rounded-lg border border-gray-200 p-4 ${wide ? 'md:col-span-2' : ''}`}>
      <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-3">{title}</h3>
      {shown.length > 0 && (
        <dl className="grid grid-cols-[minmax(0,9rem)_1fr] gap-x-3 gap-y-2 text-sm">
          {shown.map(([label, value]) => (
            <React.Fragment key={label}>
              <dt className="text-gray-500">{label}</dt>
              <dd className="text-gray-900 break-words min-w-0">{value}</dd>
            </React.Fragment>
          ))}
        </dl>
      )}
      {children}
    </section>
  );
};

const StrikeHistory = ({ strikes }) => {
  if (!strikes?.length) return null;
  return (
    <DetailSection title={`Strike History (${strikes.length})`} wide>
      <ul className="divide-y divide-gray-100 text-sm" data-testid="strike-history">
        {strikes.map((s) => (
          <li key={s.id} className="py-2 first:pt-0 last:pb-0">
            <p className="text-gray-900 break-words">{s.description}</p>
            <p className="text-xs text-gray-500 mt-0.5">
              {[formatDateTime(s.issued_at), `by ${s.issued_by_name}`].filter(Boolean).join(' · ')}
            </p>
          </li>
        ))}
      </ul>
    </DetailSection>
  );
};

const genderText = (value) => GENDER_OPTIONS.find((g) => g.value === value)?.label || null;

const CustomerDetails = ({ data }) => {
  const p = data.customer_profile || {};
  const u = data.user || {};
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3" data-testid="customer-details">
      <DetailSection title="Personal Information" rows={[
        ['Full name', p.name],
        ['Gender', genderText(p.gender)],
        ['Date of birth', formatDob(p.date_of_birth)]
      ]} />
      <DetailSection title="Contact Information" rows={[
        ['Email', p.email],
        ['Mobile number', p.phone]
      ]} />
      <DetailSection title="Address" rows={[
        ['Address', p.address],
        ['City', p.city],
        ['State', p.state],
        ['PIN code', p.pin_code]
      ]} />
      <DetailSection title="Account" rows={[
        ['Account status', <StatusChip key="s" status={u.status} />],
        ['Strikes', strikeText(data.strike_count || 0)],
        ['Registered on', formatDate(u.created_at)],
        ['Signed up with', p.auth_provider === 'google' ? 'Google' : 'Mobile number']
      ]} />
      <StrikeHistory strikes={data.strike_history} />
    </div>
  );
};

const workerTypeText = (w) => {
  if (!w.worker_type) return null;
  if (w.worker_type === 'shop_based') {
    const designation = designationLabel(w.worker_designation);
    return designation ? `Shop-Based (${designation})` : 'Shop-Based Worker';
  }
  return workerTypeLabel(w.worker_type) || w.worker_type;
};

const joinParts = (...parts) => parts.filter(Boolean).join(', ') || null;

const WorkerDetails = ({ data }) => {
  const w = data.worker_profile || {};
  const u = data.user || {};
  const isShop = w.worker_type === 'shop_based';
  const otherSkills = (w.additional_skills?.length ? w.additional_skills : (w.skills || []).filter((s) => s !== w.primary_skill));
  const workTypes = [...(w.shop_work_types || []).filter((t) => t !== 'Other'), w.shop_work_type_other].filter(Boolean);
  const reviews = Number(u.reviews_count) || 0;
  const verification = verificationStyle(u.verification_status);
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3" data-testid="worker-details">
      <DetailSection title="Basic Information" rows={[
        ['Full name', u.name],
        ['Email', u.email],
        ['Mobile number', u.phone]
      ]} />
      <DetailSection title="Worker Information" rows={[
        ['Worker type', workerTypeText(w)],
        ['Shop name', isShop ? w.shop_name : null],
        ['Primary skill', w.primary_skill],
        ['Other skills', otherSkills.length ? otherSkills.join(', ') : null],
        ['Type of work', workTypes.length ? workTypes.join(', ') : null]
      ]} />
      <DetailSection title="Work Location" rows={[
        ['Location', joinParts(w.city, w.state, w.pin_code)],
        ['Service areas', w.preferred_service_areas?.length ? w.preferred_service_areas.join(', ') : null],
        ['Shop address', isShop ? joinParts(w.shop_address, w.shop_city, w.shop_state, w.shop_pin_code) : null]
      ]} />
      <DetailSection title="Account & Verification" rows={[
        ['Account status', <StatusChip key="s" status={u.status} />],
        ['Verification', <Chip key="v" className={verification.className}>{verification.label}</Chip>],
        ['Strikes', strikeText(data.strike_count || 0)],
        ['Registered on', formatDate(u.created_at)]
      ]} />
      <DetailSection title="Work Performance" rows={[
        ['Rating', reviews > 0 ? `${Number(u.rating_avg || 0).toFixed(1)} / 5 (${reviews} ${reviews === 1 ? 'review' : 'reviews'})` : 'No reviews yet'],
        ['Completed jobs', w.completed_jobs ?? 0]
      ]} />
      <StrikeHistory strikes={data.strike_history} />
    </div>
  );
};

const UserDetailsDialog = ({ user, onClose }) => {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    if (!user) return;
    setData(null);
    setError(null);
    try {
      const response = await axios.get(`${API}/admin/users/${user.id}/activity`);
      setData(response.data);
    } catch (err) {
      setError(getErrorMessage(err, 'Could not load this account.'));
    }
  }, [user]);

  useEffect(() => { load(); }, [load]);

  const role = ROLE_STYLES[user?.role] || ROLE_STYLES.customer;
  const photo = user?.role === 'worker' ? data?.worker_profile?.profile_photo_url ?? user?.profile_photo_url : data?.customer_profile?.profile_photo_url ?? user?.profile_photo_url;

  return (
    <Modal open={!!user} onClose={onClose} title="Account Details" size="max-w-3xl" testId="user-details-dialog">
      {user && (
        <div className="overflow-y-auto px-5 sm:px-6 py-4 space-y-4">
          <div className="flex items-center gap-4">
            <ProfileAvatar name={user.name} photoUrl={photo} size="w-14 h-14" textSize="text-lg" />
            <div className="min-w-0">
              <p className="text-lg font-semibold text-gray-900 truncate">{data?.user?.name || user.name}</p>
              <div className="flex flex-wrap items-center gap-1.5 mt-1">
                <Chip className={role.className}>{role.label}</Chip>
                <StatusChip status={data?.user?.status || user.status} />
              </div>
            </div>
          </div>

          {error ? (
            <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 flex items-start gap-2" role="alert">
              <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
              <span className="flex-1">{error}</span>
              <button type="button" onClick={load} className="font-medium text-red-700 underline">Try again</button>
            </div>
          ) : !data ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 animate-pulse" aria-busy="true">
              {[1, 2, 3, 4].map((i) => <div key={i} className="h-28 rounded-lg bg-gray-100" />)}
            </div>
          ) : user.role === 'worker' ? (
            <WorkerDetails data={data} />
          ) : (
            <CustomerDetails data={data} />
          )}
        </div>
      )}
    </Modal>
  );
};

// ---------------------------------------------------------------------------
// Suspend / reactivate and strike confirmations
// ---------------------------------------------------------------------------

const SuspendDialog = ({ target, onClose, onDone }) => {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const suspend = target?.status !== 'suspended';

  useEffect(() => { setReason(''); setError(null); setBusy(false); }, [target]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await axios.put(`${API}/admin/users/${target.id}/suspend`, { suspend, reason: reason.trim() });
      toast.success(response.data?.message || (suspend ? 'Account suspended' : 'Account reactivated'));
      onDone();
    } catch (err) {
      const message = getErrorMessage(err, 'The account status could not be changed. Please try again.');
      setError(message);
      setBusy(false);
    }
  };

  return (
    <Modal
      open={!!target}
      onClose={onClose}
      busy={busy}
      testId="suspend-dialog"
      title={suspend ? `Suspend ${target?.name}?` : `Reactivate ${target?.name}?`}
      description={suspend
        ? 'They will be signed out and cannot use Sanyuth until the account is reactivated. Their profile, jobs, bids and history are kept.'
        : `They can sign in and use Sanyuth again. Their strike history stays on record (${strikeText(target?.strike_count || 0)}).`}
    >
      <div className="px-5 sm:px-6 py-4 space-y-3">
        {suspend && (
          <div>
            <label htmlFor="suspend-reason" className="block text-sm font-medium text-gray-700 mb-1">
              Reason <span className="font-normal text-gray-400">(optional)</span>
            </label>
            <textarea
              id="suspend-reason"
              rows={2}
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-orange-500 focus:border-transparent resize-none"
            />
          </div>
        )}
        {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
      </div>
      <div className="flex justify-end gap-2 px-5 sm:px-6 py-3 border-t border-gray-100">
        <button type="button" onClick={onClose} disabled={busy} className="px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 disabled:opacity-50">
          Cancel
        </button>
        <button
          type="button"
          onClick={submit}
          disabled={busy}
          data-testid="confirm-suspend"
          className={`inline-flex items-center px-4 py-2 text-white rounded-lg disabled:opacity-60 ${suspend ? 'bg-red-600 hover:bg-red-700' : 'bg-green-600 hover:bg-green-700'}`}
        >
          {busy && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
          {suspend ? 'Suspend Account' : 'Reactivate Account'}
        </button>
      </div>
    </Modal>
  );
};

const StrikeDialog = ({ target, onClose, onDone }) => {
  const [description, setDescription] = useState('');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  // One id per dialog: a double click or retry can never record two strikes
  const requestId = useRef(null);

  useEffect(() => {
    setDescription('');
    setTouched(false);
    setError(null);
    setBusy(false);
    requestId.current = target ? newRequestId() : null;
  }, [target]);

  const current = target?.strike_count || 0;
  const next = current + 1;
  const willSuspend = target?.status !== 'suspended' && next >= STRIKE_LIMIT;
  const missing = !description.trim();

  const submit = async () => {
    setTouched(true);
    if (missing || busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await axios.post(`${API}/admin/users/${target.id}/strike`, {
        reason: 'policy_violation',
        description: description.trim(),
        request_id: requestId.current
      });
      toast.success(`Strike recorded. ${target.name} now has ${strikeText(response.data?.total_strikes ?? next)}.`);
      if (response.data?.suspended) toast.warning(`${target.name} reached ${STRIKE_LIMIT} strikes and has been suspended.`);
      onDone();
    } catch (err) {
      setError(getErrorMessage(err, 'The strike could not be recorded. Please try again.'));
      setBusy(false);
    }
  };

  return (
    <Modal
      open={!!target}
      onClose={onClose}
      busy={busy}
      testId="strike-dialog"
      title={`Issue a strike to ${target?.name}?`}
      description={`Current strikes: ${current}. Accounts are suspended automatically at ${STRIKE_LIMIT} strikes.`}
    >
      <div className="px-5 sm:px-6 py-4 space-y-3">
        {willSuspend && (
          <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800" data-testid="strike-suspend-warning">
            <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0" />
            This will be strike {next}. The account will be suspended automatically.
          </div>
        )}
        <div>
          <label htmlFor="strike-description" className="block text-sm font-medium text-gray-700 mb-1">Reason for the strike</label>
          <textarea
            id="strike-description"
            rows={3}
            maxLength={2000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            onBlur={() => setTouched(true)}
            aria-invalid={touched && missing}
            aria-describedby={touched && missing ? 'strike-description-error' : undefined}
            placeholder="What happened, for the account's record"
            className={`w-full px-3 py-2 border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-orange-500 focus:border-transparent resize-none ${touched && missing ? 'border-red-400' : 'border-gray-300'}`}
          />
          {touched && missing && <p id="strike-description-error" className="mt-1 text-xs text-red-600">Enter the reason for this strike.</p>}
        </div>
        {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
      </div>
      <div className="flex justify-end gap-2 px-5 sm:px-6 py-3 border-t border-gray-100">
        <button type="button" onClick={onClose} disabled={busy} className="px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 disabled:opacity-50">
          Cancel
        </button>
        <button
          type="button"
          onClick={submit}
          disabled={busy}
          data-testid="confirm-strike"
          className="inline-flex items-center px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 disabled:opacity-60"
        >
          {busy && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
          {willSuspend ? 'Issue Strike & Suspend' : 'Issue Strike'}
        </button>
      </div>
    </Modal>
  );
};

// ---------------------------------------------------------------------------
// Main table
// ---------------------------------------------------------------------------

const EMPTY_FILTERS = { role: '', search: '', status: '' };
const COLUMNS = ['Photo', 'Name', 'Email', 'Mobile', 'Role', 'Account Status', 'Verification', 'Rating', 'Joined', 'Actions'];

export const AdminUserManagement = () => {
  const navigate = useNavigate();
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [searchInput, setSearchInput] = useState('');
  const [page, setPage] = useState(0);
  const [users, setUsers] = useState([]);
  const [hasNext, setHasNext] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [detailsUser, setDetailsUser] = useState(null);
  const [suspendTarget, setSuspendTarget] = useState(null);
  const [strikeTarget, setStrikeTarget] = useState(null);

  // Search as the admin types, without a request per key press
  useEffect(() => {
    const timer = setTimeout(() => {
      setFilters((prev) => (prev.search === searchInput.trim() ? prev : { ...prev, search: searchInput.trim() }));
      setPage(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const fetchUsers = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const params = { limit: PAGE_SIZE + 1, skip: page * PAGE_SIZE };
      if (filters.role) params.role = filters.role;
      if (filters.search) params.search = filters.search;
      if (filters.status) params.status = filters.status;
      const response = await axios.get(`${API}/admin/users`, { params });
      setHasNext(response.data.length > PAGE_SIZE);
      setUsers(response.data.slice(0, PAGE_SIZE));
    } catch (error) {
      setLoadError(getErrorMessage(error, 'User accounts could not be loaded.'));
    } finally {
      setLoading(false);
    }
  }, [filters, page]);

  useEffect(() => { fetchUsers(); }, [fetchUsers]);

  const setFilter = (key, value) => {
    setFilters((prev) => ({ ...prev, [key]: value }));
    setPage(0);
  };

  const clearFilters = () => {
    setSearchInput('');
    setFilters(EMPTY_FILTERS);
    setPage(0);
  };

  const filtered = filters.role || filters.status || filters.search;
  const openVerification = (user) => {
    navigate(`/admin/worker-verifications?search=${encodeURIComponent(user.phone || user.name)}`);
  };

  const afterAction = () => {
    setSuspendTarget(null);
    setStrikeTarget(null);
    fetchUsers();
  };

  return (
    <div className="p-6 space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">User Management</h1>
        <p className="text-gray-600">Manage customer and worker accounts. Admin accounts are listed for reference.</p>
      </div>

      {/* Filters */}
      <div className="bg-white rounded-lg shadow-sm border p-4 sm:p-6">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <div className="md:col-span-2">
            <label htmlFor="user-search" className="block text-sm font-medium text-gray-700 mb-1.5">Search</label>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" aria-hidden="true" />
              <input
                id="user-search"
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Name, mobile number or email"
                className="w-full pl-9 pr-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-orange-500 focus:border-transparent"
              />
            </div>
          </div>
          <div>
            <label htmlFor="user-role" className="block text-sm font-medium text-gray-700 mb-1.5">Role</label>
            <select
              id="user-role"
              value={filters.role}
              onChange={(e) => setFilter('role', e.target.value)}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-orange-500 focus:border-transparent"
            >
              <option value="">All roles</option>
              <option value="customer">Customers</option>
              <option value="worker">Workers</option>
              <option value="admin">Admins</option>
            </select>
          </div>
          <div>
            <label htmlFor="user-status" className="block text-sm font-medium text-gray-700 mb-1.5">Account status</label>
            <div className="flex gap-2">
              <select
                id="user-status"
                value={filters.status}
                onChange={(e) => setFilter('status', e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-orange-500 focus:border-transparent"
              >
                <option value="">All statuses</option>
                <option value="active">Active</option>
                <option value="suspended">Suspended</option>
              </select>
              {filtered && (
                <button type="button" onClick={clearFilters} className="px-3 py-2 text-sm text-gray-600 rounded-lg hover:bg-gray-100 whitespace-nowrap">
                  Clear
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Users table */}
      <div className="bg-white rounded-lg shadow-sm border" data-testid="user-table">
        <div className="px-4 sm:px-6 py-4 border-b flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold text-gray-900">User Accounts</h2>
          {!loading && !loadError && users.length > 0 && (
            <span className="text-sm text-gray-500">
              Showing {page * PAGE_SIZE + 1}–{page * PAGE_SIZE + users.length}
            </span>
          )}
        </div>

        {loadError ? (
          <div className="px-6 py-10 text-center" role="alert">
            <AlertCircle className="w-8 h-8 text-red-500 mx-auto mb-2" />
            <p className="text-gray-700 mb-4">{loadError}</p>
            <button type="button" onClick={fetchUsers} className="px-4 py-2 bg-orange-600 text-white rounded-lg hover:bg-orange-700">Try Again</button>
          </div>
        ) : !loading && users.length === 0 ? (
          <div className="px-6 py-10 text-center">
            <Users className="w-10 h-10 text-gray-300 mx-auto mb-2" />
            <p className="text-gray-700 font-medium">{filtered ? 'No accounts match these filters' : 'No accounts yet'}</p>
            {filtered && (
              <button type="button" onClick={clearFilters} className="mt-3 text-sm font-medium text-orange-600 hover:text-orange-700">Clear filters</button>
            )}
          </div>
        ) : (
          <div className="relative overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50">
                <tr>
                  {COLUMNS.map((c) => (
                    <th key={c} scope="col" className="px-2.5 first:pl-4 sm:first:pl-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wide align-bottom">
                      {c === 'Photo' ? <span className="sr-only">Photo</span> : c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {loading
                  ? Array.from({ length: 6 }).map((_, i) => (
                    <tr key={`s${i}`} className="animate-pulse">
                      <td className="pl-4 sm:pl-6 py-3"><div className="w-9 h-9 rounded-full bg-gray-200" /></td>
                      {COLUMNS.slice(1).map((c) => <td key={c} className="px-3 py-3"><div className="h-3 bg-gray-100 rounded w-16" /></td>)}
                    </tr>
                  ))
                  : users.map((user) => {
                    const role = ROLE_STYLES[user.role] || ROLE_STYLES.customer;
                    const isAdmin = user.role === 'admin';
                    const isWorker = user.role === 'worker';
                    const suspended = user.status === 'suspended';
                    const verification = verificationStyle(user.verification_status);
                    const notSubmitted = !user.verification_status || user.verification_status === 'NOT_SUBMITTED';
                    return (
                      <tr key={user.id} className="hover:bg-gray-50 align-middle" data-testid={`user-row-${user.id}`}>
                        <td className="pl-4 sm:pl-6 pr-2.5 py-3">
                          <ProfileAvatar name={user.name} photoUrl={user.profile_photo_url} size="w-9 h-9" textSize="text-xs" />
                        </td>
                        <td className="px-2.5 py-3 font-medium text-gray-900 min-w-[7rem]">{user.name}</td>
                        <td className="px-2.5 py-3 text-gray-600">
                          {user.email ? <span className="block max-w-[12rem] truncate" title={user.email}>{user.email}</span> : NOT_AVAILABLE}
                        </td>
                        <td className="px-2.5 py-3 text-gray-600 whitespace-nowrap">{user.phone || NOT_AVAILABLE}</td>
                        <td className="px-2.5 py-3"><Chip className={role.className}>{role.label}</Chip></td>
                        <td className="px-2.5 py-3">
                          <div className="flex flex-col items-start gap-0.5">
                            <StatusChip status={user.status} />
                            {!isAdmin && user.strike_count > 0 && (
                              <span className="text-xs text-red-600 whitespace-nowrap">{strikeText(user.strike_count)}</span>
                            )}
                          </div>
                        </td>
                        <td className="px-2.5 py-3">
                          {isWorker ? <Chip className={verification.className}>{verification.label}</Chip> : <span className="text-gray-400">{NOT_AVAILABLE}</span>}
                        </td>
                        <td className="px-2.5 py-3 whitespace-nowrap">
                          {!isAdmin && user.reviews_count > 0 ? (
                            <span className="inline-flex items-center text-gray-700">
                              <Star className="w-4 h-4 text-yellow-400 fill-current mr-1" aria-hidden="true" />
                              {Number(user.rating_avg).toFixed(1)}
                              <span className="text-gray-400 ml-1">({user.reviews_count})</span>
                            </span>
                          ) : <span className="text-gray-400">{NOT_AVAILABLE}</span>}
                        </td>
                        <td className="px-2.5 py-3 text-gray-600 whitespace-nowrap">{formatDate(user.created_at) || NOT_AVAILABLE}</td>
                        <td className="px-2.5 py-3 pr-4 sm:pr-6">
                          {isAdmin ? (
                            <span className="text-gray-400" title="Admin accounts are view-only here">
                              {NOT_AVAILABLE}<span className="sr-only">No actions for admin accounts</span>
                            </span>
                          ) : (
                            <div className="flex items-center gap-0.5" data-testid="user-actions">
                              <IconAction label={`View details of ${user.name}`} onClick={() => setDetailsUser(user)} className="text-blue-600" testId="action-view">
                                <Eye className="w-4 h-4" />
                              </IconAction>
                              {isWorker && (
                                <IconAction
                                  label={notSubmitted ? 'Worker has not submitted verification documents yet' : `Open verification of ${user.name}`}
                                  onClick={() => openVerification(user)}
                                  disabled={notSubmitted}
                                  className="text-green-600"
                                  testId="action-verify"
                                >
                                  <UserCheck className="w-4 h-4" />
                                </IconAction>
                              )}
                              <IconAction
                                label={suspended ? `Reactivate ${user.name}` : `Suspend ${user.name}`}
                                onClick={() => setSuspendTarget(user)}
                                className={suspended ? 'text-green-600' : 'text-orange-600'}
                                testId="action-suspend"
                              >
                                {suspended ? <CheckCircle className="w-4 h-4" /> : <XCircle className="w-4 h-4" />}
                              </IconAction>
                              <IconAction label={`Issue a strike to ${user.name}`} onClick={() => setStrikeTarget(user)} className="text-red-600" testId="action-strike">
                                <AlertTriangle className="w-4 h-4" />
                              </IconAction>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        )}

        {!loadError && (page > 0 || hasNext) && (
          <div className="flex items-center justify-end gap-2 px-4 sm:px-6 py-3 border-t">
            <button
              type="button"
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              disabled={page === 0 || loading}
              className="inline-flex items-center px-3 py-1.5 text-sm border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-50 disabled:opacity-40"
            >
              <ChevronLeft className="w-4 h-4 mr-1" /> Previous
            </button>
            <span className="text-sm text-gray-500">Page {page + 1}</span>
            <button
              type="button"
              onClick={() => setPage((p) => p + 1)}
              disabled={!hasNext || loading}
              className="inline-flex items-center px-3 py-1.5 text-sm border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-50 disabled:opacity-40"
            >
              Next <ChevronRight className="w-4 h-4 ml-1" />
            </button>
          </div>
        )}
      </div>

      <UserDetailsDialog user={detailsUser} onClose={() => setDetailsUser(null)} />
      <SuspendDialog target={suspendTarget} onClose={() => setSuspendTarget(null)} onDone={afterAction} />
      <StrikeDialog target={strikeTarget} onClose={() => setStrikeTarget(null)} onDone={afterAction} />
    </div>
  );
};
