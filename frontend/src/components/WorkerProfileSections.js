import React, { useRef, useState } from 'react';
import { Edit, Lock, Loader2, Plus, Upload, X } from 'lucide-react';
import { assetUrl, getErrorMessage } from '../lib/api';
import { ProfilePhotoPicker, checkImageFile, uploadImage } from './ProfilePhotoPicker';
import { TimePickerField } from './TimePickerField';
import {
  DESIGNATIONS, INDIAN_STATES, LANGUAGE_OPTIONS, OTHER_WORK_TYPE, SECTION_TITLES, SERVICE_MODES,
  SERVICE_SUGGESTIONS, SKILL_LEVELS, SKILL_OPTIONS, WEEK_DAYS, WORKER_TYPES, daysLabel, designationLabel,
  formatTime12, serviceModeLabel, skillLevelLabel, workerTypeLabel
} from '../lib/workerProfile';

// ---------------------------------------------------------------------------
// Field primitives (same styles as the existing Post a New Job form)
// ---------------------------------------------------------------------------

const inputClass = (error) =>
  `w-full px-4 py-3 border rounded-lg focus:ring-2 focus:ring-orange-500 focus:border-transparent ${
    error ? 'border-red-400' : 'border-gray-300'
  }`;

const Label = ({ htmlFor, required, children }) => (
  <label htmlFor={htmlFor} className="block text-sm font-medium text-gray-700 mb-2">
    {children} {required ? '*' : <span className="text-gray-500 font-normal">(Optional)</span>}
  </label>
);

const ErrorText = ({ children }) => (children ? <p className="text-sm text-red-600 mt-1" role="alert">{children}</p> : null);

const Field = ({ id, label, required, error, children, hint }) => (
  <div>
    <Label htmlFor={id} required={required}>{label}</Label>
    {children}
    {hint && !error && <p className="text-sm text-gray-500 mt-1">{hint}</p>}
    <ErrorText>{error}</ErrorText>
  </div>
);

const TextInput = ({ id, value, onChange, error, ...rest }) => (
  <input id={id} value={value} onChange={(e) => onChange(e.target.value)} className={inputClass(error)} {...rest} />
);

const StateSelect = ({ id, value, onChange, error }) => (
  <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={`${inputClass(error)} bg-white`}>
    <option value="">Select state</option>
    {INDIAN_STATES.map((s) => <option key={s} value={s}>{s}</option>)}
  </select>
);

// Selectable cards, like the job type / category cards on Post a New Job
const OptionCards = ({ options, value, onChange, disabledValues = [], columns = 'md:grid-cols-2', label }) => (
  <div className={`grid grid-cols-1 ${columns} gap-3`} role="radiogroup" aria-label={label}>
    {options.map((option) => {
      const selected = value === option.value;
      const disabled = disabledValues.includes(option.value);
      return (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={selected}
          disabled={disabled}
          onClick={() => onChange(option.value)}
          className={`p-4 rounded-lg border-2 text-left transition-all ${
            selected ? 'border-orange-500 bg-orange-50' : 'border-gray-200 hover:border-orange-300'
          } ${disabled ? 'opacity-50 cursor-not-allowed hover:border-gray-200' : ''}`}
        >
          <span className={`block font-medium ${selected ? 'text-orange-700' : 'text-gray-900'}`}>{option.label}</span>
          {option.desc && <span className="block text-sm text-gray-600 mt-0.5">{option.desc}</span>}
        </button>
      );
    })}
  </div>
);

// Multi-select chips with optional custom entries
const ChipSelect = ({ id, options, values, onChange, allowCustom, customPlaceholder, exclude = [], error }) => {
  const [custom, setCustom] = useState('');
  // Updater functions so quick successive clicks never work from a stale selection
  const toggle = (v) => onChange((prev) => (prev.includes(v) ? prev.filter((x) => x !== v) : [...prev, v]));
  const extras = values.filter((v) => !options.includes(v));
  const addCustom = () => {
    const v = custom.trim();
    if (v) onChange((prev) => (prev.some((x) => x.toLowerCase() === v.toLowerCase()) ? prev : [...prev, v]));
    setCustom('');
  };
  return (
    <div id={id}>
      <div className="flex flex-wrap gap-2">
        {options.filter((o) => !exclude.includes(o)).map((option) => {
          const selected = values.includes(option);
          return (
            <button
              key={option}
              type="button"
              aria-pressed={selected}
              onClick={() => toggle(option)}
              className={`px-3 py-1.5 rounded-full text-sm border transition-colors ${
                selected ? 'bg-orange-100 text-orange-800 border-orange-300' : 'bg-white text-gray-700 border-gray-300 hover:border-orange-300'
              }`}
            >
              {option}
            </button>
          );
        })}
        {extras.map((v) => (
          <span key={v} className="inline-flex items-center px-3 py-1.5 rounded-full text-sm bg-orange-100 text-orange-800 border border-orange-300">
            {v}
            <button type="button" onClick={() => toggle(v)} className="ml-2 text-orange-600 hover:text-orange-800" aria-label={`Remove ${v}`}>
              <X className="w-3.5 h-3.5" />
            </button>
          </span>
        ))}
      </div>
      {allowCustom && (
        <div className="flex gap-2 mt-3">
          <input
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addCustom(); } }}
            placeholder={customPlaceholder}
            maxLength={80}
            aria-label={customPlaceholder}
            className={`flex-1 ${inputClass(false)}`}
          />
          <button type="button" onClick={addCustom} className="inline-flex items-center px-4 py-2 bg-orange-600 text-white rounded-lg hover:bg-orange-700">
            <Plus className="w-4 h-4 mr-1" />
            Add
          </button>
        </div>
      )}
      <ErrorText>{error}</ErrorText>
    </div>
  );
};

const LockedValue = ({ label, value }) => (
  <div>
    <span className="block text-sm font-medium text-gray-700 mb-2">{label}</span>
    <div className="flex items-center px-4 py-3 border border-gray-200 rounded-lg bg-gray-50 text-gray-700">
      <Lock className="w-4 h-4 mr-2 text-gray-400" />
      {value || 'Not provided'}
    </div>
    <p className="text-sm text-gray-500 mt-1">To change this, please contact Sanyuth support from the Help Center.</p>
  </div>
);

const ShopPhotos = ({ values, onChange }) => {
  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState(null);
  const inputRef = useRef(null);
  const add = async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    setMessage(null);
    const room = 6 - values.length;
    if (files.length > room) setMessage('You can add up to 6 shop photos.');
    setUploading(true);
    const added = [];
    for (const file of files.slice(0, room)) {
      const problem = checkImageFile(file);
      if (problem) { setMessage(problem); continue; }
      try {
        added.push(await uploadImage(file));
      } catch (err) {
        setMessage(getErrorMessage(err, 'Could not upload a photo. Please try again.'));
      }
    }
    if (added.length) onChange((prev) => [...prev, ...added].slice(0, 6));
    setUploading(false);
  };
  return (
    <div>
      <div className="grid grid-cols-3 sm:grid-cols-4 gap-3">
        {values.map((url) => (
          <div key={url} className="relative rounded-lg overflow-hidden border border-gray-200 aspect-square">
            <img src={assetUrl(url)} alt="Shop" className="w-full h-full object-cover" />
            <button
              type="button"
              onClick={() => onChange((prev) => prev.filter((v) => v !== url))}
              className="absolute top-1 right-1 bg-white/90 text-gray-700 rounded-full p-1 hover:bg-white"
              aria-label="Remove shop photo"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
        {values.length < 6 && (
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={uploading}
            className="aspect-square border-2 border-dashed border-gray-300 rounded-lg flex flex-col items-center justify-center text-gray-500 hover:border-orange-500"
          >
            {uploading ? <Loader2 className="w-6 h-6 animate-spin text-orange-500" /> : <Upload className="w-6 h-6" />}
            <span className="text-xs mt-1">Add photo</span>
          </button>
        )}
      </div>
      <input ref={inputRef} type="file" multiple accept="image/jpeg,image/png,.jpg,.jpeg,.png" className="hidden" onChange={add} />
      {message && <p className="text-sm text-red-600 mt-1" role="alert">{message}</p>}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Sections. editMode = editing a created profile (locked fields are read-only).
// ---------------------------------------------------------------------------

export const PersonalSection = ({ form, set, errors, account, editMode }) => (
  <div className="space-y-6">
    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
      {[['Full Name', account?.name], ['Email Address', account?.email], ['Phone Number', account?.phone]].map(([label, value]) => (
        <div key={label}>
          <span className="block text-sm font-medium text-gray-700 mb-2">{label}</span>
          <input value={value || 'Not provided'} disabled aria-label={label} className="w-full px-4 py-3 border border-gray-200 rounded-lg bg-gray-50 text-gray-700" />
        </div>
      ))}
    </div>

    <Field id="profile-photo" label="Profile Photo" required error={null}>
      <ProfilePhotoPicker value={form.profile_photo_url} onChange={(url) => set('profile_photo_url', url)} error={errors.profile_photo_url} />
    </Field>

    {editMode && form.worker_type ? (
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <LockedValue label="Worker Type" value={workerTypeLabel(form.worker_type)} />
        {form.worker_type === 'shop_based' && <LockedValue label="Worker Designation" value={designationLabel(form.worker_designation)} />}
      </div>
    ) : (
      <>
        <div>
          <Label required>Worker Type</Label>
          <OptionCards
            label="Worker Type"
            options={WORKER_TYPES}
            value={form.worker_type}
            onChange={(v) => {
              set('worker_type', v);
              if (v === 'freelancer') set('service_mode', form.service_mode && form.service_mode !== 'customer_location' ? '' : form.service_mode);
            }}
          />
          <ErrorText>{errors.worker_type}</ErrorText>
        </div>
        {form.worker_type === 'shop_based' && (
          <fieldset>
            <legend className="block text-sm font-medium text-gray-700 mb-2">Worker Designation *</legend>
            <div className="flex flex-wrap gap-6">
              {DESIGNATIONS.map((d) => (
                <label key={d.value} className="flex items-center text-gray-700 cursor-pointer">
                  <input
                    type="radio"
                    name="worker_designation"
                    value={d.value}
                    checked={form.worker_designation === d.value}
                    onChange={() => set('worker_designation', d.value)}
                    className="mr-2 w-4 h-4 accent-orange-600"
                  />
                  {d.label}
                </label>
              ))}
            </div>
            <ErrorText>{errors.worker_designation}</ErrorText>
          </fieldset>
        )}
      </>
    )}

    <Field id="about-me" label="About Me" error={errors.about_me}>
      <textarea
        id="about-me"
        rows={3}
        maxLength={1000}
        value={form.about_me}
        onChange={(e) => set('about_me', e.target.value)}
        placeholder="Tell customers about your work and experience"
        className={inputClass(errors.about_me)}
      />
    </Field>

    <Field id="languages" label="Languages Known" error={errors.languages_known}>
      <ChipSelect id="languages" options={LANGUAGE_OPTIONS} values={form.languages_known} onChange={(v) => set('languages_known', v)} allowCustom customPlaceholder="Add another language" />
    </Field>
  </div>
);

export const SkillsSection = ({ form, set, errors }) => (
  <div className="space-y-6">
    <Field id="primary-skill" label="Primary Skill" required error={errors.primary_skill}>
      <select
        id="primary-skill"
        value={form.primary_skill}
        onChange={(e) => {
          const skill = e.target.value;
          set('primary_skill', skill);
          set('additional_skills', (prev) => prev.filter((s) => s !== skill));
        }}
        className={`${inputClass(errors.primary_skill)} bg-white`}
      >
        <option value="">Select your main skill</option>
        {SKILL_OPTIONS.map((s) => <option key={s} value={s}>{s}</option>)}
      </select>
    </Field>

    <Field id="additional-skills" label="Additional Skills" required hint="Select at least one. You can also add your own." error={null}>
      <ChipSelect
        id="additional-skills"
        options={SKILL_OPTIONS}
        exclude={[form.primary_skill]}
        values={form.additional_skills}
        onChange={(v) => set('additional_skills', v)}
        allowCustom
        customPlaceholder="Add another skill"
        error={errors.additional_skills}
      />
    </Field>

    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      <Field id="experience" label="Years of Experience" required error={errors.experience_years}>
        <TextInput id="experience" type="number" min="0" max="80" inputMode="numeric" value={form.experience_years} onChange={(v) => set('experience_years', v)} error={errors.experience_years} placeholder="e.g. 5" />
      </Field>
    </div>

    <div>
      <Label>Skill Level</Label>
      <OptionCards label="Skill Level" options={SKILL_LEVELS} value={form.skill_level} onChange={(v) => set('skill_level', form.skill_level === v ? '' : v)} columns="sm:grid-cols-3" />
    </div>
  </div>
);

export const LocationSection = ({ form, set, errors }) => {
  const freelancer = form.worker_type !== 'shop_based';
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Field id="city" label="City" required error={errors.city}>
          <TextInput id="city" value={form.city} onChange={(v) => set('city', v)} error={errors.city} placeholder="e.g. Hyderabad" maxLength={120} />
        </Field>
        <Field id="state" label="State" required error={errors.state}>
          <StateSelect id="state" value={form.state} onChange={(v) => set('state', v)} error={errors.state} />
        </Field>
        <Field id="pin-code" label="PIN Code" required error={errors.pin_code}>
          <TextInput id="pin-code" inputMode="numeric" maxLength={6} value={form.pin_code} onChange={(v) => set('pin_code', v.replace(/\D/g, '').slice(0, 6))} error={errors.pin_code} placeholder="6-digit PIN code" />
        </Field>
        <Field id="radius" label="Service Radius (km)" required error={errors.service_radius_km}>
          <TextInput id="radius" type="number" min="1" max="200" inputMode="numeric" value={form.service_radius_km} onChange={(v) => set('service_radius_km', v)} error={errors.service_radius_km} placeholder="How far you travel, e.g. 10" />
        </Field>
      </div>

      <div>
        <Label required>Service Mode</Label>
        <OptionCards
          label="Service Mode"
          options={SERVICE_MODES}
          value={form.service_mode}
          onChange={(v) => set('service_mode', v)}
          disabledValues={freelancer ? ['my_shop', 'both'] : []}
          columns="md:grid-cols-3"
        />
        {freelancer && !errors.service_mode && <p className="text-sm text-gray-500 mt-1">My Shop and Both are for shop-based workers.</p>}
        <ErrorText>{errors.service_mode}</ErrorText>
      </div>

      <Field id="service-areas" label="Preferred Service Areas" error={errors.preferred_service_areas}>
        <ChipSelect id="service-areas" options={[]} values={form.preferred_service_areas} onChange={(v) => set('preferred_service_areas', v)} allowCustom customPlaceholder="Add an area, e.g. Ameerpet" />
      </Field>

      <Field id="service-landmark" label="Detailed Service Location / Landmark" error={errors.service_landmark}>
        <TextInput id="service-landmark" value={form.service_landmark} onChange={(v) => set('service_landmark', v)} error={errors.service_landmark} placeholder="e.g. Near Ameerpet Metro Station" maxLength={120} />
      </Field>
    </div>
  );
};

export const ShopSection = ({ form, set, errors, editMode }) => {
  const suggestions = [...new Set((form.shop_work_types || []).flatMap((t) => SERVICE_SUGGESTIONS[t] || []))];
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {editMode && form.shop_name ? (
          <LockedValue label="Shop / Business Name" value={form.shop_name} />
        ) : (
          <Field id="shop-name" label="Shop / Business Name" required error={errors.shop_name}>
            <TextInput id="shop-name" value={form.shop_name} onChange={(v) => set('shop_name', v)} error={errors.shop_name} placeholder="e.g. Sai Plumbing Works" maxLength={120} />
          </Field>
        )}
        <div>
          <span className="block text-sm font-medium text-gray-700 mb-2">Worker Designation</span>
          <div className="px-4 py-3 border border-gray-200 rounded-lg bg-gray-50 text-gray-700">
            {designationLabel(form.worker_designation) || 'Not selected'}
          </div>
          {!editMode && <p className="text-sm text-gray-500 mt-1">Chosen in Personal Information.</p>}
        </div>
      </div>

      <Field id="work-types" label="Type of Work" required hint="The general kind of work your shop does." error={null}>
        <ChipSelect id="work-types" options={[...SKILL_OPTIONS, OTHER_WORK_TYPE]} values={form.shop_work_types} onChange={(v) => set('shop_work_types', v)} error={errors.shop_work_types} />
      </Field>
      {(form.shop_work_types || []).includes(OTHER_WORK_TYPE) && (
        <Field id="work-type-other" label="Other Type of Work" required error={errors.shop_work_type_other}>
          <TextInput id="work-type-other" value={form.shop_work_type_other} onChange={(v) => set('shop_work_type_other', v)} error={errors.shop_work_type_other} placeholder="Describe the type of work" maxLength={120} />
        </Field>
      )}

      <Field id="shop-services" label="Services Offered" required hint="The specific services your shop provides." error={null}>
        <ChipSelect
          id="shop-services"
          options={suggestions}
          values={form.shop_services}
          onChange={(v) => set('shop_services', v)}
          allowCustom
          customPlaceholder="Add a service, e.g. Geyser installation"
          error={errors.shop_services}
        />
      </Field>

      <Field id="shop-address" label="Shop Address" required error={errors.shop_address}>
        <textarea id="shop-address" rows={2} maxLength={300} value={form.shop_address} onChange={(e) => set('shop_address', e.target.value)} placeholder="Shop number, street and area" className={inputClass(errors.shop_address)} />
      </Field>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Field id="shop-landmark" label="Shop Landmark" error={errors.shop_landmark}>
          <TextInput id="shop-landmark" value={form.shop_landmark} onChange={(v) => set('shop_landmark', v)} error={errors.shop_landmark} placeholder="e.g. Opposite City Bank" maxLength={120} />
        </Field>
        <Field id="shop-city" label="Shop City" required error={errors.shop_city}>
          <TextInput id="shop-city" value={form.shop_city} onChange={(v) => set('shop_city', v)} error={errors.shop_city} maxLength={120} />
        </Field>
        <Field id="shop-state" label="Shop State" required error={errors.shop_state}>
          <StateSelect id="shop-state" value={form.shop_state} onChange={(v) => set('shop_state', v)} error={errors.shop_state} />
        </Field>
        <Field id="shop-pin" label="Shop PIN Code" required error={errors.shop_pin_code}>
          <TextInput id="shop-pin" inputMode="numeric" maxLength={6} value={form.shop_pin_code} onChange={(v) => set('shop_pin_code', v.replace(/\D/g, '').slice(0, 6))} error={errors.shop_pin_code} placeholder="6-digit PIN code" />
        </Field>
        <Field id="shop-open" label="Opening Time" required error={errors.shop_opening_time}>
          <TimePickerField id="shop-open" label="Opening Time" value={form.shop_opening_time} onChange={(v) => set('shop_opening_time', v)} className={inputClass(errors.shop_opening_time)} />
        </Field>
        <Field id="shop-close" label="Closing Time" required error={errors.shop_closing_time}>
          <TimePickerField id="shop-close" label="Closing Time" value={form.shop_closing_time} onChange={(v) => set('shop_closing_time', v)} className={inputClass(errors.shop_closing_time)} />
        </Field>
      </div>

      <Field id="shop-description" label="Additional Business Description" error={errors.shop_description}>
        <textarea id="shop-description" rows={3} maxLength={1000} value={form.shop_description} onChange={(e) => set('shop_description', e.target.value)} className={inputClass(errors.shop_description)} />
      </Field>

      <div>
        <Label>Shop Photos</Label>
        <ShopPhotos values={form.shop_photos} onChange={(v) => set('shop_photos', v)} />
      </div>
    </div>
  );
};

export const WorkingSection = ({ form, set, errors }) => (
  <div className="space-y-6">
    <Field id="working-days" label="Working Days" error={null}>
      <div className="flex flex-wrap gap-2" id="working-days">
        {WEEK_DAYS.map((d) => {
          const selected = form.working_days.includes(d.value);
          return (
            <button
              key={d.value}
              type="button"
              aria-pressed={selected}
              onClick={() => set('working_days', (prev) => (prev.includes(d.value) ? prev.filter((x) => x !== d.value) : [...prev, d.value]))}
              className={`w-14 py-2 rounded-lg text-sm border transition-colors ${
                selected ? 'bg-orange-100 text-orange-800 border-orange-300' : 'bg-white text-gray-700 border-gray-300 hover:border-orange-300'
              }`}
            >
              {d.label}
            </button>
          );
        })}
      </div>
    </Field>
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      <Field id="hours-start" label="Working Hours From" error={errors.working_hours_start}>
        <TimePickerField id="hours-start" label="Working Hours From" value={form.working_hours_start} onChange={(v) => set('working_hours_start', v)} className={inputClass(errors.working_hours_start)} clearable />
      </Field>
      <Field id="hours-end" label="Working Hours To" error={errors.working_hours_end}>
        <TimePickerField id="hours-end" label="Working Hours To" value={form.working_hours_end} onChange={(v) => set('working_hours_end', v)} className={inputClass(errors.working_hours_end)} clearable />
      </Field>
      <Field id="starting-price" label="Starting Price (₹)" error={errors.starting_price}>
        <TextInput id="starting-price" type="number" min="0" inputMode="decimal" value={form.starting_price} onChange={(v) => set('starting_price', v)} error={errors.starting_price} placeholder="e.g. 300" />
      </Field>
    </div>
    <Field id="service-description" label="Additional Service Description" error={errors.service_description}>
      <textarea id="service-description" rows={3} maxLength={1000} value={form.service_description} onChange={(e) => set('service_description', e.target.value)} placeholder="Anything else customers should know about your services" className={inputClass(errors.service_description)} />
    </Field>
  </div>
);

export const SECTION_COMPONENTS = {
  personal: PersonalSection,
  skills: SkillsSection,
  location: LocationSection,
  shop: ShopSection,
  working: WorkingSection
};

// ---------------------------------------------------------------------------
// Read-only summaries (Review Profile page and the Profile page)
// ---------------------------------------------------------------------------

const list = (values) => (values?.length ? values.join(', ') : null);

export const summaryRows = (section, form, account) => {
  switch (section) {
    case 'personal':
      return [
        ['Full Name', account?.name], ['Email', account?.email], ['Phone Number', account?.phone],
        ['Worker Type', workerTypeLabel(form.worker_type)],
        ...(form.worker_type === 'shop_based' ? [['Worker Designation', designationLabel(form.worker_designation)]] : []),
        ['About Me', form.about_me], ['Languages Known', list(form.languages_known)]
      ];
    case 'skills':
      return [
        ['Primary Skill', form.primary_skill], ['Additional Skills', list(form.additional_skills)],
        ['Years of Experience', form.experience_years !== '' ? `${form.experience_years} ${Number(form.experience_years) === 1 ? 'year' : 'years'}` : null],
        ['Skill Level', skillLevelLabel(form.skill_level)]
      ];
    case 'location':
      return [
        ['City', form.city], ['State', form.state], ['PIN Code', form.pin_code],
        ['Service Radius', form.service_radius_km !== '' ? `${form.service_radius_km} km` : null],
        ['Service Mode', serviceModeLabel(form.service_mode)],
        ['Preferred Service Areas', list(form.preferred_service_areas)],
        ['Detailed Location / Landmark', form.service_landmark]
      ];
    case 'shop':
      return [
        ['Shop / Business Name', form.shop_name], ['Worker Designation', designationLabel(form.worker_designation)],
        ['Type of Work', list((form.shop_work_types || []).map((t) => (t === OTHER_WORK_TYPE && form.shop_work_type_other ? `Other: ${form.shop_work_type_other}` : t)))],
        ['Services Offered', list(form.shop_services)], ['Shop Address', form.shop_address], ['Shop Landmark', form.shop_landmark],
        ['Shop City', form.shop_city], ['Shop State', form.shop_state], ['Shop PIN Code', form.shop_pin_code],
        ['Opening Time', formatTime12(form.shop_opening_time)], ['Closing Time', formatTime12(form.shop_closing_time)],
        ['Additional Business Description', form.shop_description]
      ];
    case 'working':
      return [
        ['Working Days', daysLabel(form.working_days)],
        ['Working Hours', form.working_hours_start && form.working_hours_end ? `${formatTime12(form.working_hours_start)} – ${formatTime12(form.working_hours_end)}` : null],
        ['Starting Price', form.starting_price !== '' ? `₹${Number(form.starting_price).toLocaleString('en-IN')}` : null],
        ['Additional Service Description', form.service_description]
      ];
    default:
      return [];
  }
};

export const SectionSummary = ({ section, form, account, onEdit, editLabel = 'Edit' }) => (
  <div className="bg-white rounded-xl shadow-sm border p-6" data-testid={`summary-${section}`}>
    <div className="flex items-center justify-between mb-4 gap-3">
      <h3 className="text-lg font-semibold text-gray-900">{SECTION_TITLES[section]}</h3>
      {onEdit && (
        <button type="button" onClick={onEdit} className="inline-flex items-center px-3 py-1.5 border border-gray-300 text-gray-700 rounded-lg text-sm hover:bg-gray-50">
          <Edit className="w-4 h-4 mr-1.5" />
          {editLabel}
        </button>
      )}
    </div>
    {section === 'personal' && (
      <div className="mb-4">
        {form.profile_photo_url ? (
          <img src={assetUrl(form.profile_photo_url)} alt="Profile" className="w-20 h-20 rounded-full object-cover border-2 border-orange-200" />
        ) : (
          <p className="text-sm text-gray-400">No profile photo</p>
        )}
      </div>
    )}
    <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3">
      {summaryRows(section, form, account).map(([label, value]) => (
        <div key={label}>
          <dt className="text-sm text-gray-500">{label}</dt>
          <dd className={`text-sm break-words ${value ? 'text-gray-900' : 'text-gray-400'}`}>{value || 'Not provided'}</dd>
        </div>
      ))}
    </dl>
    {section === 'shop' && form.shop_photos?.length > 0 && (
      <div className="mt-4">
        <dt className="text-sm text-gray-500 mb-2">Shop Photos</dt>
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
          {form.shop_photos.map((url) => <img key={url} src={assetUrl(url)} alt="Shop" className="w-full aspect-square object-cover rounded-lg border" />)}
        </div>
      </div>
    )}
  </div>
);
