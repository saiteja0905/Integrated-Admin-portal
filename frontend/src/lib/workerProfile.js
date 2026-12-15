// Worker Profile Setup: options, labels, payload mapping and section validation.
// Rules mirror backend/worker_profile_routes.py (the server re-checks everything).

// Sanyuth's service categories (the skills used for job matching and job posting)
export const SKILL_OPTIONS = [
  'Plumbing',
  'Electrical',
  'Carpentry',
  'Painting',
  'Cleaning',
  'Repair',
  'Construction',
  'Moving & Loading',
  'Daily Wage Labour'
];

export const OTHER_WORK_TYPE = 'Other';

// Suggested specific services for each type of work (workers can add their own)
export const SERVICE_SUGGESTIONS = {
  Plumbing: ['Tap and leak repair', 'Pipe fitting', 'Bathroom fittings', 'Water tank installation'],
  Electrical: ['House wiring', 'Fan and light installation', 'Switchboard repair', 'Inverter installation'],
  Carpentry: ['Furniture repair', 'Door and window fitting', 'Custom furniture', 'Modular kitchen work'],
  Painting: ['Interior painting', 'Exterior painting', 'Waterproofing', 'Wood polishing'],
  Cleaning: ['Home deep cleaning', 'Bathroom cleaning', 'Sofa cleaning', 'Water tank cleaning'],
  Repair: ['Appliance repair', 'AC repair', 'Washing machine repair', 'Refrigerator repair'],
  Construction: ['Masonry work', 'Tiling', 'Plastering', 'Renovation'],
  'Moving & Loading': ['House shifting', 'Loading and unloading', 'Packing'],
  'Daily Wage Labour': ['Helper work', 'Site labour']
};

export const LANGUAGE_OPTIONS = ['English', 'Hindi', 'Telugu', 'Tamil', 'Kannada', 'Malayalam', 'Marathi', 'Bengali'];

export const INDIAN_STATES = [
  'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Goa', 'Gujarat', 'Haryana',
  'Himachal Pradesh', 'Jharkhand', 'Karnataka', 'Kerala', 'Madhya Pradesh', 'Maharashtra', 'Manipur',
  'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana',
  'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal', 'Andaman and Nicobar Islands', 'Chandigarh',
  'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Jammu and Kashmir', 'Ladakh', 'Lakshadweep', 'Puducherry'
];

export const WORKER_TYPES = [
  { value: 'freelancer', label: 'Freelancer', desc: 'You work independently and visit customers' },
  { value: 'shop_based', label: 'Shop-Based Worker', desc: 'You own or work at a shop' }
];

export const DESIGNATIONS = [
  { value: 'shop_owner', label: 'Shop Owner' },
  { value: 'employee', label: 'Employee' }
];

export const SKILL_LEVELS = [
  { value: 'beginner', label: 'Beginner' },
  { value: 'intermediate', label: 'Intermediate' },
  { value: 'expert', label: 'Expert' }
];

export const SERVICE_MODES = [
  { value: 'customer_location', label: 'Customer Location', desc: "You go to the customer's place" },
  { value: 'my_shop', label: 'My Shop', desc: 'Customers come to your shop' },
  { value: 'both', label: 'Both', desc: 'Either at the customer location or your shop' }
];

export const WEEK_DAYS = [
  { value: 'mon', label: 'Mon' }, { value: 'tue', label: 'Tue' }, { value: 'wed', label: 'Wed' },
  { value: 'thu', label: 'Thu' }, { value: 'fri', label: 'Fri' }, { value: 'sat', label: 'Sat' },
  { value: 'sun', label: 'Sun' }
];

const labelOf = (options, value) => options.find((o) => o.value === value)?.label || '';
export const workerTypeLabel = (v) => labelOf(WORKER_TYPES, v);
export const designationLabel = (v) => labelOf(DESIGNATIONS, v);
export const skillLevelLabel = (v) => labelOf(SKILL_LEVELS, v);
export const serviceModeLabel = (v) => labelOf(SERVICE_MODES, v);
export const daysLabel = (days) => WEEK_DAYS.filter((d) => days?.includes(d.value)).map((d) => d.label).join(', ');

export const formatTime12 = (value) => {
  if (!value) return '';
  const [h, m] = value.split(':').map(Number);
  const suffix = h >= 12 ? 'PM' : 'AM';
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${suffix}`;
};

// Fields per section (used for partial saves when editing one section)
export const SECTION_FIELDS = {
  personal: ['profile_photo_url', 'worker_type', 'worker_designation', 'about_me', 'languages_known'],
  skills: ['primary_skill', 'additional_skills', 'experience_years', 'skill_level'],
  location: ['city', 'state', 'pin_code', 'service_radius_km', 'service_mode', 'preferred_service_areas', 'service_landmark'],
  shop: [
    'shop_name', 'shop_work_types', 'shop_work_type_other', 'shop_address', 'shop_landmark', 'shop_city',
    'shop_state', 'shop_pin_code', 'shop_services', 'shop_opening_time', 'shop_closing_time',
    'shop_description', 'shop_photos'
  ],
  working: ['working_days', 'working_hours_start', 'working_hours_end', 'starting_price', 'service_description']
};

export const SECTION_TITLES = {
  personal: 'Personal Information',
  skills: 'Skills & Experience',
  location: 'Location & Services',
  shop: 'Shop Information',
  working: 'Working Information'
};

// The five wizard steps, in order (Shop Information is skipped for freelancers)
export const WIZARD_STEPS = ['personal', 'skills', 'location', 'shop', 'working'];

// Step numbers stored with saved progress
export const STEP_IDS = { personal: 1, skills: 2, location: 3, shop: 4, working: 5, review: 6 };

const LIST_FIELDS = new Set([
  'languages_known', 'additional_skills', 'preferred_service_areas', 'shop_work_types', 'shop_services',
  'shop_photos', 'working_days'
]);
const NUMBER_FIELDS = new Set(['experience_years', 'service_radius_km', 'starting_price']);

// API profile -> form values (values not entered yet are blank)
export const profileToForm = (profile) => {
  const form = {};
  Object.values(SECTION_FIELDS).flat().forEach((field) => {
    const value = profile?.[field];
    if (LIST_FIELDS.has(field)) form[field] = Array.isArray(value) ? value : [];
    else if (NUMBER_FIELDS.has(field)) form[field] = value === null || value === undefined ? '' : String(value);
    else form[field] = value || '';
  });
  return form;
};

// Form values -> API payload for the given fields
export const formToPayload = (form, fields) => {
  const payload = {};
  fields.forEach((field) => {
    const value = form[field];
    if (LIST_FIELDS.has(field)) payload[field] = value || [];
    else if (NUMBER_FIELDS.has(field)) payload[field] = value === '' || value === null ? null : Number(value);
    else payload[field] = typeof value === 'string' ? (value.trim() || null) : (value ?? null);
  });
  return payload;
};

const PIN_RE = /^[1-9][0-9]{5}$/;
const blank = (v) => v === undefined || v === null || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && v.length === 0);

export const validateSection = (section, form) => {
  const e = {};
  const shopBased = form.worker_type === 'shop_based';
  if (section === 'personal') {
    if (blank(form.profile_photo_url)) e.profile_photo_url = 'Add a profile photo';
    if (blank(form.worker_type)) e.worker_type = 'Choose your worker type';
    if (shopBased && blank(form.worker_designation)) e.worker_designation = 'Choose Shop Owner or Employee';
  }
  if (section === 'skills') {
    if (blank(form.primary_skill)) e.primary_skill = 'Choose your primary skill';
    const extra = (form.additional_skills || []).filter((s) => s.toLowerCase() !== (form.primary_skill || '').toLowerCase());
    if (!extra.length) e.additional_skills = 'Choose at least one additional skill';
    if (blank(form.experience_years)) e.experience_years = 'Enter your years of experience';
    else if (!/^\d+$/.test(String(form.experience_years)) || Number(form.experience_years) > 80) e.experience_years = 'Enter a whole number from 0 to 80';
  }
  if (section === 'location') {
    if (blank(form.city)) e.city = 'Enter your city';
    if (blank(form.state)) e.state = 'Choose your state';
    if (blank(form.pin_code)) e.pin_code = 'Enter your PIN code';
    else if (!PIN_RE.test(form.pin_code)) e.pin_code = 'Enter a valid 6-digit PIN code';
    const radius = Number(form.service_radius_km);
    if (blank(form.service_radius_km)) e.service_radius_km = 'Enter your service radius';
    else if (!Number.isInteger(radius) || radius < 1 || radius > 200) e.service_radius_km = 'Enter a radius from 1 to 200 km';
    if (blank(form.service_mode)) e.service_mode = 'Choose where you provide services';
    else if (!shopBased && form.service_mode !== 'customer_location') e.service_mode = "Freelancers provide services at the customer's location";
  }
  if (section === 'shop' && shopBased) {
    if (blank(form.shop_name)) e.shop_name = 'Enter your shop / business name';
    if (blank(form.shop_work_types)) e.shop_work_types = 'Choose the type of work your shop does';
    if ((form.shop_work_types || []).includes(OTHER_WORK_TYPE) && blank(form.shop_work_type_other)) e.shop_work_type_other = 'Describe the other type of work';
    if (blank(form.shop_address)) e.shop_address = 'Enter the shop address';
    if (blank(form.shop_city)) e.shop_city = 'Enter the shop city';
    if (blank(form.shop_state)) e.shop_state = 'Choose the shop state';
    if (blank(form.shop_pin_code)) e.shop_pin_code = 'Enter the shop PIN code';
    else if (!PIN_RE.test(form.shop_pin_code)) e.shop_pin_code = 'Enter a valid 6-digit PIN code';
    if (blank(form.shop_services)) e.shop_services = 'Add at least one service your shop offers';
    if (blank(form.shop_opening_time)) e.shop_opening_time = 'Enter the opening time';
    if (blank(form.shop_closing_time)) e.shop_closing_time = 'Enter the closing time';
    else if (form.shop_opening_time === form.shop_closing_time) e.shop_closing_time = 'Closing time must be different from opening time';
  }
  if (section === 'working') {
    if (blank(form.working_hours_start) !== blank(form.working_hours_end)) e.working_hours_end = 'Enter both start and end times, or leave both empty';
    if (!blank(form.starting_price) && (Number.isNaN(Number(form.starting_price)) || Number(form.starting_price) < 0)) e.starting_price = 'Enter a valid amount';
  }
  return e;
};

export const sectionsFor = (workerType) =>
  ['personal', 'skills', 'location', ...(workerType === 'shop_based' ? ['shop'] : []), 'working'];
