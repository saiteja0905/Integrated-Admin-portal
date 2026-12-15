import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import axios from 'axios';
import { toast } from 'sonner';
import { Check, CheckCircle, Loader2, LogOut, Save } from 'lucide-react';
import { API, getErrorMessage } from '../lib/api';
import {
  SECTION_FIELDS, SECTION_TITLES, STEP_IDS, WIZARD_STEPS, formToPayload, profileToForm, sectionsFor, validateSection
} from '../lib/workerProfile';
import { SECTION_COMPONENTS, SectionSummary } from './WorkerProfileSections';
import { SanyuthLogo } from './SanyuthLogo';

export const WORKER_SETUP_PATH = '/worker-profile-setup';
const REVIEW_PATH = `${WORKER_SETUP_PATH}/review`;

const ALL_FIELDS = Object.values(SECTION_FIELDS).flat();
const STEP_KEYS = Object.fromEntries(Object.entries(STEP_IDS).map(([key, id]) => [id, key]));
const FIELD_SECTION = Object.fromEntries(
  Object.entries(SECTION_FIELDS).flatMap(([section, fields]) => fields.map((f) => [f, section]))
);
const scrollToTop = () => window.scrollTo({ top: 0 });

// Five named steps; Shop Information shows as skipped for freelancers
const StepIndicator = ({ current, workerType, reviewing }) => {
  const currentIndex = WIZARD_STEPS.indexOf(current);
  return (
    <ol className="flex items-start mt-6" aria-label="Profile setup progress">
      {WIZARD_STEPS.map((step, i) => {
        const skipped = step === 'shop' && workerType === 'freelancer';
        const done = reviewing || (i < currentIndex && !skipped);
        const active = !reviewing && i === currentIndex;
        return (
          <li key={step} className="flex-1 flex flex-col items-center text-center min-w-0" aria-current={active ? 'step' : undefined}>
            <div className="flex items-center w-full">
              <div className={`flex-1 h-0.5 ${i === 0 ? 'invisible' : done || active ? 'bg-orange-500' : 'bg-gray-200'}`} />
              <span
                className={`w-8 h-8 rounded-full flex items-center justify-center text-sm font-semibold flex-shrink-0 ${
                  skipped && !reviewing
                    ? 'border-2 border-dashed border-gray-300 text-gray-400 bg-white'
                    : done
                      ? 'bg-orange-500 text-white'
                      : active
                        ? 'bg-orange-50 border-2 border-orange-500 text-orange-600'
                        : 'bg-gray-100 text-gray-500'
                }`}
              >
                {done && !skipped ? <Check className="w-4 h-4" /> : i + 1}
              </span>
              <div className={`flex-1 h-0.5 ${i === WIZARD_STEPS.length - 1 ? 'invisible' : done ? 'bg-orange-500' : 'bg-gray-200'}`} />
            </div>
            <span className={`hidden sm:block text-xs mt-2 px-1 ${active ? 'text-orange-600 font-semibold' : 'text-gray-500'}`}>
              {SECTION_TITLES[step]}
              {skipped && <span className="block text-gray-400">Skipped for freelancers</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
};

export const WorkerProfileSetup = ({ onCompleted, onLogout }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const reviewing = location.pathname === REVIEW_PATH;
  const [account, setAccount] = useState(null);
  const [form, setForm] = useState(null);
  const [step, setStep] = useState('personal');
  const [errors, setErrors] = useState({});
  const [returnToReview, setReturnToReview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [creating, setCreating] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const creatingRef = useRef(false);

  // useNavigate changes identity on every URL change; the saved progress must load only once
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  const load = useCallback(async () => {
    const navigate = navigateRef.current;
    setLoadError(false);
    try {
      const { data } = await axios.get(`${API}/workers/profile/setup`);
      if (data.setup_completed) {
        navigate('/dashboard', { replace: true });
        return;
      }
      setAccount(data.account);
      const restored = profileToForm(data.profile);
      setForm(restored);
      const savedStep = STEP_KEYS[data.profile.profile_setup_step];
      if (savedStep === 'review') {
        navigate(REVIEW_PATH, { replace: true });
      } else {
        setStep(savedStep === 'shop' && restored.worker_type !== 'shop_based' ? 'working' : savedStep || 'personal');
      }
    } catch {
      setLoadError(true);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const steps = form ? sectionsFor(form.worker_type) : WIZARD_STEPS;
  const stepIndex = Math.max(steps.indexOf(step), 0);
  const isLastStep = stepIndex === steps.length - 1;

  const set = useCallback((field, value) => {
    setForm((prev) => ({ ...prev, [field]: typeof value === 'function' ? value(prev[field]) : value }));
    setErrors((prev) => (prev[field] ? { ...prev, [field]: null } : prev));
  }, []);

  const save = async (nextStepId, { quiet = false } = {}) => {
    setSaving(true);
    try {
      await axios.put(`${API}/workers/profile/details`, { ...formToPayload(form, ALL_FIELDS), profile_setup_step: nextStepId });
      return true;
    } catch (error) {
      if (!quiet) toast.error(getErrorMessage(error, 'Could not save your progress. Please try again.'));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const showStep = (nextStep) => {
    setErrors({});
    setStep(nextStep);
    if (reviewing) navigate(WORKER_SETUP_PATH);
    scrollToTop();
  };

  const openReview = () => {
    setErrors({});
    setReturnToReview(false);
    navigate(REVIEW_PATH);
    scrollToTop();
  };

  const next = async () => {
    const sectionErrors = validateSection(step, form);
    if (Object.keys(sectionErrors).length) {
      setErrors(sectionErrors);
      toast.error('Please fill in the required details to continue.');
      return;
    }
    if (returnToReview || isLastStep) {
      if (await save(STEP_IDS.review)) openReview();
      return;
    }
    const target = steps[stepIndex + 1];
    if (await save(STEP_IDS[target])) showStep(target);
  };

  const previous = async () => {
    const target = steps[stepIndex - 1];
    await save(STEP_IDS[target], { quiet: true });
    showStep(target);
  };

  const saveProgress = async () => {
    if (await save(STEP_IDS[step])) toast.success('Progress saved. You can continue any time.');
  };

  const skipWorking = async () => {
    if (await save(STEP_IDS.review)) openReview();
  };

  const editSection = (section) => {
    setReturnToReview(true);
    showStep(section);
  };

  const createProfile = async () => {
    if (creatingRef.current) return;
    for (const section of sectionsFor(form.worker_type)) {
      const sectionErrors = validateSection(section, form);
      if (Object.keys(sectionErrors).length) {
        setReturnToReview(true);
        showStep(section);
        setErrors(sectionErrors);
        toast.error(`Please complete ${SECTION_TITLES[section]}.`);
        return;
      }
    }
    creatingRef.current = true;
    setCreating(true);
    try {
      await axios.put(`${API}/workers/profile/details`, { ...formToPayload(form, ALL_FIELDS), profile_setup_step: STEP_IDS.review });
      await axios.post(`${API}/workers/profile/setup/complete`);
      await onCompleted?.();
      toast.success('Your worker profile has been created!');
      navigate('/dashboard', { replace: true });
    } catch (error) {
      const detail = error?.response?.data?.detail;
      if (error?.response?.status === 422 && Array.isArray(detail) && detail[0]?.section) {
        const fieldErrors = Object.fromEntries(detail.map((d) => [d.loc[d.loc.length - 1], d.msg]));
        setReturnToReview(true);
        showStep(FIELD_SECTION[detail[0].loc[detail[0].loc.length - 1]] || 'personal');
        setErrors(fieldErrors);
      }
      toast.error(getErrorMessage(error, 'Could not create your profile. Please try again.'));
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  };

  const SectionForm = SECTION_COMPONENTS[step];

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Standalone top bar: the dashboard opens only after the profile is created */}
      <header className="bg-white shadow-sm border-b border-orange-100">
        <div className="max-w-3xl mx-auto px-4 h-16 flex items-center justify-between">
          <div className="flex items-center min-w-0">
            <SanyuthLogo className="w-9 h-9 rounded-md mr-2" />
            <div className="min-w-0">
              <p className="text-xl font-bold text-orange-600 leading-tight">Sanyuth</p>
              <p className="text-xs text-gray-500 truncate">Worker Partner Portal</p>
            </div>
          </div>
          <button onClick={onLogout} className="flex items-center px-3 py-2 text-sm text-gray-600 rounded-md hover:bg-gray-100 hover:text-gray-900">
            <LogOut className="w-4 h-4 mr-2" />
            Log out
          </button>
        </div>
      </header>

      <div className="max-w-3xl mx-auto p-4">
        {loadError ? (
          <div className="bg-white rounded-xl shadow-sm p-8 text-center mt-6">
            <p className="text-gray-700 mb-4">We couldn't load your profile setup. Please check your connection.</p>
            <button onClick={load} className="px-6 py-3 bg-orange-600 text-white rounded-lg font-medium hover:bg-orange-700">Try Again</button>
          </div>
        ) : !form ? (
          <div className="flex justify-center p-12"><Loader2 className="w-8 h-8 text-orange-500 animate-spin" /></div>
        ) : (
          <>
            {/* Header with progress */}
            <div className="bg-white rounded-xl shadow-sm p-6 my-6">
              <div className="flex items-center justify-between mb-4 gap-3">
                <span className="text-sm font-medium text-orange-600">
                  {reviewing ? 'Review Profile' : SECTION_TITLES[step]}
                </span>
                {!reviewing && (
                  <span className="text-sm text-gray-500 whitespace-nowrap" data-testid="step-counter">
                    Step {WIZARD_STEPS.indexOf(step) + 1} of {WIZARD_STEPS.length}
                  </span>
                )}
              </div>
              <h1 className="text-2xl font-bold text-gray-900 mb-2">
                {reviewing ? 'Review Your Profile' : 'Complete Your Worker Profile'}
              </h1>
              <p className="text-gray-600">
                {reviewing
                  ? 'Check your details before creating your profile. Use Edit to change a section.'
                  : 'Your account is ready. Tell customers about your work to start finding jobs. Fields marked * are required.'}
              </p>
              <StepIndicator current={step} workerType={form.worker_type} reviewing={reviewing} />
            </div>

            {reviewing ? (
              <div className="space-y-6 mb-6">
                <div className="bg-orange-50 rounded-lg p-4 text-sm text-orange-800">
                  Worker type, designation and shop name can't be changed after the profile is created.
                </div>
                {sectionsFor(form.worker_type).map((section) => (
                  <SectionSummary key={section} section={section} form={form} account={account} onEdit={() => editSection(section)} />
                ))}
              </div>
            ) : (
              <div className="bg-white rounded-xl shadow-sm p-6 mb-6">
                <h2 className="text-lg font-semibold text-gray-900 mb-1">{SECTION_TITLES[step]}</h2>
                {step === 'working' && (
                  <p className="text-sm text-gray-600">This step is optional. You can skip it and add these details later from your Profile.</p>
                )}
                <div className="mt-4">
                  <SectionForm form={form} set={set} errors={errors} account={account} />
                </div>
              </div>
            )}

            {/* Navigation */}
            {reviewing ? (
              <div className="flex flex-col-reverse sm:flex-row sm:justify-between gap-3 mb-10">
                <button
                  type="button"
                  onClick={() => showStep(steps[steps.length - 1])}
                  disabled={creating}
                  className="px-6 py-3 rounded-lg font-medium bg-gray-200 text-gray-700 hover:bg-gray-300"
                >
                  Previous
                </button>
                <button
                  type="button"
                  onClick={createProfile}
                  disabled={creating}
                  className="inline-flex items-center justify-center px-8 py-3 bg-orange-600 text-white rounded-lg font-medium hover:bg-orange-700 disabled:opacity-50"
                >
                  {creating ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <CheckCircle className="w-4 h-4 mr-2" />}
                  {creating ? 'Creating Profile...' : 'Create Profile'}
                </button>
              </div>
            ) : (
              <div className="flex flex-col-reverse sm:flex-row sm:justify-between gap-3 mb-10">
                <button
                  type="button"
                  onClick={previous}
                  disabled={stepIndex === 0 || saving}
                  className={`px-6 py-3 rounded-lg font-medium ${
                    stepIndex === 0 ? 'bg-gray-200 text-gray-400 cursor-not-allowed' : 'bg-gray-200 text-gray-700 hover:bg-gray-300'
                  }`}
                >
                  Previous
                </button>
                <div className="flex flex-col-reverse sm:flex-row gap-3">
                  <button
                    type="button"
                    onClick={saveProgress}
                    disabled={saving}
                    className="inline-flex items-center justify-center px-6 py-3 border border-gray-300 text-gray-700 bg-white rounded-lg font-medium hover:bg-gray-50 disabled:opacity-50"
                  >
                    <Save className="w-4 h-4 mr-2" />
                    Save Progress
                  </button>
                  {step === 'working' && !returnToReview && (
                    <button
                      type="button"
                      onClick={skipWorking}
                      disabled={saving}
                      className="px-6 py-3 rounded-lg font-medium text-gray-700 hover:bg-gray-200 disabled:opacity-50"
                    >
                      Skip for now
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={next}
                    disabled={saving}
                    className="inline-flex items-center justify-center px-6 py-3 bg-orange-600 text-white rounded-lg font-medium hover:bg-orange-700 disabled:opacity-50"
                  >
                    {saving && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                    {returnToReview ? 'Save & Back to Review' : isLastStep ? 'Review Profile' : 'Next'}
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
