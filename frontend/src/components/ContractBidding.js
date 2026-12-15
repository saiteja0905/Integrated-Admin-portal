// Contractual job bidding: posting fields, the worker quotation form, the worker's
// bid/invitation panel, the customer's bid comparison and the admin bid history.
// Deadlines are enforced by the server; countdowns here are for display only.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { toast } from 'sonner';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Clock,
  FileText,
  Hammer,
  IndianRupee,
  Info,
  Loader2,
  Package,
  RefreshCw,
  Send,
  Star,
  Timer,
  User,
  UserCircle,
  Video,
  X,
  XCircle
} from 'lucide-react';
import { API, assetUrl, getErrorMessage } from '../lib/api';
import { formatShortDateTime } from '../lib/time';

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

export const MAX_BIDDING_HOURS = 720;
// How often the customer's bid list refreshes while bidding is open
const LIVE_REFRESH_MS = 15000;

export const MATERIAL_OPTIONS = [
  {
    value: 'customer',
    label: 'Customer will provide materials',
    short: 'Customer provides materials',
    description: 'You supply the materials. Workers quote only for their work and labour.',
    workerGuidance: 'Quote for your work and labour only. Do not include the cost of materials the customer provides.',
    icon: User
  },
  {
    value: 'worker',
    label: 'Worker should provide materials',
    short: 'Worker provides materials',
    description: 'The worker arranges the materials. Quotations include material and labour costs.',
    workerGuidance: 'Include the cost of all necessary materials and your labour in your project quotation.',
    icon: Package
  }
];

export const materialOption = (value) => MATERIAL_OPTIONS.find((o) => o.value === value);

// Contractual jobs posted with bidding have no customer-set price
export const isBiddingJob = (job) => job?.type === 'contractual' && !!job?.bidding_ends_at;

export const formatINR = (amount) =>
  `₹${Number(amount || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

// Total quotation = visiting charge + project quotation (the server works it out the same way)
const MAX_QUOTATION = 10000000;
const amountOf = (text) => (text === '' || !Number.isFinite(Number(text)) ? 0 : Number(text));
const bidTotal = (visiting, project) => Math.round((amountOf(visiting) + amountOf(project)) * 100) / 100;

// "₹300 visiting charge + ₹5,000 project quotation"
const breakdownText = (bid) =>
  `${formatINR(bid?.visiting_charge)} visiting charge + ${formatINR(bid?.project_quotation)} project quotation`;

const VISITING_CHARGE_TERMS = {
  worker: 'If you and the customer decide not to go ahead with the project after your visit, only the visiting charge is payable. If the project goes ahead, the total quotation is payable.',
  customer: 'If you and the worker decide not to go ahead with the project after the visit, only the visiting charge is payable. If the project goes ahead, the total quotation is payable.'
};

const VisitingChargeNote = ({ who, className = '' }) => (
  <p className={`text-xs text-gray-600 leading-relaxed ${className}`} data-testid="visiting-charge-note">
    <span className="font-semibold text-gray-800">About the visiting charge: </span>
    {VISITING_CHARGE_TERMS[who]}
  </p>
);

// The three amounts of a bid, with the total highlighted
const AmountBreakdown = ({ bid, size = 'lg' }) => (
  <dl className="grid grid-cols-3 gap-3" data-testid="bid-amount-breakdown">
    <div className="min-w-0">
      <dt className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Visiting Charge</dt>
      <dd className="mt-0.5 font-semibold text-gray-900 break-words" data-testid="breakdown-visiting">{formatINR(bid.visiting_charge)}</dd>
    </div>
    <div className="min-w-0">
      <dt className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Project Quotation</dt>
      <dd className="mt-0.5 font-semibold text-gray-900 break-words" data-testid="breakdown-project">{formatINR(bid.project_quotation)}</dd>
    </div>
    <div className="min-w-0">
      <dt className="text-xs font-semibold text-orange-700 uppercase tracking-wide">Total Quotation</dt>
      <dd className={`mt-0.5 font-bold text-orange-600 break-words ${size === 'lg' ? 'text-2xl' : 'text-lg'}`} data-testid="breakdown-total">
        {formatINR(bid.total_quotation)}
      </dd>
    </div>
  </dl>
);

// "4 Dec 2026, 6:31 PM" (12-hour time, like the time picker)
export const formatDeadline = (iso) => {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return formatShortDateTime(date);
};

export const formatRemaining = (ms) => {
  if (!ms || ms <= 0) return '0m';
  const totalSeconds = Math.floor(ms / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m ${seconds.toString().padStart(2, '0')}s`;
};

const CONTRACT_STATUS_TEXT = {
  bidding_closed: 'Bidding closed',
  no_bids: 'No bids received',
  cancelled: 'Cancelled'
};

// Text for a job status chip; daily statuses are returned unchanged
export const jobStatusText = (status) => CONTRACT_STATUS_TEXT[status] || status;

// Price text for job lists: daily jobs keep their fixed amount
export const jobPriceText = (job) =>
  isBiddingJob(job) || (job?.type === 'contractual' && !job?.budget_amount)
    ? 'Quotation-based'
    : `₹${job?.budget_amount?.toLocaleString()}`;

export const validateBiddingHours = (value) => {
  const text = String(value ?? '').trim();
  if (!text) return 'Enter how many hours the job should stay open for bids.';
  const hours = Number(text);
  if (!Number.isFinite(hours)) return 'Enter a valid number of hours.';
  if (hours <= 0) return 'Bidding duration must be at least 1 hour.';
  if (!Number.isInteger(hours)) return 'Enter a whole number of hours (for example 24).';
  if (hours > MAX_BIDDING_HOURS) return `Bidding duration can be at most ${MAX_BIDDING_HOURS} hours (30 days).`;
  return '';
};

// Re-render on an interval so countdowns move
export const useNow = (intervalMs = 1000) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
};

// Remaining time against the server's clock (the client's clock may be off)
const remainingMs = (endsAt, now, offset) => (endsAt ? Date.parse(endsAt) - (now + offset) : 0);

const serverOffset = (serverTime) => (serverTime ? Date.parse(serverTime) - Date.now() : 0);

// Fetch /jobs/:id/contract and re-fetch when a shown deadline passes
const useContract = (jobId) => {
  const [contract, setContract] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [offset, setOffset] = useState(0);

  const load = useCallback(async () => {
    try {
      const response = await axios.get(`${API}/jobs/${jobId}/contract`);
      setContract(response.data);
      setOffset(serverOffset(response.data.server_time));
      setError('');
    } catch (err) {
      setError(getErrorMessage(err, 'Could not load the bidding details'));
    } finally {
      setLoading(false);
    }
  }, [jobId]);

  useEffect(() => {
    load();
  }, [load]);

  return { contract, loading, error, offset, reload: load };
};

const useRefreshAtDeadline = (deadline, remaining, reload) => {
  const refreshedFor = useRef(null);
  useEffect(() => {
    if (deadline && remaining <= 0 && refreshedFor.current !== deadline) {
      refreshedFor.current = deadline;
      // Give the server a moment to process the deadline, then reload
      const timer = setTimeout(reload, 1500);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [deadline, remaining, reload]);
};

const STATUS_CHIP = {
  open: 'bg-emerald-50 text-emerald-700',
  bidding_closed: 'bg-amber-50 text-amber-700',
  no_bids: 'bg-gray-100 text-gray-700',
  assigned: 'bg-blue-50 text-blue-700',
  completed: 'bg-gray-100 text-gray-700',
  cancelled: 'bg-red-50 text-red-700'
};

const BID_CHIP = {
  pending: 'bg-blue-50 text-blue-700',
  selected: 'bg-amber-50 text-amber-800',
  accepted: 'bg-green-100 text-green-800',
  declined: 'bg-gray-100 text-gray-700',
  expired: 'bg-red-50 text-red-700',
  rejected: 'bg-gray-100 text-gray-700'
};

const Chip = ({ className, children }) => (
  <span className={`inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold ${className}`}>
    {children}
  </span>
);

const InfoTile = ({ icon: Icon, label, children }) => (
  <div className="p-4 rounded-xl bg-gray-50 border border-gray-100 min-w-0">
    <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide flex items-center">
      <Icon className="w-3.5 h-3.5 mr-1.5 text-orange-600" />
      {label}
    </p>
    <div className="mt-1 text-sm font-medium text-gray-900">{children}</div>
  </div>
);

// ---------------------------------------------------------------------------
// Customer: posting fields (step 3 of Post a Job, contractual only)
// ---------------------------------------------------------------------------

export const ContractPostingFields = ({ material, onMaterialChange, hours, onHoursChange }) => {
  const [touched, setTouched] = useState(false);
  const hoursError = validateBiddingHours(hours);
  const showError = touched && hoursError;

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-sm font-medium text-gray-700 mb-1">Who will provide the materials? *</h3>
        <p className="text-sm text-gray-500 mb-3">Workers prepare their quotations based on this choice.</p>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4" role="radiogroup" aria-label="Who will provide the materials?">
          {MATERIAL_OPTIONS.map((option) => {
            const selected = material === option.value;
            return (
              <button
                type="button"
                key={option.value}
                role="radio"
                aria-checked={selected}
                onClick={() => onMaterialChange(option.value)}
                data-testid={`material-${option.value}`}
                className={`text-left p-4 rounded-lg border-2 transition-all ${
                  selected ? 'border-orange-500 bg-orange-50' : 'border-gray-200 hover:border-orange-300'
                }`}
              >
                <div className="flex items-start">
                  <option.icon className={`w-6 h-6 mr-3 flex-shrink-0 ${selected ? 'text-orange-600' : 'text-gray-600'}`} />
                  <div>
                    <h4 className="font-medium text-gray-900">{option.label}</h4>
                    <p className="text-sm text-gray-600 mt-1">{option.description}</p>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <label htmlFor="bidding-duration" className="block text-sm font-medium text-gray-700 mb-2">
          Bidding Duration (Hours) *
        </label>
        <div className="relative">
          <Timer className="absolute left-3 top-3 w-5 h-5 text-gray-400" />
          <input
            id="bidding-duration"
            type="number"
            inputMode="numeric"
            min="1"
            step="1"
            value={hours}
            onChange={(e) => onHoursChange(e.target.value)}
            onBlur={() => setTouched(true)}
            placeholder="e.g. 24"
            aria-invalid={!!showError}
            aria-describedby="bidding-duration-help"
            data-testid="bidding-duration-input"
            className={`w-full pl-10 pr-4 py-3 border rounded-lg focus:ring-2 focus:ring-orange-500 focus:border-transparent ${
              showError ? 'border-red-400' : 'border-gray-300'
            }`}
          />
        </div>
        <div id="bidding-duration-help">
          {showError ? (
            <p className="text-sm text-red-600 mt-1" data-testid="bidding-duration-error">{hoursError}</p>
          ) : (
            <p className="text-sm text-gray-500 mt-1" data-testid="bidding-duration-help">
              A little more bidding time can help you find the right worker at a better price.
            </p>
          )}
        </div>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Worker: quotation form with a review step (one-time submission)
// ---------------------------------------------------------------------------

const EMPTY_BID = {
  visiting_charge: '',
  project_quotation: '',
  estimated_completion_value: '',
  estimated_completion_unit: 'days',
  work_description: '',
  additional_notes: ''
};

const COMPLETION_UNITS = [
  { value: 'hours', label: 'Hours' },
  { value: 'days', label: 'Days' },
  { value: 'weeks', label: 'Weeks' },
  { value: 'months', label: 'Months' }
];

const completionText = (value, unit) => {
  const n = Number(value);
  if (!n) return '';
  return `${n} ${n === 1 ? unit.slice(0, -1) : unit}`;
};

const validateBid = (bid) => {
  const errors = {};
  const visiting = Number(bid.visiting_charge);
  if (bid.visiting_charge === '' || !Number.isFinite(visiting)) errors.visiting_charge = 'Enter your visiting charge (enter 0 if you do not charge one).';
  else if (visiting < 0) errors.visiting_charge = 'The visiting charge cannot be less than ₹0.';
  else if (visiting > MAX_QUOTATION) errors.visiting_charge = 'The visiting charge can be at most ₹1,00,00,000.';
  const project = Number(bid.project_quotation);
  if (bid.project_quotation === '' || !Number.isFinite(project)) errors.project_quotation = 'Enter your project quotation.';
  else if (project <= 0) errors.project_quotation = 'The project quotation must be more than ₹0.';
  else if (project > MAX_QUOTATION) errors.project_quotation = 'The project quotation can be at most ₹1,00,00,000.';
  if (!errors.visiting_charge && !errors.project_quotation && bidTotal(bid.visiting_charge, bid.project_quotation) > MAX_QUOTATION) {
    errors.total_quotation = 'The total quotation can be at most ₹1,00,00,000.';
  }
  const time = Number(bid.estimated_completion_value);
  if (bid.estimated_completion_value === '' || !Number.isFinite(time)) errors.estimated_completion_value = 'Enter the estimated completion time.';
  else if (!Number.isInteger(time) || time < 1) errors.estimated_completion_value = 'Enter a whole number of 1 or more.';
  else if (time > 365) errors.estimated_completion_value = 'Enter 365 or less.';
  const description = bid.work_description.trim();
  if (description.length < 10) errors.work_description = 'Describe the work you will do (at least 10 characters).';
  return errors;
};

export const BidQuotationModal = ({ job, isOpen, onClose, onSubmitted }) => {
  const [bid, setBid] = useState(EMPTY_BID);
  const [touched, setTouched] = useState({});
  const [step, setStep] = useState('form');
  const [submitting, setSubmitting] = useState(false);
  const dialogRef = useRef(null);
  const errors = validateBid(bid);
  const valid = Object.keys(errors).length === 0;
  const material = materialOption(job?.material_responsibility);
  // Worked out from the two amounts every time either changes; never typed by the worker
  const total = bidTotal(bid.visiting_charge, bid.project_quotation);

  useEffect(() => {
    if (!isOpen) return undefined;
    setBid(EMPTY_BID);
    setTouched({});
    setStep('form');
    const previouslyFocused = document.activeElement;
    const focusTimer = setTimeout(() => dialogRef.current?.querySelector('input, textarea, button')?.focus(), 0);
    return () => {
      clearTimeout(focusTimer);
      previouslyFocused?.focus?.();
    };
  }, [isOpen, job?.id]);

  const close = useCallback(() => {
    if (!submitting) onClose();
  }, [submitting, onClose]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const onKey = (e) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, close]);

  if (!isOpen || !job) return null;

  const update = (field, value) => setBid((prev) => ({ ...prev, [field]: value }));
  const blur = (field) => setTouched((prev) => ({ ...prev, [field]: true }));
  const fieldError = (field) => (touched[field] ? errors[field] : '');

  const goToReview = (e) => {
    e.preventDefault();
    setTouched({ visiting_charge: true, project_quotation: true, total_quotation: true, estimated_completion_value: true, work_description: true });
    if (valid) setStep('review');
  };

  const submit = async () => {
    setSubmitting(true);
    try {
      // The server recalculates the total and rejects a total that does not match
      const response = await axios.post(`${API}/jobs/${job.id}/bid`, {
        visiting_charge: Number(bid.visiting_charge),
        project_quotation: Number(bid.project_quotation),
        total_quotation: total,
        estimated_completion_value: Number(bid.estimated_completion_value),
        estimated_completion_unit: bid.estimated_completion_unit,
        work_description: bid.work_description.trim(),
        additional_notes: bid.additional_notes.trim() || null
      });
      toast.success('Bid submitted successfully!');
      onSubmitted?.(response.data);
      onClose();
    } catch (error) {
      toast.error(getErrorMessage(error, 'Failed to submit your bid'));
      if (error?.response?.status === 409 || error?.response?.status === 400) {
        onSubmitted?.(null);
        onClose();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const inputClass = (field) =>
    `w-full px-4 py-3 border rounded-lg focus:ring-2 focus:ring-orange-500 focus:border-transparent ${
      fieldError(field) ? 'border-red-400' : 'border-gray-300'
    }`;

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="bid-dialog-title"
        className="bg-white rounded-xl max-w-lg w-full max-h-[90vh] overflow-y-auto p-6 shadow-xl"
        data-testid="bid-quotation-modal"
      >
        <div className="flex justify-between items-start mb-4 gap-4">
          <div className="min-w-0">
            <h3 id="bid-dialog-title" className="text-lg font-semibold text-gray-900">
              {step === 'form' ? 'Submit Your Bid' : 'Review Your Bid'}
            </h3>
            <p className="text-sm text-gray-500 truncate">{job.title}</p>
          </div>
          <button onClick={close} className="text-gray-400 hover:text-gray-600 flex-shrink-0" aria-label="Close" disabled={submitting}>
            <X className="w-6 h-6" />
          </button>
        </div>

        {material && (
          <div className="mb-5 p-4 bg-orange-50 border border-orange-100 rounded-lg">
            <p className="text-sm font-semibold text-orange-900 flex items-center">
              <material.icon className="w-4 h-4 mr-2" />
              {material.label}
            </p>
            <p className="text-sm text-orange-800 mt-1">{material.workerGuidance}</p>
          </div>
        )}

        {step === 'form' ? (
          <form onSubmit={goToReview} className="space-y-4" noValidate>
            <div className="space-y-3" data-testid="bid-amounts">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {[
                  { field: 'visiting_charge', id: 'bid-visiting', label: 'Visiting Charge (₹) *', min: '0', placeholder: 'e.g. 300', hint: 'For visiting the site. Enter 0 if none.', testid: 'bid-visiting-input' },
                  { field: 'project_quotation', id: 'bid-project', label: 'Project Quotation (₹) *', min: '1', placeholder: 'e.g. 5000', hint: 'Price for the complete work.', testid: 'bid-project-input' }
                ].map((f) => (
                  <div key={f.field}>
                    <label htmlFor={f.id} className="block text-sm font-medium text-gray-700 mb-2">{f.label}</label>
                    <div className="relative">
                      <IndianRupee className="absolute left-3 top-3 w-5 h-5 text-gray-400" />
                      <input
                        id={f.id}
                        type="number"
                        inputMode="decimal"
                        min={f.min}
                        value={bid[f.field]}
                        onChange={(e) => update(f.field, e.target.value)}
                        onBlur={() => blur(f.field)}
                        placeholder={f.placeholder}
                        aria-invalid={!!fieldError(f.field)}
                        aria-describedby={`${f.id}-hint`}
                        data-testid={f.testid}
                        className={`${inputClass(f.field)} pl-10`}
                      />
                    </div>
                    {fieldError(f.field)
                      ? <p className="text-sm text-red-600 mt-1">{fieldError(f.field)}</p>
                      : <p id={`${f.id}-hint`} className="text-xs text-gray-500 mt-1">{f.hint}</p>}
                  </div>
                ))}
              </div>
              <div className="flex items-center justify-between gap-3 p-4 rounded-lg bg-orange-50 border border-orange-200" data-testid="bid-total-box">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-gray-900">Total Quotation</p>
                  <p className="text-xs text-gray-600">Visiting charge + project quotation</p>
                </div>
                <p className="text-2xl font-bold text-orange-600 whitespace-nowrap" aria-live="polite" data-testid="bid-total-display">
                  {formatINR(total)}
                </p>
              </div>
              {fieldError('total_quotation') && <p className="text-sm text-red-600">{fieldError('total_quotation')}</p>}
              <VisitingChargeNote who="worker" />
            </div>

            <div>
              <label htmlFor="bid-time" className="block text-sm font-medium text-gray-700 mb-2">
                Estimated Completion Time *
              </label>
              <div className="flex gap-2">
                <input
                  id="bid-time"
                  type="number"
                  inputMode="numeric"
                  min="1"
                  step="1"
                  value={bid.estimated_completion_value}
                  onChange={(e) => update('estimated_completion_value', e.target.value)}
                  onBlur={() => blur('estimated_completion_value')}
                  placeholder="e.g. 5"
                  aria-invalid={!!fieldError('estimated_completion_value')}
                  data-testid="bid-time-input"
                  className={`${inputClass('estimated_completion_value')} flex-1 min-w-0`}
                />
                <select
                  aria-label="Completion time unit"
                  value={bid.estimated_completion_unit}
                  onChange={(e) => update('estimated_completion_unit', e.target.value)}
                  className="px-3 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-orange-500 focus:border-transparent bg-white"
                >
                  {COMPLETION_UNITS.map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}
                </select>
              </div>
              {fieldError('estimated_completion_value') && <p className="text-sm text-red-600 mt-1">{fieldError('estimated_completion_value')}</p>}
            </div>

            <div>
              <label htmlFor="bid-description" className="block text-sm font-medium text-gray-700 mb-2">
                Work Description *
              </label>
              <textarea
                id="bid-description"
                rows={4}
                maxLength={2000}
                value={bid.work_description}
                onChange={(e) => update('work_description', e.target.value)}
                onBlur={() => blur('work_description')}
                placeholder="Explain the work you will do to complete this project"
                aria-invalid={!!fieldError('work_description')}
                data-testid="bid-description-input"
                className={inputClass('work_description')}
              />
              <div className="flex justify-between mt-1">
                <p className="text-sm text-red-600">{fieldError('work_description')}</p>
                <p className="text-xs text-gray-400">{bid.work_description.length}/2000</p>
              </div>
            </div>

            <div>
              <label htmlFor="bid-notes" className="block text-sm font-medium text-gray-700 mb-2">
                Additional Notes (Optional)
              </label>
              <textarea
                id="bid-notes"
                rows={2}
                maxLength={1000}
                value={bid.additional_notes}
                onChange={(e) => update('additional_notes', e.target.value)}
                placeholder="Any conditions or extra information for the customer"
                data-testid="bid-notes-input"
                className={inputClass('additional_notes')}
              />
            </div>

            <div className="flex gap-3 pt-2">
              <button type="button" onClick={close} className="flex-1 px-4 py-2.5 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50">
                Cancel
              </button>
              <button
                type="submit"
                data-testid="review-bid-button"
                className="flex-1 px-4 py-2.5 bg-orange-600 text-white rounded-lg hover:bg-orange-700 font-medium"
              >
                Review Bid
              </button>
            </div>
          </form>
        ) : (
          <div className="space-y-4">
            <div className="flex items-start p-4 bg-amber-50 border border-amber-200 rounded-lg" role="alert">
              <AlertTriangle className="w-5 h-5 text-amber-600 mr-3 flex-shrink-0 mt-0.5" />
              <p className="text-sm font-medium text-amber-900">
                Please review your quotation carefully. Once submitted, you cannot edit or change your bid.
              </p>
            </div>

            <dl className="divide-y divide-gray-100 border border-gray-100 rounded-lg" data-testid="bid-review">
              <div className="p-4 flex justify-between gap-4">
                <dt className="text-sm text-gray-600">Visiting Charge</dt>
                <dd className="text-sm font-semibold text-gray-900" data-testid="review-visiting">{formatINR(bid.visiting_charge)}</dd>
              </div>
              <div className="p-4 flex justify-between gap-4">
                <dt className="text-sm text-gray-600">Project Quotation</dt>
                <dd className="text-sm font-semibold text-gray-900" data-testid="review-project">{formatINR(bid.project_quotation)}</dd>
              </div>
              <div className="p-4 flex justify-between gap-4 bg-orange-50">
                <dt className="text-sm font-semibold text-gray-900">Total Quotation</dt>
                <dd className="text-lg font-bold text-orange-600" data-testid="review-total">{formatINR(total)}</dd>
              </div>
              <div className="p-4 flex justify-between gap-4">
                <dt className="text-sm text-gray-600">Estimated Completion Time</dt>
                <dd className="text-sm font-medium text-gray-900">
                  {completionText(bid.estimated_completion_value, bid.estimated_completion_unit)}
                </dd>
              </div>
              <div className="p-4">
                <dt className="text-sm text-gray-600 mb-1">Work Description</dt>
                <dd className="text-sm text-gray-900 whitespace-pre-line break-words">{bid.work_description.trim()}</dd>
              </div>
              <div className="p-4">
                <dt className="text-sm text-gray-600 mb-1">Additional Notes</dt>
                <dd className="text-sm text-gray-900 whitespace-pre-line break-words">{bid.additional_notes.trim() || 'None'}</dd>
              </div>
            </dl>
            <VisitingChargeNote who="worker" />

            <div className="flex gap-3 pt-2">
              <button
                type="button"
                onClick={() => setStep('form')}
                disabled={submitting}
                data-testid="edit-bid-button"
                className="flex-1 px-4 py-2.5 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 disabled:opacity-50"
              >
                Edit Bid
              </button>
              <button
                type="button"
                onClick={submit}
                disabled={submitting}
                data-testid="submit-bid-button"
                className="flex-1 px-4 py-2.5 bg-orange-600 text-white rounded-lg hover:bg-orange-700 font-medium disabled:opacity-50 flex items-center justify-center"
              >
                {submitting ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Send className="w-4 h-4 mr-2" />}
                {submitting ? 'Submitting...' : 'Submit Bid'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Bidding details shared by the worker and customer views
// ---------------------------------------------------------------------------

// When bidding ended: at the deadline, or earlier if a worker was hired before it
const biddingClosedAt = (contract) => {
  const ends = Date.parse(contract.bidding_ends_at);
  const closed = Date.parse(contract.bidding_closed_at);
  if (Number.isNaN(closed)) return contract.bidding_ends_at;
  if (Number.isNaN(ends)) return contract.bidding_closed_at;
  return closed < ends ? contract.bidding_closed_at : contract.bidding_ends_at;
};

const BiddingInfoTiles = ({ contract, remaining }) => {
  const material = materialOption(contract.material_responsibility);
  const isOpen = contract.status === 'open' && contract.bidding_ends_at;
  return (
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
      <InfoTile icon={Package} label="Materials">
        {material ? material.short : 'Not specified'}
      </InfoTile>
      <InfoTile icon={Clock} label={isOpen ? 'Bidding closes' : 'Bidding closed'}>
        {formatDeadline(isOpen ? contract.bidding_ends_at : biddingClosedAt(contract))}
      </InfoTile>
      <InfoTile icon={Timer} label="Time left">
        {isOpen ? (
          <span className="text-orange-700" data-testid="bidding-time-left">{formatRemaining(remaining)}</span>
        ) : (
          <span className="text-gray-600">Bidding has ended</span>
        )}
      </InfoTile>
    </div>
  );
};

const BidDetails = ({ bid }) => (
  <div className="space-y-3">
    <AmountBreakdown bid={bid} />
    <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
      {bid.estimated_completion && (
        <div>
          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Estimated Completion</p>
          <p className="text-sm font-medium text-gray-900 flex items-center"><Clock className="w-4 h-4 mr-1 text-gray-400" />{bid.estimated_completion}</p>
        </div>
      )}
    </div>
    {bid.work_description && (
      <div>
        <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1">Work Description</p>
        <p className="text-sm text-gray-700 whitespace-pre-line break-words">{bid.work_description}</p>
      </div>
    )}
    {bid.additional_notes && (
      <div>
        <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1">Additional Notes</p>
        <p className="text-sm text-gray-700 whitespace-pre-line break-words">{bid.additional_notes}</p>
      </div>
    )}
  </div>
);

// ---------------------------------------------------------------------------
// Worker: bidding panel on the job page
// ---------------------------------------------------------------------------

export const WorkerContractPanel = ({ job, onChanged }) => {
  const { contract, loading, error, offset, reload } = useContract(job.id);
  const now = useNow(1000);
  const [showBidForm, setShowBidForm] = useState(false);
  const [acting, setActing] = useState('');
  const [confirmDecline, setConfirmDecline] = useState(false);

  const biddingLeft = remainingMs(contract?.bidding_ends_at, now, offset);
  const invitationLeft = remainingMs(contract?.invitation?.expires_at, now, offset);
  useRefreshAtDeadline(contract?.status === 'open' ? contract?.bidding_ends_at : null, biddingLeft, reload);
  useRefreshAtDeadline(contract?.invitation?.is_active ? contract?.invitation?.expires_at : null, invitationLeft, reload);

  const respond = async (action) => {
    setActing(action);
    try {
      await axios.post(`${API}/jobs/${job.id}/contract/${action}`);
      toast.success(action === 'accept' ? 'Job accepted! You are now assigned to this job.' : 'Invitation declined.');
      setConfirmDecline(false);
      onChanged?.();
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not update the invitation'));
    } finally {
      setActing('');
      reload();
    }
  };

  if (loading) {
    return (
      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6 mb-6 flex items-center text-gray-500">
        <Loader2 className="w-5 h-5 mr-2 animate-spin text-orange-500" /> Loading bidding details...
      </div>
    );
  }
  if (error || !contract) {
    return (
      <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6 mb-6 flex items-center justify-between gap-3">
        <p className="text-sm text-gray-600">{error || 'Bidding details are unavailable.'}</p>
        <button onClick={reload} className="flex items-center text-sm text-orange-600 font-medium"><RefreshCw className="w-4 h-4 mr-1" />Retry</button>
      </div>
    );
  }

  const bid = contract.my_bid;
  const invitation = contract.invitation;
  const invitationActive = invitation?.is_active && invitationLeft > 0;
  const material = materialOption(contract.material_responsibility);

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6 mb-6 space-y-5" data-testid="worker-contract-panel">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-bold text-gray-900 flex items-center">
          <Hammer className="w-5 h-5 mr-2 text-orange-600" />
          Contract Bidding
        </h2>
        <Chip className={STATUS_CHIP[contract.status] || 'bg-gray-100 text-gray-700'}>{contract.status_label}</Chip>
      </div>

      <BiddingInfoTiles contract={contract} remaining={biddingLeft} />

      {material && !bid && (
        <p className="text-sm text-gray-600">
          <span className="font-semibold text-gray-800">{material.label}.</span> {material.workerGuidance}
        </p>
      )}

      {invitation && invitationActive && (
        <div className="p-5 rounded-xl border-2 border-orange-300 bg-orange-50" data-testid="worker-invitation">
          <p className="font-bold text-orange-900 text-lg">You have been selected!</p>
          <p className="text-sm text-orange-800 mt-1">
            The customer selected your quotation of {formatINR(bid?.total_quotation)} ({breakdownText(bid)}). Accept within{' '}
            <span className="font-bold" data-testid="invitation-time-left">{formatRemaining(invitationLeft)}</span>{' '}
            (by {formatDeadline(invitation.expires_at)}) or the invitation expires.
          </p>
          {confirmDecline ? (
            <div className="mt-4 flex flex-col sm:flex-row sm:items-center gap-3">
              <p className="text-sm font-medium text-gray-800 flex-1">Decline this job? The customer will select another worker.</p>
              <div className="flex gap-2">
                <button onClick={() => setConfirmDecline(false)} disabled={!!acting} className="px-4 py-2 border border-gray-300 text-gray-700 bg-white rounded-lg hover:bg-gray-50">
                  Keep Invitation
                </button>
                <button onClick={() => respond('decline')} disabled={!!acting} data-testid="confirm-decline-button" className="px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 disabled:opacity-50">
                  {acting === 'decline' ? 'Declining...' : 'Yes, Decline'}
                </button>
              </div>
            </div>
          ) : (
            <div className="mt-4 flex flex-col sm:flex-row gap-3">
              <button
                onClick={() => respond('accept')}
                disabled={!!acting}
                data-testid="accept-job-button"
                className="flex items-center justify-center px-6 py-2.5 bg-orange-600 text-white font-semibold rounded-lg hover:bg-orange-700 disabled:opacity-50"
              >
                {acting === 'accept' ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <CheckCircle2 className="w-4 h-4 mr-2" />}
                Accept Job
              </button>
              <button
                onClick={() => setConfirmDecline(true)}
                disabled={!!acting}
                data-testid="decline-job-button"
                className="flex items-center justify-center px-6 py-2.5 border border-gray-300 text-gray-700 bg-white rounded-lg hover:bg-gray-50"
              >
                <XCircle className="w-4 h-4 mr-2" />
                Decline Job
              </button>
            </div>
          )}
        </div>
      )}

      {bid ? (
        <div className="p-5 rounded-xl border border-gray-200" data-testid="worker-my-bid">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <h3 className="font-semibold text-gray-900">Your Bid</h3>
            <Chip className={BID_CHIP[bid.status] || BID_CHIP.pending}>{bid.status_label}</Chip>
          </div>
          <BidDetails bid={bid} />
          <p className="text-xs text-gray-500 mt-4">
            Submitted {formatDeadline(bid.submitted_at)}. Bids cannot be edited or withdrawn. Other workers cannot see your quotation.
          </p>
          <VisitingChargeNote who="worker" className="mt-2" />
          {bid.status === 'accepted' && (
            <p className="mt-3 text-sm font-medium text-green-700 flex items-center">
              <CheckCircle2 className="w-4 h-4 mr-1.5" /> You are assigned to this job for {formatINR(contract.final_amount ?? bid.total_quotation)}.
            </p>
          )}
        </div>
      ) : contract.can_bid ? (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl bg-orange-50 border border-orange-100">
          <p className="text-sm text-orange-900">
            Send one quotation for the whole project. You can review it before submitting, but you cannot change it afterwards.
          </p>
          <button
            onClick={() => setShowBidForm(true)}
            data-testid="submit-your-bid-button"
            className="flex items-center justify-center px-6 py-2.5 bg-orange-600 text-white font-semibold rounded-lg hover:bg-orange-700 shadow-sm whitespace-nowrap"
          >
            <Send className="w-4 h-4 mr-2" />
            Submit Your Bid
          </button>
        </div>
      ) : (
        <p className="text-sm text-gray-600 p-4 rounded-xl bg-gray-50 border border-gray-100">
          Bidding for this job has closed. You did not submit a bid.
        </p>
      )}

      <BidQuotationModal
        job={job}
        isOpen={showBidForm}
        onClose={() => setShowBidForm(false)}
        onSubmitted={() => reload()}
      />
    </div>
  );
};

// ---------------------------------------------------------------------------
// Customer: bidding status and bid comparison (job page "Bids" tab)
// ---------------------------------------------------------------------------

const SORTS = {
  submitted: { label: 'Submitted first', compare: (a, b) => Date.parse(a.submitted_at) - Date.parse(b.submitted_at) },
  price: { label: 'Lowest quotation', compare: (a, b) => a.total_quotation - b.total_quotation },
  time: {
    label: 'Fastest completion',
    compare: (a, b) => {
      const hours = { hours: 1, days: 24, weeks: 168, months: 720 };
      const value = (x) => (x.estimated_completion_value || 0) * (hours[x.estimated_completion_unit] || 24);
      return value(a) - value(b);
    }
  }
};

// One row per bid. Phones show quotation and time stacked in one column; wider screens get a column each.
const BID_ROW_GRID = 'grid grid-cols-[minmax(0,1fr)_auto_1rem] md:grid-cols-[minmax(0,1fr)_9rem_7rem_9rem_1rem] items-center gap-x-3 md:gap-x-4';

// Visiting charge and project quotation under a bid's total
const RowBreakdown = ({ bid }) => (
  <>
    <span className="block text-xs text-gray-500 whitespace-nowrap" data-testid="bid-row-visiting">Visiting {formatINR(bid.visiting_charge)}</span>
    <span className="block text-xs text-gray-500 whitespace-nowrap" data-testid="bid-row-project">Project {formatINR(bid.project_quotation)}</span>
  </>
);

const workerSubtitle = (worker) => [worker?.primary_skill, worker?.worker_type_label].filter(Boolean).join(' · ');

const BidRows = ({ bids, onOpen }) => (
  <div className="border border-gray-200 rounded-xl overflow-hidden" data-testid="contract-bid-rows">
    <div
      className={`${BID_ROW_GRID} px-4 py-2.5 bg-gray-50 border-b border-gray-200 text-xs font-semibold text-gray-500 uppercase tracking-wide`}
      aria-hidden="true"
    >
      <span>Worker</span>
      <span className="text-right md:hidden">Quote · Time</span>
      <span className="hidden md:block text-right">Total Quotation</span>
      <span className="hidden md:block">Completion</span>
      <span className="hidden md:block">Status</span>
      <span />
    </div>
    <ul className="divide-y divide-gray-100">
      {bids.map((bid) => {
        const name = bid.worker?.name || 'Worker';
        const chip = <Chip className={BID_CHIP[bid.status] || BID_CHIP.pending}>{bid.status_label}</Chip>;
        return (
          <li key={bid.id}>
            <button
              type="button"
              onClick={() => onOpen(bid.id)}
              data-bid-id={bid.id}
              aria-label={`${name}, total quotation ${formatINR(bid.total_quotation)} (${breakdownText(bid)}), ${bid.estimated_completion || 'completion time not given'}, ${bid.status_label}. View full bid`}
              data-testid="contract-bid-row"
              className={`${BID_ROW_GRID} w-full px-4 py-3 text-left cursor-pointer transition-colors hover:bg-orange-50 focus-visible:outline-none focus-visible:bg-orange-50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-orange-500 ${
                bid.status === 'selected' || bid.status === 'accepted' ? 'bg-orange-50/60' : 'bg-white'
              }`}
            >
              <span className="min-w-0">
                <span className="block font-semibold text-gray-900 truncate" data-testid="bid-row-name">{name}</span>
                {workerSubtitle(bid.worker) && (
                  <span className="block text-xs text-gray-500 truncate">{workerSubtitle(bid.worker)}</span>
                )}
                <span className="md:hidden mt-1.5 flex">{chip}</span>
              </span>
              <span className="text-right md:hidden">
                <span className="block font-semibold text-gray-900 whitespace-nowrap">{formatINR(bid.total_quotation)}</span>
                <RowBreakdown bid={bid} />
                <span className="block text-xs text-gray-700 whitespace-nowrap mt-0.5">{bid.estimated_completion || '—'}</span>
              </span>
              <span className="hidden md:block text-right" data-testid="bid-row-quotation">
                <span className="block font-semibold text-gray-900 whitespace-nowrap" data-testid="bid-row-amount">{formatINR(bid.total_quotation)}</span>
                <RowBreakdown bid={bid} />
              </span>
              <span className="hidden md:block text-sm text-gray-700 whitespace-nowrap" data-testid="bid-row-time">
                {bid.estimated_completion || '—'}
              </span>
              <span className="hidden md:flex">{chip}</span>
              <ChevronRight className="w-4 h-4 text-gray-400" aria-hidden="true" />
            </button>
          </li>
        );
      })}
    </ul>
  </div>
);

// Shown for worker details the profile does not have (never invented)
const NOT_PROVIDED = 'Not provided';

const initialsOf = (name) =>
  String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join('') || '?';

// One label/value pair of the worker information grid
const InfoField = ({ label, children, testId }) => (
  <div className="min-w-0">
    <dt className="text-xs font-semibold text-gray-500 uppercase tracking-wide">{label}</dt>
    <dd className="mt-1 text-sm font-medium text-gray-900 break-words" data-testid={testId}>{children}</dd>
  </div>
);

// A titled block of the bid details (estimated completion, materials)
const DetailBlock = ({ icon: Icon, label, children, testId }) => (
  <div className="flex items-start gap-3 p-3.5 rounded-lg bg-gray-50 border border-gray-100 min-w-0">
    <Icon className="w-5 h-5 text-orange-500 flex-shrink-0 mt-0.5" aria-hidden="true" />
    <div className="min-w-0">
      <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">{label}</p>
      <p className="mt-0.5 text-sm font-medium text-gray-900 break-words" data-testid={testId}>{children}</p>
    </div>
  </div>
);

const SectionHeading = ({ id, children }) => (
  <h3 id={id} className="text-sm font-bold text-gray-900 mb-3">{children}</h3>
);

// One line of the quotation breakdown
const QuoteLine = ({ label, amount, testId, total = false }) => (
  <div className={`flex items-baseline justify-between gap-4 px-4 ${total ? 'py-3.5 bg-white' : 'py-3'}`}>
    <dt className={total ? 'text-sm font-bold text-gray-900' : 'text-sm text-gray-700'}>{label}</dt>
    <dd
      className={`text-right tabular-nums break-all ${total ? 'text-2xl font-bold text-orange-600' : 'text-sm font-semibold text-gray-900'}`}
      data-testid={testId}
    >
      {formatINR(amount)}
    </dd>
  </div>
);

// Why a bid cannot be hired right now
const hireUnavailableText = (bid, contract) => {
  switch (bid.status) {
    case 'selected':
      return `Invitation sent. This worker has until ${formatDeadline(bid.invitation_expires_at)} to accept.`;
    case 'accepted':
      return 'This worker accepted the job.';
    case 'declined':
      return 'This worker declined the invitation, so they cannot be hired from this bid.';
    case 'expired':
      return 'This worker did not respond within 3 hours, so they cannot be hired from this bid.';
    case 'rejected':
      return 'Another worker was hired for this job.';
    default:
      if (contract.active_invitation) return 'Another worker is still deciding. You can hire this worker if they decline or do not respond.';
      if (contract.status === 'cancelled') return 'This job was cancelled.';
      if (['assigned', 'in_progress', 'completed'].includes(contract.status)) return 'A worker has already been hired for this job.';
      return '';
  }
};

// Full details of one bid, opened from its row. The customer decides here whether to hire.
// Used for every bid, old and new; fields an older record does not have show "Not provided".
const BidDetailDialog = ({ bid, contract, readOnly, hiring, hireError, onClose, onHire }) => {
  const [confirming, setConfirming] = useState(false);
  useEffect(() => setConfirming(false), [bid?.id, bid?.can_select]);

  const worker = bid?.worker || {};
  const name = worker.name || 'Worker';
  const material = materialOption(contract.material_responsibility);
  const reviews = Number(worker.reviews_count) || 0;
  const unavailable = bid && !readOnly && !bid.can_select ? hireUnavailableText(bid, contract) : '';
  const showActions = bid && !readOnly && (bid.can_select || unavailable || hireError);

  return (
    <DialogPrimitive.Root open={!!bid} onOpenChange={(open) => { if (!open && !hiring) onClose(); }}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/50" />
        {bid && (
          <DialogPrimitive.Content
            aria-describedby={undefined}
            onCloseAutoFocus={(event) => {
              // Return focus to the row that opened these details
              event.preventDefault();
              document.querySelector(`[data-bid-id="${bid.id}"]`)?.focus();
            }}
            data-testid="bid-detail-dialog"
            className="fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2 w-[calc(100%-2rem)] max-w-2xl max-h-[90vh] flex flex-col bg-white rounded-xl shadow-xl focus:outline-none"
          >
            {/* 1. Worker profile header */}
            <div className="flex items-start gap-4 px-5 sm:px-6 py-4 border-b border-gray-100" data-testid="bid-detail-header">
              {worker.profile_photo_url ? (
                <img
                  src={assetUrl(worker.profile_photo_url)}
                  alt=""
                  className="w-14 h-14 rounded-full object-cover border border-gray-200 flex-shrink-0"
                />
              ) : (
                <div
                  className="w-14 h-14 rounded-full bg-orange-100 text-orange-700 flex items-center justify-center flex-shrink-0 text-lg font-bold"
                  aria-hidden="true"
                >
                  {initialsOf(worker.name)}
                </div>
              )}
              <div className="min-w-0 flex-1">
                <DialogPrimitive.Title className="text-lg font-bold text-gray-900 break-words leading-snug">{name}</DialogPrimitive.Title>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
                  <Chip className={BID_CHIP[bid.status] || BID_CHIP.pending}>{bid.status_label}</Chip>
                  <span className="inline-flex items-center text-xs text-gray-500" data-testid="bid-detail-submitted">
                    <Clock className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
                    Received {formatDeadline(bid.submitted_at)}
                  </span>
                </div>
              </div>
              <DialogPrimitive.Close
                disabled={hiring}
                aria-label="Close bid details"
                className="p-1 -mr-1 rounded-md text-gray-400 hover:text-gray-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-500 disabled:opacity-50"
              >
                <X className="w-5 h-5" />
              </DialogPrimitive.Close>
            </div>

            <div className="overflow-y-auto overscroll-contain px-5 sm:px-6 py-5 space-y-6">
              {/* 2. Worker information */}
              <section aria-labelledby="bid-worker-heading" data-testid="bid-detail-worker">
                <SectionHeading id="bid-worker-heading">Worker Information</SectionHeading>
                <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4 p-4 rounded-xl border border-gray-200">
                  <InfoField label="Name">{name}</InfoField>
                  <InfoField label="Primary skill" testId="bid-detail-skill">{worker.primary_skill || NOT_PROVIDED}</InfoField>
                  <InfoField label="Worker type" testId="bid-detail-type">{worker.worker_type_label || NOT_PROVIDED}</InfoField>
                  {worker.shop_name && <InfoField label="Shop name">{worker.shop_name}</InfoField>}
                  <InfoField label="City" testId="bid-detail-city">{worker.city || NOT_PROVIDED}</InfoField>
                  <InfoField label="Rating" testId="bid-detail-rating">
                    {reviews > 0 ? (
                      <span className="inline-flex items-center">
                        <Star className="w-4 h-4 mr-1 text-yellow-500 fill-current" aria-hidden="true" />
                        {Number(worker.rating_avg || 0).toFixed(1)} out of 5
                      </span>
                    ) : (
                      NOT_PROVIDED
                    )}
                  </InfoField>
                  <InfoField label="Reviews" testId="bid-detail-reviews">
                    {reviews} {reviews === 1 ? 'review' : 'reviews'}
                  </InfoField>
                </dl>
              </section>

              {/* 3. Quotation breakdown */}
              <section aria-labelledby="bid-quote-heading" data-testid="bid-detail-quotation">
                <SectionHeading id="bid-quote-heading">Quotation Breakdown</SectionHeading>
                <div className="rounded-xl border border-orange-200 bg-orange-50 overflow-hidden">
                  <dl className="divide-y divide-orange-100" data-testid="bid-amount-breakdown">
                    <QuoteLine label="Visiting Charge" amount={bid.visiting_charge} testId="breakdown-visiting" />
                    <QuoteLine label="Project Quotation" amount={bid.project_quotation} testId="breakdown-project" />
                    <QuoteLine label="Total Quotation" amount={bid.total_quotation} testId="breakdown-total" total />
                  </dl>
                </div>
                <div className="mt-3 flex items-start gap-2 p-3 rounded-lg bg-gray-50 border border-gray-100">
                  <Info className="w-4 h-4 text-gray-400 flex-shrink-0 mt-0.5" aria-hidden="true" />
                  <VisitingChargeNote who="customer" />
                </div>
              </section>

              {/* 4. Project details */}
              <section aria-labelledby="bid-project-heading" data-testid="bid-detail-project">
                <SectionHeading id="bid-project-heading">Project Details</SectionHeading>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <DetailBlock icon={Clock} label="Estimated completion" testId="bid-detail-time">
                    {bid.estimated_completion || NOT_PROVIDED}
                  </DetailBlock>
                  <DetailBlock icon={Package} label="Material responsibility" testId="bid-detail-materials">
                    {material ? material.label : NOT_PROVIDED}
                  </DetailBlock>
                </div>
                <div className="mt-3 p-4 rounded-lg border border-gray-200 min-w-0">
                  <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Work description</p>
                  <p className="mt-1.5 text-sm text-gray-800 leading-relaxed whitespace-pre-line break-words" data-testid="bid-detail-description">
                    {bid.work_description || NOT_PROVIDED}
                  </p>
                </div>
                {bid.additional_notes && (
                  <div className="mt-3 p-4 rounded-lg border border-gray-200 min-w-0">
                    <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Additional notes</p>
                    <p className="mt-1.5 text-sm text-gray-800 leading-relaxed whitespace-pre-line break-words">{bid.additional_notes}</p>
                  </div>
                )}
              </section>
            </div>

            {/* 5. Customer action */}
            {showActions && (
              <div className="px-5 sm:px-6 py-4 border-t border-gray-100 bg-gray-50 rounded-b-xl space-y-3" data-testid="bid-detail-actions">
                {hireError && (
                  <div role="alert" className="flex items-start gap-2 p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800" data-testid="hire-error-message">
                    <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{hireError}</span>
                  </div>
                )}
                {bid.can_select ? (
                  confirming ? (
                    <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                      <p className="text-sm text-gray-800 flex-1">
                        Hire <span className="font-semibold">{name}</span> for {formatINR(bid.total_quotation)} ({breakdownText(bid)})? They will have 3 hours to accept.
                      </p>
                      <div className="flex gap-2">
                        <button type="button" onClick={() => setConfirming(false)} disabled={hiring} className="flex-1 sm:flex-none px-4 py-2 border border-gray-300 text-gray-700 bg-white rounded-lg hover:bg-gray-50 disabled:opacity-50">
                          Back
                        </button>
                        <button
                          type="button"
                          onClick={() => onHire(bid)}
                          disabled={hiring}
                          aria-busy={hiring}
                          data-testid="confirm-hire-worker-button"
                          className="flex-1 sm:flex-none inline-flex items-center justify-center px-4 py-2 bg-orange-600 text-white font-semibold rounded-lg hover:bg-orange-700 disabled:opacity-60"
                        >
                          {hiring && <Loader2 className="w-4 h-4 mr-2 animate-spin" aria-hidden="true" />}
                          {hiring ? 'Hiring...' : 'Yes, Hire'}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-3">
                      <p className="text-xs text-gray-500">You will confirm before the worker is invited. They then have 3 hours to accept.</p>
                      <button
                        type="button"
                        onClick={() => setConfirming(true)}
                        data-testid="hire-worker-button"
                        className="w-full sm:w-auto flex-shrink-0 px-6 py-2.5 bg-orange-600 text-white font-bold rounded-xl hover:bg-orange-700 shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-500 focus-visible:ring-offset-2"
                      >
                        Hire This Worker
                      </button>
                    </div>
                  )
                ) : (
                  unavailable && !hireError && <p className="text-sm text-gray-600" data-testid="hire-unavailable-message">{unavailable}</p>
                )}
              </div>
            )}
          </DialogPrimitive.Content>
        )}
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
};

const RepostOrCancel = ({ jobId, noBids, onDone }) => {
  const [hours, setHours] = useState('24');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState('');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const hoursError = validateBiddingHours(hours);

  const repost = async () => {
    setTouched(true);
    if (hoursError) return;
    setBusy('repost');
    try {
      await axios.post(`${API}/jobs/${jobId}/contract/repost`, { bidding_duration_hours: Number(hours) });
      toast.success('Job reposted. Bidding is open again.');
      onDone();
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not repost the job'));
    } finally {
      setBusy('');
    }
  };

  const cancel = async () => {
    setBusy('cancel');
    try {
      await axios.post(`${API}/jobs/${jobId}/contract/cancel`);
      toast.success('Job cancelled.');
      onDone();
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not cancel the job'));
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="p-5 rounded-xl border border-gray-200 bg-gray-50 space-y-4" data-testid="repost-or-cancel">
      <div>
        <p className="font-semibold text-gray-900">{noBids ? 'No bids were received' : 'No bidders are left to select'}</p>
        <p className="text-sm text-gray-600 mt-1">
          {noBids
            ? 'Bidding closed without any quotations. Repost the job with a new bidding period, or cancel it.'
            : 'Every bidder has declined or did not respond. Repost the job to receive new quotations, or cancel it.'}
        </p>
      </div>
      <div className="flex flex-col sm:flex-row sm:items-end gap-3">
        <div className="flex-1">
          <label htmlFor="repost-hours" className="block text-sm font-medium text-gray-700 mb-1">New Bidding Duration (Hours)</label>
          <input
            id="repost-hours"
            type="number"
            inputMode="numeric"
            min="1"
            step="1"
            value={hours}
            onChange={(e) => setHours(e.target.value)}
            onBlur={() => setTouched(true)}
            aria-invalid={!!(touched && hoursError)}
            className={`w-full px-4 py-2.5 border rounded-lg bg-white focus:ring-2 focus:ring-orange-500 focus:border-transparent ${touched && hoursError ? 'border-red-400' : 'border-gray-300'}`}
          />
        </div>
        <button
          onClick={repost}
          disabled={!!busy}
          data-testid="repost-job-button"
          className="flex items-center justify-center px-5 py-2.5 bg-orange-600 text-white font-semibold rounded-lg hover:bg-orange-700 disabled:opacity-50"
        >
          <RefreshCw className="w-4 h-4 mr-2" />
          {busy === 'repost' ? 'Reposting...' : 'Repost Job'}
        </button>
      </div>
      {touched && hoursError && <p className="text-sm text-red-600">{hoursError}</p>}
      <div className="pt-3 border-t border-gray-200">
        {confirmCancel ? (
          <div className="flex flex-col sm:flex-row sm:items-center gap-3">
            <p className="text-sm text-gray-800 flex-1">Cancel this job? Workers will no longer see it.</p>
            <div className="flex gap-2">
              <button onClick={() => setConfirmCancel(false)} disabled={!!busy} className="px-4 py-2 border border-gray-300 text-gray-700 bg-white rounded-lg hover:bg-gray-50">Keep Job</button>
              <button onClick={cancel} disabled={!!busy} data-testid="confirm-cancel-job-button" className="px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 disabled:opacity-50">
                {busy === 'cancel' ? 'Cancelling...' : 'Yes, Cancel Job'}
              </button>
            </div>
          </div>
        ) : (
          <button onClick={() => setConfirmCancel(true)} className="text-sm font-medium text-red-700 hover:text-red-800">Cancel Job</button>
        )}
      </div>
    </div>
  );
};

export const CustomerContractPanel = ({ job, readOnly = false, onChanged }) => {
  const { contract, loading, error, offset, reload } = useContract(job.id);
  const now = useNow(1000);
  const [sort, setSort] = useState('submitted');
  // The bid whose details are open; read from the latest data so live refreshes update it
  const [openBidId, setOpenBidId] = useState(null);
  const [selecting, setSelecting] = useState(false);
  const [hireError, setHireError] = useState('');
  // A hiring error belongs to the bid it happened on
  useEffect(() => setHireError(''), [openBidId]);

  const biddingLeft = remainingMs(contract?.bidding_ends_at, now, offset);
  const invitationLeft = remainingMs(contract?.active_invitation?.expires_at, now, offset);
  useRefreshAtDeadline(contract?.status === 'open' ? contract?.bidding_ends_at : null, biddingLeft, reload);
  useRefreshAtDeadline(contract?.active_invitation?.expires_at || null, invitationLeft, reload);

  // While bidding is open, new bids appear without reloading the page
  const biddingOpen = contract?.status === 'open';
  useEffect(() => {
    if (!biddingOpen) return undefined;
    const timer = setInterval(() => {
      if (!document.hidden) reload();
    }, LIVE_REFRESH_MS);
    return () => clearInterval(timer);
  }, [biddingOpen, reload]);

  const sortedBids = useMemo(
    () => [...(contract?.bids || [])].sort(SORTS[sort].compare),
    [contract, sort]
  );

  const refreshAll = () => {
    reload();
    onChanged?.();
  };

  const select = async (bid) => {
    setSelecting(true);
    setHireError('');
    try {
      await axios.post(`${API}/jobs/${job.id}/contract/select`, { bid_id: bid.id });
      toast.success(`${bid.worker?.name || 'The worker'} has been invited. They have 3 hours to accept.`);
      setOpenBidId(null);
      setSelecting(false);
      refreshAll();
    } catch (err) {
      const message = getErrorMessage(err, 'Could not hire this worker. Please try again.');
      setHireError(message);
      toast.error(message);
      setSelecting(false);
      // Refresh only the bids, so these details stay open with the error
      reload();
    }
  };

  if (loading) {
    return (
      <div className="flex items-center text-gray-500 py-6">
        <Loader2 className="w-5 h-5 mr-2 animate-spin text-orange-500" /> Loading bids...
      </div>
    );
  }
  // A failed background refresh keeps showing the last loaded bids
  if (!contract) {
    return (
      <div className="flex items-center justify-between gap-3 py-4">
        <p className="text-sm text-gray-600">{error || 'Bids are unavailable.'}</p>
        <button onClick={reload} className="flex items-center text-sm text-orange-600 font-medium"><RefreshCw className="w-4 h-4 mr-1" />Retry</button>
      </div>
    );
  }

  const invitation = contract.active_invitation;
  const status = contract.status;

  return (
    <div className="space-y-6" data-testid="customer-contract-panel">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Chip className={STATUS_CHIP[status] || 'bg-gray-100 text-gray-700'}>{contract.status_label}</Chip>
          <span className="text-sm text-gray-600" data-testid="bids-received-count">
            {contract.bids_count} {contract.bids_count === 1 ? 'bid' : 'bids'} received
          </span>
        </div>
        {!readOnly && (
          <button onClick={reload} className="flex items-center text-sm text-gray-600 hover:text-gray-900">
            <RefreshCw className="w-4 h-4 mr-1" /> Refresh
          </button>
        )}
      </div>

      <BiddingInfoTiles contract={contract} remaining={biddingLeft} />

      {status === 'open' && !invitation && (
        <div className="p-5 rounded-xl bg-emerald-50 border border-emerald-100" data-testid="bidding-open-notice">
          <p className="font-semibold text-emerald-900">Bidding is open</p>
          <p className="text-sm text-emerald-800 mt-1">
            Bids appear here as soon as workers submit them, and this page updates automatically.
            {!readOnly && ' You can hire a worker as soon as you find a suitable bid. You do not have to wait for bidding to close.'}
          </p>
        </div>
      )}

      {invitation && (
        <div className="p-5 rounded-xl bg-amber-50 border border-amber-200" data-testid="awaiting-acceptance-notice">
          <p className="font-semibold text-amber-900">Waiting for {invitation.worker_name || 'the selected worker'} to accept</p>
          <p className="text-sm text-amber-800 mt-1">
            They have <span className="font-bold">{formatRemaining(invitationLeft)}</span> left (until {formatDeadline(invitation.expires_at)}).
            If they decline or do not respond, you can select another bidder.
          </p>
        </div>
      )}

      {contract.awaiting_selection && !readOnly && (
        <div className="p-5 rounded-xl bg-orange-50 border border-orange-100" data-testid="bids-ready-notice">
          <p className="font-semibold text-orange-900">Bids are ready for review</p>
          <p className="text-sm text-orange-800 mt-1">
            Compare the quotations below and select the worker you prefer. The selected worker has 3 hours to accept.
          </p>
        </div>
      )}

      {contract.assigned && (
        <div className="p-5 rounded-xl bg-green-50 border border-green-200 flex items-start" data-testid="contract-assigned-notice">
          <CheckCircle2 className="w-5 h-5 text-green-600 mr-3 mt-0.5 flex-shrink-0" />
          <p className="text-sm text-green-900">
            <span className="font-semibold">{contract.assigned.worker_name}</span> accepted this job. Accepted quotation:{' '}
            <span className="font-semibold">{formatINR(contract.assigned.final_amount)}</span>
            {contract.assigned.visiting_charge != null && ` (${breakdownText(contract.assigned)})`}.
          </p>
        </div>
      )}

      {status === 'cancelled' && (
        <p className="text-sm text-gray-600 p-4 rounded-xl bg-gray-50 border border-gray-100">This job was cancelled.</p>
      )}

      {contract.can_repost && !readOnly && (
        <RepostOrCancel jobId={job.id} noBids={status === 'no_bids'} onDone={refreshAll} />
      )}

      {contract.bids_visible && sortedBids.length > 0 && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-lg font-bold text-gray-900">Compare Bids</h3>
              <p className="text-sm text-gray-500">Click a bid to see its full details.</p>
            </div>
            <label className="flex items-center gap-2 text-sm text-gray-600">
              Sort by
              <select
                value={sort}
                onChange={(e) => setSort(e.target.value)}
                className="px-3 py-1.5 border border-gray-300 rounded-lg bg-white focus:ring-2 focus:ring-orange-500 focus:border-transparent"
              >
                {Object.entries(SORTS).map(([key, s]) => <option key={key} value={key}>{s.label}</option>)}
              </select>
            </label>
          </div>
          <BidRows bids={sortedBids} onOpen={setOpenBidId} />
        </div>
      )}

      {contract.bids_visible && sortedBids.length === 0 && status !== 'no_bids' && (
        <div className="text-center py-8 text-gray-500" data-testid="no-bids-yet">
          <FileText className="w-10 h-10 text-gray-300 mx-auto mb-2" />
          {status === 'open' ? 'No bids yet. New bids will appear here automatically.' : 'No bids yet.'}
        </div>
      )}

      <BidDetailDialog
        bid={sortedBids.find((b) => b.id === openBidId) || null}
        contract={contract}
        readOnly={readOnly}
        hiring={selecting}
        hireError={hireError}
        onClose={() => setOpenBidId(null)}
        onHire={select}
      />
    </div>
  );
};

// ---------------------------------------------------------------------------
// Customer dashboard: bids received for each contractual job
// ---------------------------------------------------------------------------

const DASHBOARD_STATUSES = ['open', 'bidding_closed', 'no_bids'];

export const ContractBidsDashboardCard = ({ jobs, onOpen }) => {
  const now = useNow(30000);
  const contractJobs = (jobs || []).filter((job) => isBiddingJob(job) && DASHBOARD_STATUSES.includes(job.status));
  if (contractJobs.length === 0) return null;

  const describe = (job) => {
    if (job.status === 'open') {
      const left = Date.parse(job.bidding_ends_at) - now;
      return { text: left > 0 ? `Bidding open · ${formatRemaining(left)} left` : 'Bidding closing…', className: STATUS_CHIP.open };
    }
    if (job.status === 'bidding_closed') return { text: 'Bids ready – select a worker', className: STATUS_CHIP.bidding_closed };
    return { text: 'No bids received', className: STATUS_CHIP.no_bids };
  };

  return (
    <div className="bg-white rounded-lg shadow-sm mb-8 border border-orange-100" data-testid="contract-bids-dashboard">
      <div className="px-6 py-4 border-b border-gray-200">
        <h2 className="text-lg font-semibold text-gray-900">Contractual Job Bids</h2>
        <p className="text-sm text-gray-500">Bids appear as workers submit them. You can hire a worker as soon as you receive a suitable bid.</p>
      </div>
      <div className="divide-y divide-gray-200">
        {contractJobs.map((job) => {
          const state = describe(job);
          return (
            <div key={job.id} className="px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-sm font-medium text-gray-900 truncate">{job.title}</h3>
                <div className="flex flex-wrap items-center gap-3 mt-1">
                  <Chip className={state.className}>{state.text}</Chip>
                  <span className="text-sm text-gray-600">{job.bids_count} {job.bids_count === 1 ? 'bid' : 'bids'} received</span>
                  <span className="text-xs text-gray-500">
                    {job.status === 'open' ? 'Closes' : 'Closed'} {formatDeadline(job.bidding_ends_at)}
                  </span>
                </div>
              </div>
              <button
                onClick={() => onOpen(job)}
                className="flex-shrink-0 px-4 py-2 bg-orange-600 text-white rounded-md hover:bg-orange-700 transition-colors text-sm"
              >
                {job.status === 'bidding_closed' ? 'Review Bids' : 'View Bids'}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Find Jobs card details for contractual jobs
// ---------------------------------------------------------------------------

export const ContractCardDetails = ({ job, now }) => {
  const material = materialOption(job.material_responsibility);
  const left = Date.parse(job.bidding_ends_at) - now;
  return (
    <div className="flex flex-wrap items-center gap-2 mb-4 text-sm" data-testid="contract-card-details">
      {material && (
        <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-orange-50 text-orange-800 text-xs font-medium">
          <material.icon className="w-3.5 h-3.5 mr-1" />
          {material.short}
        </span>
      )}
      <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-gray-100 text-gray-700 text-xs font-medium">
        <Clock className="w-3.5 h-3.5 mr-1" />
        Bidding closes {formatDeadline(job.bidding_ends_at)}
      </span>
      <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 text-xs font-semibold">
        <Timer className="w-3.5 h-3.5 mr-1" />
        {left > 0 ? `${formatRemaining(left)} left` : 'Closing…'}
      </span>
      {job.workspace_video && (
        <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-gray-100 text-gray-700 text-xs font-medium">
          <Video className="w-3.5 h-3.5 mr-1" />
          Workspace video
        </span>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Admin: bidding history for one contractual job (Contract Management)
// ---------------------------------------------------------------------------

export const ContractBidHistory = ({ jobId }) => {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    axios
      .get(`${API}/jobs/${jobId}/contract`)
      .then((r) => active && setData(r.data))
      .catch((err) => active && setError(getErrorMessage(err, 'Could not load the bidding history')));
    return () => {
      active = false;
    };
  }, [jobId]);

  if (error) return <p className="text-sm text-red-600">{error}</p>;
  if (!data) return <p className="text-sm text-gray-500 flex items-center"><Loader2 className="w-4 h-4 mr-2 animate-spin" />Loading bidding history...</p>;

  const material = materialOption(data.material_responsibility);
  return (
    <div className="space-y-3" data-testid="admin-bid-history">
      <p className="text-xs text-gray-600">
        {material ? material.label : 'Materials not specified'} · Bidding {data.bidding_duration_hours ? `${data.bidding_duration_hours}h` : ''}{' '}
        ({formatDeadline(data.bidding_started_at)} – {formatDeadline(data.bidding_ends_at)}) · {data.bids.length} {data.bids.length === 1 ? 'bid' : 'bids'}
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-gray-500 border-b">
              <th className="text-left py-1.5 pr-3 font-medium">Worker</th>
              <th className="text-left py-1.5 pr-3 font-medium">Type / Business</th>
              <th className="text-right py-1.5 pr-3 font-medium">Quotation</th>
              <th className="text-left py-1.5 pr-3 font-medium">Completion</th>
              <th className="text-left py-1.5 pr-3 font-medium">Selected</th>
              <th className="text-left py-1.5 font-medium">Outcome</th>
            </tr>
          </thead>
          <tbody>
            {data.bids.map((bid) => (
              <tr key={bid.id} className="border-b last:border-b-0">
                <td className="py-1.5 pr-3 text-gray-900">{bid.worker?.name}</td>
                <td className="py-1.5 pr-3 text-gray-600">{bid.worker?.display_line || '—'}</td>
                <td className="py-1.5 pr-3 text-right font-semibold text-gray-900 whitespace-nowrap">{formatINR(bid.total_quotation)}</td>
                <td className="py-1.5 pr-3 text-gray-600 whitespace-nowrap">{bid.estimated_completion || '—'}</td>
                <td className="py-1.5 pr-3 text-gray-600 whitespace-nowrap">{bid.selected_at ? formatDeadline(bid.selected_at) : '—'}</td>
                <td className="py-1.5">
                  <Chip className={BID_CHIP[bid.status] || BID_CHIP.pending}>{bid.status_label}</Chip>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
