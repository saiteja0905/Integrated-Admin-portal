import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import { toast } from 'sonner';
import { BadgeCheck, Edit, Loader2, Mail, MapPin, Phone, Save, ShieldCheck, Star, UserCircle } from 'lucide-react';
import { API, assetUrl, getErrorMessage } from '../lib/api';
import {
  OTHER_WORK_TYPE, SECTION_FIELDS, SECTION_TITLES, daysLabel, designationLabel, formToPayload, formatTime12,
  profileToForm, sectionsFor, serviceModeLabel, skillLevelLabel, validateSection, workerTypeLabel
} from '../lib/workerProfile';
import { SECTION_COMPONENTS } from './WorkerProfileSections';

const VERIFICATION = {
  NOT_SUBMITTED: { label: 'Not Submitted', tone: 'gray', text: 'Upload your Aadhaar and Labour Certificate to get verified.' },
  PENDING_VERIFICATION: { label: 'Pending', tone: 'amber', text: 'Your documents are waiting for admin review.' },
  DOCUMENTS_APPROVED: { label: 'Documents Approved', tone: 'amber', text: 'Your documents are approved. An in-person verification will be scheduled.' },
  IN_PERSON_SCHEDULED: { label: 'In-Person Check Scheduled', tone: 'amber', text: 'Your in-person verification appointment is scheduled.' },
  IN_PERSON_RESCHEDULED: { label: 'In-Person Check Rescheduled', tone: 'amber', text: 'Your in-person verification appointment was rescheduled.' },
  IN_PERSON_FAILED: { label: 'In-Person Check Failed', tone: 'red', text: 'Your in-person verification was not successful.' },
  NO_SHOW: { label: 'Appointment Missed', tone: 'red', text: 'You missed your verification appointment. Contact support for a new slot.' },
  CANCELLED: { label: 'Appointment Cancelled', tone: 'amber', text: 'Your appointment was cancelled. A new slot will be arranged.' },
  REJECTED: { label: 'Rejected', tone: 'red', text: 'Your verification was rejected. Please resubmit your documents.' }
};
const TONES = {
  gray: 'bg-gray-100 text-gray-700',
  amber: 'bg-amber-100 text-amber-800',
  red: 'bg-red-100 text-red-700'
};

const InfoRows = ({ rows, empty }) => {
  const provided = rows.filter(([, value]) => value !== null && value !== undefined && value !== '');
  if (!provided.length) return <p className="text-sm text-gray-500">{empty}</p>;
  return (
    <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4">
      {provided.map(([label, value]) => (
        <div key={label}>
          <dt className="text-sm text-gray-500">{label}</dt>
          <dd className="text-sm text-gray-900 break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
};

const Card = ({ title, children, testId }) => (
  <div className="bg-white rounded-lg shadow-sm border p-6" data-testid={testId}>
    <h2 className="text-lg font-semibold text-gray-900 mb-4">{title}</h2>
    {children}
  </div>
);

const list = (values) => (values?.length ? values.join(', ') : null);
const ALL_EDIT_FIELDS = Object.values(SECTION_FIELDS).flat();

export const WorkerProfileView = () => {
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [form, setForm] = useState(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(null);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const savingRef = useRef(false);

  const apply = useCallback((response) => {
    setData(response);
    setForm(profileToForm(response.profile));
  }, []);

  const load = useCallback(async () => {
    setLoadError(false);
    try {
      apply((await axios.get(`${API}/workers/profile/setup`)).data);
    } catch {
      setLoadError(true);
    }
  }, [apply]);

  useEffect(() => { load(); }, [load]);

  const set = useCallback((field, value) => {
    setDraft((prev) => ({ ...prev, [field]: typeof value === 'function' ? value(prev[field]) : value }));
    setErrors((prev) => (prev[field] ? { ...prev, [field]: null } : prev));
  }, []);

  const startEdit = () => {
    setDraft({ ...form });
    setErrors({});
    setEditing(true);
    window.scrollTo({ top: 0 });
    document.querySelector('main')?.scrollTo({ top: 0 });
  };

  const cancelEdit = () => {
    setEditing(false);
    setDraft(null);
    setErrors({});
  };

  const save = async () => {
    if (savingRef.current) return;
    const allErrors = Object.assign({}, ...sectionsFor(draft.worker_type).map((s) => validateSection(s, draft)));
    if (Object.keys(allErrors).length) {
      setErrors(allErrors);
      toast.error('Please fix the highlighted details.');
      setTimeout(() => document.querySelector('main [role="alert"]')?.scrollIntoView({ block: 'center' }), 50);
      return;
    }
    // Locked details (worker type, designation, shop name) are never sent once set
    const fields = ALL_EDIT_FIELDS.filter((f) => {
      if (['worker_type', 'worker_designation'].includes(f)) return !form.worker_type;
      if (f === 'shop_name') return !form.shop_name;
      return true;
    });
    savingRef.current = true;
    setSaving(true);
    try {
      apply((await axios.put(`${API}/workers/profile/details`, formToPayload(draft, fields))).data);
      setEditing(false);
      setDraft(null);
      toast.success('Profile updated');
    } catch (error) {
      const detail = error?.response?.data?.detail;
      if (Array.isArray(detail)) {
        setErrors(Object.fromEntries(detail.map((d) => [d.loc[d.loc.length - 1], d.msg.replace(/^Value error, /, '')])));
      }
      toast.error(getErrorMessage(error, 'Could not save your profile. Please try again.'));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  if (loadError) {
    return (
      <div className="p-6 max-w-4xl mx-auto">
        <div className="bg-white rounded-lg shadow-sm border p-8 text-center">
          <p className="text-gray-700 mb-4">We couldn't load your profile.</p>
          <button onClick={load} className="px-4 py-2 bg-orange-600 text-white rounded-lg hover:bg-orange-700">Try Again</button>
        </div>
      </div>
    );
  }
  if (!data) return <div className="p-6"><div className="animate-pulse">Loading profile...</div></div>;

  const { account, stats, verification } = data;

  if (editing) {
    return (
      <div className="p-6 max-w-4xl mx-auto space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Edit Profile</h1>
          <p className="text-gray-600">Update your professional details. Fields marked * are required.</p>
        </div>
        {sectionsFor(draft.worker_type).map((section) => {
          const SectionForm = SECTION_COMPONENTS[section];
          return (
            <div key={section} className="bg-white rounded-lg shadow-sm border p-6">
              <h2 className="text-lg font-semibold text-gray-900 mb-4">{SECTION_TITLES[section]}</h2>
              <SectionForm form={draft} set={set} errors={errors} account={account} editMode />
            </div>
          );
        })}
        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-3 pb-6">
          <button type="button" onClick={cancelEdit} disabled={saving} className="px-6 py-3 bg-gray-200 text-gray-700 rounded-lg font-medium hover:bg-gray-300">
            Cancel
          </button>
          <button
            type="button"
            onClick={save}
            disabled={saving}
            className="inline-flex items-center justify-center px-6 py-3 bg-orange-600 text-white rounded-lg font-medium hover:bg-orange-700 disabled:opacity-50"
          >
            {saving ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Save className="w-4 h-4 mr-2" />}
            Save Changes
          </button>
        </div>
      </div>
    );
  }

  const shopBased = form.worker_type === 'shop_based';
  const complete = sectionsFor(form.worker_type).every((s) => !Object.keys(validateSection(s, form)).length);
  const verificationInfo = VERIFICATION[verification.status] || VERIFICATION.NOT_SUBMITTED;
  const headline = [
    form.primary_skill,
    shopBased && form.shop_name ? `${designationLabel(form.worker_designation)} at ${form.shop_name}` : null
  ].filter(Boolean).join(' · ');

  return (
    <div className="p-6 max-w-4xl mx-auto space-y-6">
      {/* Main profile header: the only place name and contact details appear */}
      <div className="bg-white rounded-lg shadow-sm border p-6" data-testid="profile-header">
        <div className="flex flex-col sm:flex-row gap-5">
          {form.profile_photo_url ? (
            <img src={assetUrl(form.profile_photo_url)} alt={account.name} className="w-24 h-24 rounded-full object-cover border-4 border-orange-100 flex-shrink-0" data-testid="profile-photo" />
          ) : (
            <UserCircle className="w-24 h-24 text-gray-300 flex-shrink-0" />
          )}
          <div className="flex-1 min-w-0">
            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h1 className="text-2xl font-bold text-gray-900">{account.name}</h1>
                  {verification.is_verified && (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800" data-testid="verified-badge">
                      <BadgeCheck className="w-4 h-4 mr-1" />
                      Verified
                    </span>
                  )}
                </div>
                {headline && <p className="text-gray-700 font-medium">{headline}</p>}
              </div>
              <button onClick={startEdit} className="inline-flex items-center justify-center px-4 py-2 bg-orange-600 text-white rounded-lg hover:bg-orange-700 flex-shrink-0">
                <Edit className="w-4 h-4 mr-2" />
                Edit Profile
              </button>
            </div>
            <div className="mt-3 space-y-1.5 text-sm text-gray-600">
              <p className="flex items-center"><Phone className="w-4 h-4 mr-2 text-gray-400" />{account.phone}</p>
              {account.email && <p className="flex items-center break-all"><Mail className="w-4 h-4 mr-2 text-gray-400 flex-shrink-0" />{account.email}</p>}
              {(form.city || form.state) && (
                <p className="flex items-center"><MapPin className="w-4 h-4 mr-2 text-gray-400" />{[form.city, form.state].filter(Boolean).join(', ')}</p>
              )}
            </div>
            <div className="flex flex-wrap gap-2 mt-3">
              {form.worker_type && (
                <span className="px-2.5 py-1 rounded-full text-xs font-semibold bg-orange-100 text-orange-800">{workerTypeLabel(form.worker_type)}</span>
              )}
              <span className={`px-2.5 py-1 rounded-full text-xs font-semibold ${complete ? 'bg-green-100 text-green-800' : 'bg-amber-100 text-amber-800'}`}>
                {complete ? 'Profile Complete' : 'Profile Incomplete'}
              </span>
            </div>
          </div>
        </div>

        {/* Identity verification (from the existing verification system) */}
        <div className="border-t mt-6 pt-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3" data-testid="verification-status">
          <div className="flex items-start">
            <ShieldCheck className={`w-6 h-6 mr-3 flex-shrink-0 ${verification.is_verified ? 'text-emerald-600' : 'text-orange-600'}`} />
            <div>
              <p className="text-sm font-semibold text-gray-900 flex items-center gap-2 flex-wrap">
                Identity Verification
                <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${verification.is_verified ? 'bg-emerald-100 text-emerald-800' : TONES[verificationInfo.tone]}`}>
                  {verification.is_verified ? 'Verified' : verificationInfo.label}
                </span>
              </p>
              <p className="text-xs text-gray-600 mt-0.5">
                {verification.is_verified ? 'Your identity has been verified by Sanyuth.' : verificationInfo.text}
              </p>
            </div>
          </div>
          {!verification.is_verified && (
            <button
              onClick={() => navigate('/identity-verification')}
              className="px-4 py-2 rounded-lg text-sm font-semibold text-white bg-orange-600 hover:bg-orange-700 flex-shrink-0"
            >
              Manage Verification
            </button>
          )}
        </div>
      </div>

      {/* Performance */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4" data-testid="profile-stats">
        <div className="text-center p-4 bg-white rounded-lg shadow-sm border">
          <div className="text-2xl font-bold text-green-600">{stats.jobs_completed}</div>
          <div className="text-sm text-gray-600">Jobs Completed</div>
        </div>
        <div className="text-center p-4 bg-white rounded-lg shadow-sm border">
          {stats.average_rating !== null ? (
            <div className="text-2xl font-bold text-yellow-600 flex items-center justify-center">
              <Star className="w-5 h-5 mr-1 fill-yellow-400 text-yellow-400" />
              {stats.average_rating}
            </div>
          ) : (
            <div className="text-base font-semibold text-gray-400 py-1">No ratings yet</div>
          )}
          <div className="text-sm text-gray-600">Average Rating</div>
        </div>
        <div className="text-center p-4 bg-white rounded-lg shadow-sm border">
          <div className="text-2xl font-bold text-blue-600">{stats.reviews_count}</div>
          <div className="text-sm text-gray-600">Reviews Received</div>
        </div>
        <div className="text-center p-4 bg-white rounded-lg shadow-sm border">
          <div className="text-2xl font-bold text-orange-600">{form.experience_years !== '' ? form.experience_years : '—'}</div>
          <div className="text-sm text-gray-600">Years of Experience</div>
        </div>
      </div>

      <Card title="Professional Information" testId="profile-professional">
        <InfoRows
          empty="Add your skills and service details with Edit Profile."
          rows={[
            ['About Me', form.about_me],
            ['Primary Skill', form.primary_skill],
            ['Additional Skills', list(form.additional_skills)],
            ['Years of Experience', form.experience_years !== '' ? `${form.experience_years} ${Number(form.experience_years) === 1 ? 'year' : 'years'}` : null],
            ['Skill Level', skillLevelLabel(form.skill_level)],
            ['Languages Known', list(form.languages_known)],
            ['Service Areas', list(form.preferred_service_areas)],
            ['Service Radius', form.service_radius_km !== '' ? `${form.service_radius_km} km` : null],
            ['Service Mode', serviceModeLabel(form.service_mode)],
            ['PIN Code', form.pin_code],
            ['Service Location / Landmark', form.service_landmark]
          ]}
        />
      </Card>

      {shopBased && (
        <Card title="Shop / Business Information" testId="profile-shop">
          <InfoRows
            empty="No shop details added yet."
            rows={[
              ['Shop / Business Name', form.shop_name],
              ['Worker Designation', designationLabel(form.worker_designation)],
              ['Type of Work', list((form.shop_work_types || []).map((t) => (t === OTHER_WORK_TYPE && form.shop_work_type_other ? `Other: ${form.shop_work_type_other}` : t)))],
              ['Services Offered', list(form.shop_services)],
              ['Shop Address', form.shop_address],
              ['Shop Landmark', form.shop_landmark],
              ['Shop City & State', [form.shop_city, form.shop_state].filter(Boolean).join(', ')],
              ['Shop PIN Code', form.shop_pin_code],
              ['Shop Timings', form.shop_opening_time && form.shop_closing_time ? `${formatTime12(form.shop_opening_time)} – ${formatTime12(form.shop_closing_time)}` : null],
              ['About the Business', form.shop_description]
            ]}
          />
          {form.shop_photos.length > 0 && (
            <div className="mt-4">
              <p className="text-sm text-gray-500 mb-2">Shop Photos</p>
              <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
                {form.shop_photos.map((url) => <img key={url} src={assetUrl(url)} alt="Shop" className="w-full aspect-square object-cover rounded-lg border" />)}
              </div>
            </div>
          )}
        </Card>
      )}

      <Card title="Working Information" testId="profile-working">
        <InfoRows
          empty="No working details added yet. You can add working days, hours and a starting price with Edit Profile."
          rows={[
            ['Working Days', daysLabel(form.working_days) || null],
            ['Working Hours', form.working_hours_start && form.working_hours_end ? `${formatTime12(form.working_hours_start)} – ${formatTime12(form.working_hours_end)}` : null],
            ['Starting Price', form.starting_price !== '' ? `₹${Number(form.starting_price).toLocaleString('en-IN')}` : null],
            ['Additional Service Description', form.service_description]
          ]}
        />
      </Card>
    </div>
  );
};
