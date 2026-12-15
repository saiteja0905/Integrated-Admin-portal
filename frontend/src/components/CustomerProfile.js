import React, { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { toast } from 'sonner';
import { AlertCircle, Edit, Loader2, Lock, Phone, Save, Trash2, Upload, X } from 'lucide-react';
import { API, assetUrl, getErrorMessage } from '../lib/api';
import { INDIAN_STATES } from '../lib/workerProfile';
import { checkImageFile, uploadImage } from './ProfilePhotoPicker';

export const GENDER_OPTIONS = [
  { value: 'male', label: 'Male' },
  { value: 'female', label: 'Female' },
  { value: 'other', label: 'Other' },
  { value: 'prefer_not_to_say', label: 'Prefer not to say' }
];

const EDITABLE_FIELDS = ['name', 'profile_photo_url', 'gender', 'date_of_birth', 'address', 'city', 'state', 'pin_code'];
const INPUT = 'w-full px-3 py-2.5 border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-orange-500 focus:border-transparent';
const LOCKED_INPUT = 'w-full px-3 py-2.5 border border-gray-200 rounded-lg text-sm bg-gray-50 text-gray-600 cursor-not-allowed';
const NOT_ADDED = 'Not added';
const MIN_DOB = '1900-01-01';

const todayLocal = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const formatDob = (iso) => {
  if (!iso) return null;
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
};

const genderLabel = (value) => GENDER_OPTIONS.find((g) => g.value === value)?.label || null;

const initialsOf = (name) =>
  (name || '').trim().split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0].toUpperCase()).join('') || '?';

const toForm = (profile) => ({
  name: profile.name || '',
  profile_photo_url: profile.profile_photo_url || null,
  gender: profile.gender || '',
  date_of_birth: profile.date_of_birth || '',
  address: profile.address || '',
  city: profile.city || '',
  state: profile.state || '',
  pin_code: profile.pin_code || '',
  phone: profile.phone || '',
  email: profile.email || ''
});

const fieldError = (field, value, profile) => {
  const v = (value || '').trim();
  switch (field) {
    case 'name':
      if (!v) return 'Enter your full name.';
      if (v.length > 100) return 'Full name must be 100 characters or fewer.';
      return null;
    case 'phone': {
      if (!profile.phone_editable || !v) return null;
      const digits = v.replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '').replace(/^0(?=\d{10}$)/, '');
      return digits.length === 10 ? null : 'Enter a valid 10-digit mobile number.';
    }
    case 'email':
      if (!profile.email_editable || !v) return null;
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? null : 'Enter a valid email address, like name@example.com.';
    case 'date_of_birth':
      if (!v) return null;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(new Date(`${v}T00:00:00`).getTime())) return 'Enter a valid date of birth.';
      if (v > todayLocal()) return 'Date of birth cannot be in the future.';
      if (v < MIN_DOB) return 'Enter a valid date of birth.';
      return null;
    case 'pin_code':
      if (!v) return null;
      return /^[1-9][0-9]{5}$/.test(v) ? null : 'Enter a valid 6-digit PIN code.';
    case 'address':
      return v.length > 300 ? 'Address must be 300 characters or fewer.' : null;
    case 'city':
      return v.length > 100 ? 'City must be 100 characters or fewer.' : null;
    default:
      return null;
  }
};

// Profile picture or initials in an orange circle
export const ProfileAvatar = ({ name, photoUrl, size = 'w-10 h-10', textSize = 'text-sm', className = '' }) => {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [photoUrl]);
  if (photoUrl && !failed) {
    return (
      <img
        src={assetUrl(photoUrl)}
        alt={name ? `${name}'s profile` : 'Profile'}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={`${size} rounded-full object-cover border-2 border-orange-200 flex-shrink-0 ${className}`}
      />
    );
  }
  return (
    <div
      aria-hidden="true"
      className={`${size} ${textSize} rounded-full bg-orange-100 text-orange-700 font-semibold flex items-center justify-center flex-shrink-0 ${className}`}
    >
      {initialsOf(name)}
    </div>
  );
};

export const MobileNumberReminder = ({ onAction, actionLabel = 'Add Mobile Number' }) => (
  <div
    className="flex flex-col sm:flex-row sm:items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3"
    data-testid="mobile-number-reminder"
  >
    <Phone className="w-5 h-5 text-amber-600 flex-shrink-0" aria-hidden="true" />
    <p className="text-sm text-amber-900 flex-1">
      <span className="font-medium">Complete your profile.</span> Add your mobile number so workers can reach you about your jobs.
    </p>
    {onAction && (
      <button
        type="button"
        onClick={onAction}
        className="self-start sm:self-auto px-3 py-1.5 text-sm font-medium text-white bg-orange-600 rounded-md hover:bg-orange-700"
      >
        {actionLabel}
      </button>
    )}
  </div>
);

const Section = ({ title, description, children, testId }) => (
  <section className="bg-white rounded-lg shadow-sm border border-orange-100 p-6" data-testid={testId}>
    <h2 className="text-lg font-semibold text-gray-900">{title}</h2>
    {description && <p className="text-sm text-gray-500 mt-0.5">{description}</p>}
    <div className="mt-4">{children}</div>
  </section>
);

const ViewRows = ({ rows }) => (
  <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4">
    {rows.map(([label, value, locked]) => (
      <div key={label}>
        <dt className="text-sm text-gray-500 flex items-center gap-1">
          {label}
          {locked && <Lock className="w-3 h-3 text-gray-400" aria-label="Cannot be changed" />}
        </dt>
        <dd className={`text-sm break-words ${value ? 'text-gray-900' : 'text-gray-400'}`}>{value || NOT_ADDED}</dd>
      </div>
    ))}
  </dl>
);

const Field = ({ id, label, optional, hint, error, children, full }) => (
  <div className={full ? 'sm:col-span-2' : ''}>
    <label htmlFor={id} className="block text-sm font-medium text-gray-700 mb-1">
      {label}
      {optional && <span className="ml-1 font-normal text-gray-400">(optional)</span>}
    </label>
    {children}
    {error ? (
      <p id={`${id}-error`} className="mt-1 text-xs text-red-600">{error}</p>
    ) : hint ? (
      <p id={`${id}-hint`} className="mt-1 text-xs text-gray-500">{hint}</p>
    ) : null}
  </div>
);

export const CustomerProfile = ({ onSaved }) => {
  const [profile, setProfile] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState(null);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [photoMessage, setPhotoMessage] = useState(null);
  const fileInputRef = useRef(null);
  const contactRef = useRef(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const response = await axios.get(`${API}/customers/profile`);
      setProfile(response.data);
    } catch (error) {
      setLoadError(getErrorMessage(error, 'We could not load your profile.'));
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const startEdit = (focusContact = false) => {
    setForm(toForm(profile));
    setErrors({});
    setSaveError(null);
    setPhotoMessage(null);
    setEditing(true);
    if (focusContact) {
      setTimeout(() => {
        contactRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        document.getElementById('profile-phone')?.focus({ preventScroll: true });
      }, 50);
    }
  };

  const cancelEdit = () => {
    setEditing(false);
    setForm(null);
    setErrors({});
    setSaveError(null);
    setPhotoMessage(null);
  };

  const set = (field, value) => {
    setForm((prev) => ({ ...prev, [field]: value }));
    // Clear a shown error as soon as the value becomes valid
    if (errors[field] && !fieldError(field, value, profile)) {
      const remaining = { ...errors, [field]: null };
      setErrors(remaining);
      if (!Object.values(remaining).some(Boolean)) setSaveError(null);
    }
  };

  const blur = (field) => setErrors((prev) => ({ ...prev, [field]: fieldError(field, form[field], profile) }));

  const handlePhoto = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const problem = checkImageFile(file);
    if (problem) {
      setPhotoMessage(problem);
      return;
    }
    setUploading(true);
    setPhotoMessage(null);
    try {
      const url = await uploadImage(file);
      setForm((prev) => ({ ...prev, profile_photo_url: url }));
    } catch (error) {
      setPhotoMessage(getErrorMessage(error, 'We could not upload that picture. Please try again.'));
    } finally {
      setUploading(false);
    }
  };

  const save = async (e) => {
    e.preventDefault();
    const fields = [...EDITABLE_FIELDS, 'phone', 'email'];
    const found = {};
    fields.forEach((f) => { const msg = fieldError(f, form[f], profile); if (msg) found[f] = msg; });
    setErrors(found);
    if (Object.keys(found).length) {
      setSaveError('Please fix the highlighted fields.');
      document.getElementById(`profile-${Object.keys(found)[0].replace(/_/g, '-')}`)?.focus();
      return;
    }

    const original = toForm(profile);
    const payload = {};
    EDITABLE_FIELDS.forEach((f) => {
      const value = typeof form[f] === 'string' ? form[f].trim() : form[f];
      const before = original[f];
      if ((value || null) !== (before || null)) payload[f] = value === '' ? null : value;
    });
    if (profile.phone_editable && form.phone.trim()) payload.phone = form.phone.trim();
    if (profile.email_editable && form.email.trim()) payload.email = form.email.trim();

    if (!Object.keys(payload).length) {
      cancelEdit();
      toast.info('No changes to save.');
      return;
    }

    setSaving(true);
    setSaveError(null);
    try {
      const response = await axios.put(`${API}/customers/profile`, payload);
      setProfile(response.data);
      setEditing(false);
      setForm(null);
      toast.success('Your profile has been saved.');
      onSaved?.();
    } catch (error) {
      const message = getErrorMessage(error, 'We could not save your profile. Please try again.');
      setSaveError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  };

  if (loadError && !profile) {
    return (
      <div className="p-6 max-w-4xl mx-auto">
        <div className="bg-white rounded-lg shadow-sm border border-orange-100 p-8 text-center" role="alert">
          <AlertCircle className="w-10 h-10 text-red-500 mx-auto mb-3" />
          <p className="text-gray-700 mb-4">{loadError}</p>
          <button onClick={load} className="px-4 py-2 bg-orange-600 text-white rounded-md hover:bg-orange-700">
            Try Again
          </button>
        </div>
      </div>
    );
  }

  if (!profile) {
    return (
      <div className="p-6 max-w-4xl mx-auto" aria-busy="true">
        <div className="animate-pulse space-y-6">
          <div className="h-8 bg-gray-200 rounded w-40" />
          <div className="h-28 bg-white rounded-lg border" />
          <div className="h-48 bg-white rounded-lg border" />
          <div className="h-36 bg-white rounded-lg border" />
        </div>
      </div>
    );
  }

  const shown = editing ? form : toForm(profile);
  const describedBy = (id, field) => (errors[field] ? `${id}-error` : undefined);
  const inputClass = (field) => `${INPUT} ${errors[field] ? 'border-red-400' : 'border-gray-300'}`;
  const stateOptions = shown.state && !INDIAN_STATES.includes(shown.state) ? [shown.state, ...INDIAN_STATES] : INDIAN_STATES;

  return (
    <div className="p-6 max-w-4xl mx-auto" data-testid="customer-profile">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">My Profile</h1>
          <p className="text-gray-600">Your personal, contact and address details.</p>
        </div>
        {!editing && (
          <button
            type="button"
            onClick={() => startEdit(false)}
            className="self-start inline-flex items-center px-4 py-2 bg-orange-600 text-white rounded-md hover:bg-orange-700"
            data-testid="edit-profile-button"
          >
            <Edit className="w-4 h-4 mr-2" />
            Edit Profile
          </button>
        )}
      </div>

      {profile.mobile_number_missing && !editing && (
        <div className="mb-6">
          <MobileNumberReminder onAction={() => startEdit(true)} />
        </div>
      )}

      <form onSubmit={save} noValidate className="space-y-6">
        {/* Summary */}
        <div className="bg-white rounded-lg shadow-sm border border-orange-100 p-6 flex items-center gap-4">
          <ProfileAvatar name={shown.name || profile.name} photoUrl={shown.profile_photo_url} size="w-16 h-16" textSize="text-xl" />
          <div className="min-w-0">
            <p className="text-lg font-semibold text-gray-900 truncate">{profile.name}</p>
            <p className="text-sm text-gray-500 truncate">{[profile.email, profile.phone].filter(Boolean).join(' · ') || 'Customer'}</p>
            {profile.auth_provider === 'google' && (
              <p className="text-xs text-gray-400 mt-0.5">Signed up with Google</p>
            )}
          </div>
        </div>

        {/* A. Personal Information */}
        <Section title="Personal Information" testId="personal-information">
          {!editing ? (
            <ViewRows rows={[
              ['Full Name', profile.name],
              ['Gender', genderLabel(profile.gender)],
              ['Date of Birth', formatDob(profile.date_of_birth)]
            ]} />
          ) : (
            <div className="space-y-5">
              <div>
                <span className="block text-sm font-medium text-gray-700 mb-2">
                  Profile Picture <span className="font-normal text-gray-400">(optional)</span>
                </span>
                <div className="flex flex-col sm:flex-row sm:items-center gap-4">
                  <ProfileAvatar name={form.name} photoUrl={form.profile_photo_url} size="w-20 h-20" textSize="text-2xl" />
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={uploading || saving}
                      className="inline-flex items-center px-3 py-2 border border-gray-300 text-sm text-gray-700 rounded-lg hover:bg-gray-50 disabled:opacity-50"
                    >
                      {uploading ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Upload className="w-4 h-4 mr-2" />}
                      {uploading ? 'Uploading...' : form.profile_photo_url ? 'Replace Picture' : 'Upload Picture'}
                    </button>
                    {form.profile_photo_url && (
                      <button
                        type="button"
                        onClick={() => set('profile_photo_url', null)}
                        disabled={uploading || saving}
                        className="inline-flex items-center px-3 py-2 text-sm text-red-600 rounded-lg hover:bg-red-50 disabled:opacity-50"
                        data-testid="remove-photo-button"
                      >
                        <Trash2 className="w-4 h-4 mr-2" />
                        Remove Picture
                      </button>
                    )}
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/jpeg,image/png,.jpg,.jpeg,.png"
                      className="hidden"
                      onChange={handlePhoto}
                      data-testid="profile-photo-input"
                    />
                  </div>
                </div>
                {photoMessage ? (
                  <p className="mt-2 text-xs text-red-600" role="alert">{photoMessage}</p>
                ) : (
                  <p className="mt-2 text-xs text-gray-500">JPG or PNG, up to 10 MB.</p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                <Field id="profile-name" label="Full Name" error={errors.name} full>
                  <input
                    id="profile-name"
                    value={form.name}
                    maxLength={100}
                    autoComplete="name"
                    onChange={(e) => set('name', e.target.value)}
                    onBlur={() => blur('name')}
                    aria-invalid={!!errors.name}
                    aria-describedby={describedBy('profile-name', 'name')}
                    className={inputClass('name')}
                  />
                </Field>
                <Field id="profile-gender" label="Gender" optional>
                  <select
                    id="profile-gender"
                    value={form.gender}
                    onChange={(e) => set('gender', e.target.value)}
                    className={`${inputClass('gender')} bg-white`}
                  >
                    <option value="">Not specified</option>
                    {GENDER_OPTIONS.map((g) => <option key={g.value} value={g.value}>{g.label}</option>)}
                  </select>
                </Field>
                <Field id="profile-date-of-birth" label="Date of Birth" optional error={errors.date_of_birth}>
                  <input
                    id="profile-date-of-birth"
                    type="date"
                    min={MIN_DOB}
                    max={todayLocal()}
                    value={form.date_of_birth}
                    autoComplete="bday"
                    onChange={(e) => set('date_of_birth', e.target.value)}
                    onBlur={() => blur('date_of_birth')}
                    aria-invalid={!!errors.date_of_birth}
                    aria-describedby={describedBy('profile-date-of-birth', 'date_of_birth')}
                    className={inputClass('date_of_birth')}
                  />
                </Field>
              </div>
            </div>
          )}
        </Section>

        {/* B. Contact Information */}
        <div ref={contactRef} className="scroll-mt-4">
          <Section title="Contact Information" testId="contact-information">
            {!editing ? (
              <ViewRows rows={[
                ['Mobile Number', profile.phone, !profile.phone_editable],
                ['Email Address', profile.email, !profile.email_editable]
              ]} />
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                {profile.phone_editable ? (
                  <Field
                    id="profile-phone"
                    label="Mobile Number"
                    error={errors.phone}
                    hint="You can save your mobile number once. It cannot be changed afterwards."
                  >
                    <input
                      id="profile-phone"
                      type="tel"
                      inputMode="numeric"
                      maxLength={14}
                      autoComplete="tel-national"
                      placeholder="10-digit mobile number"
                      value={form.phone}
                      onChange={(e) => set('phone', e.target.value)}
                      onBlur={() => blur('phone')}
                      aria-invalid={!!errors.phone}
                      aria-describedby={errors.phone ? 'profile-phone-error' : 'profile-phone-hint'}
                      className={inputClass('phone')}
                    />
                  </Field>
                ) : (
                  <Field id="profile-phone" label="Mobile Number" hint="Your mobile number cannot be changed.">
                    <input id="profile-phone" value={profile.phone || ''} readOnly disabled aria-describedby="profile-phone-hint" className={LOCKED_INPUT} />
                  </Field>
                )}
                {profile.email_editable ? (
                  <Field
                    id="profile-email"
                    label="Email Address"
                    optional
                    error={errors.email}
                    hint="You can save your email address once. It cannot be changed afterwards."
                  >
                    <input
                      id="profile-email"
                      type="email"
                      autoComplete="email"
                      placeholder="name@example.com"
                      value={form.email}
                      onChange={(e) => set('email', e.target.value)}
                      onBlur={() => blur('email')}
                      aria-invalid={!!errors.email}
                      aria-describedby={errors.email ? 'profile-email-error' : 'profile-email-hint'}
                      className={inputClass('email')}
                    />
                  </Field>
                ) : (
                  <Field id="profile-email" label="Email Address" hint="Your email address cannot be changed.">
                    <input id="profile-email" value={profile.email || ''} readOnly disabled aria-describedby="profile-email-hint" className={LOCKED_INPUT} />
                  </Field>
                )}
              </div>
            )}
          </Section>
        </div>

        {/* C. Address Information */}
        <Section title="Address Information" testId="address-information">
          {!editing ? (
            <ViewRows rows={[
              ['Address', profile.address],
              ['City', profile.city],
              ['State', profile.state],
              ['PIN Code', profile.pin_code]
            ]} />
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              <Field id="profile-address" label="Address" optional error={errors.address} full>
                <textarea
                  id="profile-address"
                  rows={2}
                  maxLength={300}
                  autoComplete="street-address"
                  placeholder="House number, street, area"
                  value={form.address}
                  onChange={(e) => set('address', e.target.value)}
                  onBlur={() => blur('address')}
                  aria-invalid={!!errors.address}
                  aria-describedby={describedBy('profile-address', 'address')}
                  className={`${inputClass('address')} resize-none`}
                />
              </Field>
              <Field id="profile-city" label="City" optional error={errors.city}>
                <input
                  id="profile-city"
                  maxLength={100}
                  autoComplete="address-level2"
                  value={form.city}
                  onChange={(e) => set('city', e.target.value)}
                  onBlur={() => blur('city')}
                  aria-invalid={!!errors.city}
                  aria-describedby={describedBy('profile-city', 'city')}
                  className={inputClass('city')}
                />
              </Field>
              <Field id="profile-state" label="State" optional>
                <select
                  id="profile-state"
                  value={form.state}
                  onChange={(e) => set('state', e.target.value)}
                  className={`${inputClass('state')} bg-white`}
                >
                  <option value="">Select state</option>
                  {stateOptions.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </Field>
              <Field id="profile-pin-code" label="PIN Code" optional error={errors.pin_code}>
                <input
                  id="profile-pin-code"
                  inputMode="numeric"
                  maxLength={6}
                  autoComplete="postal-code"
                  placeholder="6 digits"
                  value={form.pin_code}
                  onChange={(e) => set('pin_code', e.target.value.replace(/\D/g, ''))}
                  onBlur={() => blur('pin_code')}
                  aria-invalid={!!errors.pin_code}
                  aria-describedby={describedBy('profile-pin-code', 'pin_code')}
                  className={inputClass('pin_code')}
                />
              </Field>
            </div>
          )}
        </Section>

        {editing && (
          <div className="bg-white rounded-lg shadow-sm border border-orange-100 p-4 flex flex-col sm:flex-row sm:items-center gap-3">
            {saveError ? (
              <p className="flex-1 text-sm text-red-600 flex items-start gap-1.5" role="alert" data-testid="profile-save-error">
                <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
                {saveError}
              </p>
            ) : (
              <p className="flex-1 text-sm text-gray-500">Optional fields can be left empty and completed later.</p>
            )}
            <div className="flex gap-2 sm:justify-end">
              <button
                type="button"
                onClick={cancelEdit}
                disabled={saving}
                className="inline-flex items-center justify-center px-4 py-2 border border-gray-300 text-gray-700 rounded-md hover:bg-gray-50 disabled:opacity-50"
              >
                <X className="w-4 h-4 mr-2" />
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving || uploading}
                className="inline-flex items-center justify-center px-4 py-2 bg-orange-600 text-white rounded-md hover:bg-orange-700 disabled:opacity-60"
                data-testid="save-profile-button"
              >
                {saving ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Save className="w-4 h-4 mr-2" />}
                {saving ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </div>
        )}
      </form>
    </div>
  );
};
