import React, { useState, useEffect, useRef, useCallback } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useNavigate, useParams, Link, useLocation } from 'react-router-dom';
import { AdminLogin } from './components/AdminLogin';
import { WorkerLogin } from './components/WorkerLogin';
import {
  AdminDashboard as AdminDashboardComponent,
  AdminUserManagement as AdminUserManagementComponent,
  AdminDisputeManagement as AdminDisputeManagementComponent,
  AdminAnalytics as AdminAnalyticsComponent
} from './components/AdminPortal';
import axios from 'axios';
import { Toaster } from './components/ui/sonner';
import { MessagingHub } from './components/MessagingHub';
import { NotificationBell } from './components/NotificationSystem';
import { PaymentModal } from './components/PaymentModal';
import { LocationPicker, isLocationReady } from './components/LocationPicker';
import { JobWorkLocation } from './components/JobWorkLocation';
import { EMPTY_LOCATION } from './lib/geo';
import { AdminNewFeaturesOverview } from './components/AdminPortal';
import { WorkerVerification } from './components/WorkerVerification';
import { WorkspaceVideoUpload } from './components/WorkspaceVideoUpload';
import { HelpCenter } from './components/HelpCenter';
import { AdminSupportTickets } from './components/AdminSupportTickets';
import { SanyuthLogo } from './components/SanyuthLogo';
import { ConfirmPasswordField, getConfirmPasswordError } from './components/ConfirmPasswordField';
import { WorkerProfileSetup, WORKER_SETUP_PATH } from './components/WorkerProfileSetup';
import { WorkerProfileView } from './components/WorkerProfileView';
import { CustomerProfile, ProfileAvatar, MobileNumberReminder } from './components/CustomerProfile';
import { AdminWorkerVerification } from './components/AdminWorkerVerification';
import { AdminAnnouncements } from './components/AdminAnnouncements';
import { AnnouncementsPage, RecentAnnouncements } from './components/Announcements';
import { TimePickerField } from './components/TimePickerField';
import { formatTimeRange } from './lib/time';
import {
  BidQuotationModal,
  ContractBidsDashboardCard,
  ContractCardDetails,
  ContractPostingFields,
  CustomerContractPanel,
  WorkerContractPanel,
  formatINR,
  isBiddingJob,
  jobPriceText,
  jobStatusText,
  useNow,
  validateBiddingHours
} from './components/ContractBidding';
import { toast } from 'sonner';
import { API, getErrorMessage, assetUrl } from './lib/api';
import { signInWithGoogle, checkRedirectResult } from './lib/firebase';



// Import Lucide icons
import {
  User,
  AlertTriangle,
  Briefcase,
  MapPin, 
  Clock, 
  Star, 
  Phone, 
  Mail,
  IndianRupee,
  Search,
  Filter,
  Plus,
  Bell,
  Menu,
  X,
  UserCircle,
  LogOut,
  Settings,
  Home,
  Users,
  Calendar,
  Heart,
  HelpCircle,
  Headphones,
  Sparkles,
  MessageCircle,
  CheckCircle,
  ArrowLeft,
  Camera,
  Video,
  Upload,
  ChevronDown,
  Zap,
  Target,
  DollarSign,
  Clock3,
  Send,
  Eye,
  ThumbsUp,
  Award,
  TrendingUp,
  Filter as FilterIcon,
  SortAsc,
  MapPinIcon,
  Building,
  Wrench,
  HardHat,
  Hammer,
  Edit,
  Save,
  UserCheck,
  Handshake,
  FileText,
  ExternalLink,
  AlertCircle,
  CheckCircle2,
  XCircle,
  Timer,
  BadgeCheck,
  ShieldCheck,
  Loader2,
  Megaphone,
  Lock,
  EyeOff,
  ArrowRight
} from 'lucide-react';

import './App.css';

// Auth Context
const AuthContext = React.createContext();

const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(localStorage.getItem('token'));
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState(false);

  const logout = useCallback(() => {
    setToken(null);
    setUser(null);
    setAuthError(false);
    localStorage.removeItem('token');
    delete axios.defaults.headers.common['Authorization'];
  }, []);

  // End the session when the API rejects the token (expired, invalid, or account
  // suspended) instead of leaving the user on screens where every request fails.
  useEffect(() => {
    const interceptorId = axios.interceptors.response.use(
      (response) => response,
      (error) => {
        const statusCode = error.response?.status;
        const url = error.config?.url || '';
        const isAuthAttempt = url.endsWith('/auth/login') || url.endsWith('/auth/register');
        const detail = error.response?.data?.detail;
        const isSuspended = statusCode === 403 && typeof detail === 'string' && detail.includes('suspended');

        if (!isAuthAttempt && (statusCode === 401 || isSuspended) && localStorage.getItem('token')) {
          logout();
          toast.error(isSuspended ? detail : 'Your session has expired. Please log in again.');
        }
        return Promise.reject(error);
      }
    );
    return () => axios.interceptors.response.eject(interceptorId);
  }, [logout]);

  const fetchUserInfo = useCallback(async (retryCount = 0) => {
    setAuthError(false);
    try {
      const response = await axios.get(`${API}/auth/me`, { timeout: 12000 });
      setUser(response.data);
      setLoading(false);
    } catch (error) {
      const statusCode = error.response?.status;
      if (statusCode === 401 || statusCode === 403) {
        logout();
        setLoading(false);
      } else if (retryCount < 2) {
        // Automatically retry to transparently absorb Vercel cold starts and network blips
        setTimeout(() => {
          fetchUserInfo(retryCount + 1);
        }, 1200 * (retryCount + 1));
      } else {
        // Server unreachable after retries: show error screen with manual retry
        console.error('Failed to fetch user info:', error);
        setAuthError(true);
        setLoading(false);
      }
    }
  }, [logout]);

  useEffect(() => {
    if (token) {
      // Set axios default header
      axios.defaults.headers.common['Authorization'] = `Bearer ${token}`;
      // Fetch user info unless login() already provided it
      if (!user) {
        fetchUserInfo();
      } else {
        setLoading(false);
      }
    } else {
      setLoading(false);
    }
  }, [token]);

  const retryAuth = () => {
    setAuthError(false);
    setLoading(true);
    fetchUserInfo(0);
  };

  const login = (tokenData) => {
    localStorage.setItem('token', tokenData.access_token);
    axios.defaults.headers.common['Authorization'] = `Bearer ${tokenData.access_token}`;
    setUser(tokenData.user);
    setToken(tokenData.access_token);
    // The login response has no profile-setup status; load it for workers
    if (tokenData.user?.role === 'worker') fetchUserInfo();
  };

  const refreshUser = useCallback(() => fetchUserInfo(0), [fetchUserInfo]);

  return (
    <AuthContext.Provider value={{ user, token, login, logout, loading, authError, retryAuth, refreshUser }}>
      {children}
    </AuthContext.Provider>
  );
};

const useAuth = () => {
  const context = React.useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

// Components
const Header = ({ onMenuClick }) => {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [showProfile, setShowProfile] = useState(false);
  const isCustomer = user?.role === 'customer';

  return (
    <header className="bg-white shadow-sm border-b border-orange-100 sticky top-0 z-50">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex justify-between items-center h-16">
          <div className="flex items-center min-w-0">
            <button
              onClick={onMenuClick}
              className="p-2 rounded-md text-gray-600 hover:text-gray-900 hover:bg-gray-100 lg:hidden"
            >
              <Menu className="w-6 h-6" />
            </button>
            <div className="flex items-center ml-2 lg:ml-0 min-w-0">
              <SanyuthLogo className="w-9 h-9 sm:w-10 sm:h-10 rounded-md mr-2 sm:mr-3" />
              <div className="min-w-0">
                <h1 className="text-2xl font-bold text-orange-600 leading-tight">Sanyuth</h1>
                <p className="text-xs text-gray-500 truncate">AI Powered - Blue Collar Marketplace</p>
              </div>
            </div>
          </div>

          <div className="flex items-center space-x-4 flex-shrink-0 ml-2">
            <NotificationBell />
            
            <div className="relative">
              <button
                onClick={() => setShowProfile(!showProfile)}
                className="flex items-center space-x-2 p-2 rounded-md hover:bg-gray-100"
              >
                {isCustomer ? (
                  <ProfileAvatar name={user?.name} photoUrl={user?.profile_photo_url} size="w-7 h-7" textSize="text-xs" />
                ) : (
                  <UserCircle className="w-6 h-6 text-gray-600" />
                )}
                <span className="text-sm font-medium text-gray-700 hidden sm:block">
                  {user?.name}
                </span>
              </button>
              
              {showProfile && (
                <div className="absolute right-0 mt-2 w-48 bg-white rounded-md shadow-lg py-1 z-50 border">
                  <div className="px-4 py-2 border-b">
                    <p className="text-sm font-medium text-gray-900">{user?.name}</p>
                    <p className="text-xs text-gray-500 capitalize">{user?.role}</p>
                  </div>
                  {isCustomer && (
                    <button
                      onClick={() => { setShowProfile(false); navigate('/my-profile'); }}
                      className="flex items-center w-full px-4 py-2 text-sm text-gray-700 hover:bg-gray-100"
                    >
                      <UserCircle className="w-4 h-4 mr-2" />
                      My Profile
                    </button>
                  )}
                  <button className="flex items-center w-full px-4 py-2 text-sm text-gray-700 hover:bg-gray-100">
                    <Settings className="w-4 h-4 mr-2" />
                    Settings
                  </button>
                  <button
                    onClick={logout}
                    className="flex items-center w-full px-4 py-2 text-sm text-red-600 hover:bg-red-50"
                  >
                    <LogOut className="w-4 h-4 mr-2" />
                    Logout
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </header>
  );
};

const Sidebar = ({ isOpen, onClose, activeRoute, setActiveRoute }) => {
  const { user } = useAuth();
  const navigate = useNavigate();

  const menuItems = {
    customer: [
      { name: 'Dashboard', icon: Home, route: 'dashboard' },
      { name: 'My Jobs', icon: Briefcase, route: 'my-jobs' },
      { name: 'Post Job', icon: Plus, route: 'post-job' },
      { name: 'Messages', icon: MessageCircle, route: 'messages' },
      { name: 'My Profile', icon: UserCircle, route: 'my-profile' },
      { name: 'Help Center', icon: HelpCircle, route: 'help' },
      { name: 'Announcements', icon: Megaphone, route: 'announcements' }
    ],
    worker: [
      { name: 'Dashboard', icon: Home, route: 'dashboard' },
      { name: 'Find Jobs', icon: Search, route: 'find-jobs' },
      { name: 'Identity Verification', icon: ShieldCheck, route: 'identity-verification' },
      { name: 'My Applications', icon: Calendar, route: 'my-applications' },
      { name: 'Profile', icon: User, route: 'profile' },
      { name: 'Messages', icon: MessageCircle, route: 'messages' },
      { name: 'Announcements', icon: Megaphone, route: 'announcements' },
      { name: 'Help Center', icon: HelpCircle, route: 'help' }
    ],
    admin: [
      { name: 'Dashboard', icon: Home, route: 'admin/dashboard' },
      { name: 'User Management', icon: Users, route: 'admin/users' },
      { name: 'Worker Verification', icon: ShieldCheck, route: 'admin/worker-verifications' },
      { name: 'Dispute Management', icon: Settings, route: 'admin/disputes' },
      { name: 'Support Tickets', icon: Headphones, route: 'admin/support' },
      { name: 'Contract Management', icon: Sparkles, route: 'admin/features' },
      { name: 'Analytics', icon: TrendingUp, route: 'admin/analytics' },
      { name: 'Announcements', icon: Megaphone, route: 'admin/announcements' }
    ]
  };

  const items = menuItems[user?.role] || [];

  const handleNavigation = (route) => {
    setActiveRoute(route);
    navigate(`/${route}`);
    onClose();
  };

  return (
    <>
      {/* Overlay */}
      {isOpen && (
        <div
          className="fixed inset-0 bg-black bg-opacity-50 z-40 lg:hidden"
          onClick={onClose}
        />
      )}
      
      {/* Sidebar */}
      <div className={`
        fixed inset-y-0 left-0 z-50 w-64 bg-white shadow-lg transform transition-transform duration-300 ease-in-out
        lg:translate-x-0 lg:static lg:inset-0
        ${isOpen ? 'translate-x-0' : '-translate-x-full'}
      `}>
        <div className="flex items-center justify-between h-16 px-6 border-b border-orange-100">
          <h2 className="text-lg font-semibold text-gray-900 capitalize">
            {user?.role} Panel
          </h2>
          <button
            onClick={onClose}
            className="p-1 rounded-md hover:bg-gray-100 lg:hidden"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        
        <nav className="mt-6">
          <div className="px-3">
            {items.map((item, index) => (
              <button
                key={index}
                onClick={() => handleNavigation(item.route)}
                className={`flex items-center w-full px-3 py-2 mt-1 text-sm font-medium rounded-md transition-colors ${
                  activeRoute === item.route 
                    ? 'bg-orange-100 text-orange-700' 
                    : 'text-gray-700 hover:bg-orange-50 hover:text-orange-600'
                }`}
              >
                <item.icon className="w-5 h-5 mr-3" />
                {item.name}
              </button>
            ))}
          </div>
        </nav>
      </div>
    </>
  );
};

// Customer Profile: saving refreshes the signed-in user so the header shows the new name and picture
const CustomerProfilePage = () => {
  const { refreshUser } = useAuth();
  return <CustomerProfile onSaved={refreshUser} />;
};

// Worker Profile: one unified profile (header, performance, professional, shop and working details)
const WorkerProfile = () => <WorkerProfileView />;

// Utility Component for Star Rating Display
const StarRating = ({ rating, count, size = "sm", interactive = false, onRate = null }) => {
  const [hovered, setHovered] = useState(0);
  
  return (
    <div className="flex items-center">
      <div className="flex items-center">
        {[1, 2, 3, 4, 5].map((star) => (
          <Star
            key={star}
            onClick={() => interactive && onRate && onRate(star)}
            onMouseEnter={() => interactive && setHovered(star)}
            onMouseLeave={() => interactive && setHovered(0)}
            className={`${size === 'sm' ? 'w-4 h-4' : 'w-5 h-5'} ${
              star <= (hovered || rating) 
                ? 'text-yellow-400 fill-current' 
                : 'text-gray-300'
            } ${interactive ? 'cursor-pointer hover:scale-110 transition-transform' : ''}`}
          />
        ))}
      </div>
      {count !== undefined && (
        <span className="ml-2 text-sm text-gray-500">({count})</span>
      )}
    </div>
  );
};

// Review Modal Component
const ReviewModal = ({ isOpen, onClose, onSubmit, workerName }) => {
  const [stars, setStars] = useState(0);
  const [comment, setComment] = useState('');
  const [submitting, setSubmitting] = useState(false);

  if (!isOpen) return null;

  const handleSubmit = async () => {
    if (stars === 0) {
      toast.error('Please select a star rating');
      return;
    }
    setSubmitting(true);
    await onSubmit({ stars, comment });
    setSubmitting(false);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black bg-opacity-50 backdrop-blur-sm">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md overflow-hidden">
        <div className="p-6 border-b border-gray-100 flex justify-between items-center">
          <h2 className="text-xl font-bold text-gray-900">Rate {workerName}</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600">
            <XCircle className="w-6 h-6" />
          </button>
        </div>
        <div className="p-6 space-y-6">
          <div className="text-center">
            <p className="text-gray-600 mb-4">How was your experience with this worker?</p>
            <div className="flex justify-center">
              <StarRating 
                rating={stars} 
                size="lg" 
                interactive={true} 
                onRate={setStars} 
              />
            </div>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">
              Share more details (Optional)
            </label>
            <textarea
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder="What did you like? Anything that could be improved?"
              rows={4}
              className="w-full px-4 py-3 border border-gray-300 rounded-xl focus:ring-2 focus:ring-orange-500 focus:border-transparent resize-none"
            />
          </div>
        </div>
        <div className="p-6 bg-gray-50 flex gap-3">
          <button
            onClick={onClose}
            className="flex-1 px-4 py-3 border border-gray-200 text-gray-700 rounded-xl hover:bg-white transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={handleSubmit}
            disabled={submitting}
            className="flex-1 px-4 py-3 bg-orange-600 text-white rounded-xl hover:bg-orange-700 transition-colors disabled:opacity-50"
          >
            {submitting ? 'Submitting...' : 'Submit Review'}
          </button>
        </div>
      </div>
    </div>
  );
};

const DISPUTE_CATEGORIES = [
  { value: 'payment', label: 'Payment problem' },
  { value: 'quality', label: 'Quality of work' },
  { value: 'behavior', label: 'Behaviour' },
  { value: 'no_show', label: 'Did not turn up' },
  { value: 'fraud', label: 'Fraud' },
  { value: 'other', label: 'Something else' }
];

const DisputeModal = ({ isOpen, onClose, onSubmit, otherPartyName }) => {
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('quality');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);

  if (!isOpen) return null;

  const handleSubmit = async () => {
    setSubmitting(true);
    const ok = await onSubmit({ title: title.trim(), category, description: description.trim() });
    setSubmitting(false);
    if (ok) onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black bg-opacity-50 backdrop-blur-sm">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md overflow-hidden">
        <div className="p-6 border-b border-gray-100 flex justify-between items-center">
          <h2 className="text-xl font-bold text-gray-900">Report a problem</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600">
            <XCircle className="w-6 h-6" />
          </button>
        </div>
        <div className="p-6 space-y-4">
          <p className="text-sm text-gray-600">
            Our team will look into this problem with {otherPartyName} and get back to you.
          </p>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">What went wrong? *</label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g., Worker left the job unfinished"
              className="w-full px-4 py-3 border border-gray-300 rounded-xl focus:ring-2 focus:ring-orange-500 focus:border-transparent"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Type of problem *</label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="w-full px-4 py-3 border border-gray-300 rounded-xl focus:ring-2 focus:ring-orange-500 focus:border-transparent"
            >
              {DISPUTE_CATEGORIES.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Tell us what happened *</label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={4}
              placeholder="Explain the problem so our team can help (at least 10 characters)"
              className="w-full px-4 py-3 border border-gray-300 rounded-xl focus:ring-2 focus:ring-orange-500 focus:border-transparent resize-none"
            />
          </div>
        </div>
        <div className="p-6 bg-gray-50 flex gap-3">
          <button
            onClick={onClose}
            className="flex-1 px-4 py-3 border border-gray-200 text-gray-700 rounded-xl hover:bg-white transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={handleSubmit}
            disabled={submitting || title.trim().length < 3 || description.trim().length < 10}
            className="flex-1 px-4 py-3 bg-red-600 text-white rounded-xl hover:bg-red-700 transition-colors disabled:opacity-50"
          >
            {submitting ? 'Submitting...' : 'Submit Report'}
          </button>
        </div>
      </div>
    </div>
  );
};

// Job Details & Application Management
const JobDetails = () => {
  const { jobId } = useParams();
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [job, setJob] = useState(null);
  const [applications, setApplications] = useState([]);
  const [loading, setLoading] = useState(true);
  // ?tab=bids opens the contractual bid comparison directly (e.g. from the dashboard)
  const [selectedTab, setSelectedTab] = useState(
    new URLSearchParams(location.search).get('tab') === 'bids' ? 'applicants' : 'details'
  );
  const [showReviewModal, setShowReviewModal] = useState(false);
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [reviewSubmitted, setReviewSubmitted] = useState(false);
  const [participants, setParticipants] = useState(null);
  const [dispute, setDispute] = useState(null);
  const [showDisputeModal, setShowDisputeModal] = useState(false);

  useEffect(() => {
    if (jobId) {
      fetchJobDetails();
    }
  }, [jobId]);

  const fetchJobDetails = async () => {
    try {
      setLoading(true);
      const jobRes = await axios.get(`${API}/jobs/${jobId}`);
      const jobData = jobRes.data;
      setJob(jobData);

      // Only the job owner (or an admin) may see who applied. Contractual bids are
      // loaded by the bidding panel, which keeps quotations sealed until bidding closes.
      const canSeeOffers = user?.role === 'admin' || user?.id === jobData.customer_id;
      if (canSeeOffers && jobData.type === 'daily') {
        const appRes = await axios.get(`${API}/jobs/${jobId}/applications`);
        setApplications(appRes.data);
      }

      // Once someone is hired, load the customer/worker pair (visible to those two only)
      if (!['draft', 'open', 'bidding_closed', 'no_bids'].includes(jobData.status)) {
        try {
          const participantsRes = await axios.get(`${API}/jobs/${jobId}/participants`);
          setParticipants(participantsRes.data);
        } catch {
          setParticipants(null);
        }

        // Any dispute the caller has already raised (or has to answer) on this job
        try {
          const disputeRes = await axios.get(`${API}/disputes`, { params: { job_id: jobId } });
          setDispute(disputeRes.data[0] || null);
        } catch {
          setDispute(null);
        }
      } else {
        setParticipants(null);
        setDispute(null);
      }
    } catch (error) {
      console.error(error);
      toast.error(getErrorMessage(error, 'Failed to load job details'));
    } finally {
      setLoading(false);
    }
  };

  const handleAssignWorker = async (workerId) => {
    try {
      await axios.post(`${API}/jobs/${jobId}/assign`, null, {
        params: { worker_id: workerId }
      });
      toast.success('Worker assigned successfully!');
      fetchJobDetails();
    } catch (error) {
      toast.error(getErrorMessage(error, 'Assignment failed'));
    }
  };

  const handleSubmitReview = async (reviewData) => {
    try {
      // The server works out who is being reviewed from the job's assignment
      await axios.post(`${API}/jobs/${jobId}/review`, {
        stars: reviewData.stars,
        comment: reviewData.comment
      });
      setReviewSubmitted(true);
      toast.success('Review submitted! Thank you for your feedback.');
      fetchJobDetails();
    } catch (error) {
      toast.error(getErrorMessage(error, 'Failed to submit review'));
    }
  };

  const handleRaiseDispute = async (disputeData) => {
    try {
      const response = await axios.post(`${API}/jobs/${jobId}/dispute`, disputeData);
      setDispute(response.data);
      toast.success('Thanks - our team will review this and get back to you.');
      return true;
    } catch (error) {
      toast.error(getErrorMessage(error, 'Failed to submit the report'));
      return false;
    }
  };

  if (loading) return (
    <div className="p-8 flex justify-center">
      <Loader2 className="w-12 h-12 text-orange-500 animate-spin" />
    </div>
  );

  if (!job) return (
    <div className="p-8 text-center text-gray-500">
      <p>Job not found</p>
      <button onClick={() => navigate('/my-jobs')} className="mt-4 text-orange-600">Go Back</button>
    </div>
  );

  const isCustomer = user?.role === 'customer' && user?.id === job.customer_id;
  const isAssignedWorker = user?.role === 'worker' && participants?.worker?.id === user.id;
  const canSeeOffers = isCustomer || user?.role === 'admin';
  const isHired = ['assigned', 'in_progress'].includes(job.status);
  const isContract = job.type === 'contractual';
  const isWorker = user?.role === 'worker';
  const agreedAmount = participants?.assignment?.final_amount;
  const hiredWorkerName = participants?.worker?.name || 'the worker';
  // Either party can report a problem once a worker has been hired
  const canRaiseDispute =
    (isCustomer || isAssignedWorker) &&
    ['assigned', 'in_progress', 'completed', 'disputed'].includes(job.status);
  const otherPartyName = isCustomer ? hiredWorkerName : participants?.customer?.name || 'the customer';

  return (
    <div className="min-h-screen bg-gray-50 py-8 px-4 sm:px-6 lg:px-8">
      <div className="max-w-4xl mx-auto">
        {/* Header Section */}
        <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden mb-6">
          <div className="p-6 sm:p-8 flex flex-col md:flex-row justify-between items-start md:items-center gap-6">
            <div className="flex-1">
              <div className="flex flex-wrap items-center gap-3 mb-3">
                <span className={`inline-flex items-center px-3 py-1 rounded-full text-xs font-semibold ${
                  job.type === 'daily' ? 'bg-indigo-50 text-indigo-700' : 'bg-fuchsia-50 text-fuchsia-700'
                }`}>
                  {job.type === 'daily' ? <Zap className="w-3.5 h-3.5 mr-1" /> : <Target className="w-3.5 h-3.5 mr-1" />}
                  {job.type === 'daily' ? 'Daily Wage' : 'Contractual'}
                </span>
                <span className={`inline-flex items-center px-3 py-1 rounded-full text-xs font-semibold ${
                  job.status === 'open' ? 'bg-emerald-50 text-emerald-700' :
                  job.status === 'assigned' ? 'bg-blue-50 text-blue-700' :
                  job.status === 'completed' ? 'bg-gray-100 text-gray-700' :
                  'bg-amber-50 text-amber-700'
                }`}>
                  {isContract && job.status === 'open' ? 'Bidding Open' : jobStatusText(job.status).charAt(0).toUpperCase() + jobStatusText(job.status).slice(1)}
                </span>
              </div>
              <h1 className="text-2xl sm:text-3xl font-bold text-gray-900 mb-2">{job.title}</h1>
              <div className="flex flex-wrap items-center gap-4 text-sm text-gray-500">
                <span className="flex items-center">
                  <MapPin className="w-4 h-4 mr-1" /> {job.location?.address}
                  {job.location?.is_approximate && <span className="ml-1 text-gray-400">(approximate area)</span>}
                </span>
                <span className="flex items-center"><Clock className="w-4 h-4 mr-1" /> {formatTimeRange(job.preferred_time_window?.start, job.preferred_time_window?.end)}</span>
              </div>
            </div>
            {isContract && (isBiddingJob(job) || !job.budget_amount) ? (
              <div className="text-left md:text-right">
                {agreedAmount ? (
                  <>
                    <p className="text-3xl font-extrabold text-orange-600">{formatINR(agreedAmount)}</p>
                    <p className="text-sm font-medium text-gray-500">Accepted quotation</p>
                  </>
                ) : (
                  <>
                    <p className="text-xl font-bold text-orange-600">Quotation-based</p>
                    <p className="text-sm font-medium text-gray-500">Workers send their quotations</p>
                  </>
                )}
              </div>
            ) : (
              <div className="text-left md:text-right">
                <p className="text-3xl font-extrabold text-orange-600">₹{job.budget_amount.toLocaleString()}</p>
                {job.is_budget_negotiable && <p className="text-sm font-medium text-emerald-600">Budget Negotiable</p>}
              </div>
            )}
          </div>
          
          {/* Hired: the customer completes & pays; both parties can message each other */}
          {isHired && (isCustomer || isAssignedWorker) && (
            <div className="px-6 py-4 bg-blue-50 border-t border-blue-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <p className="text-sm text-blue-800 font-medium">
                {isCustomer
                  ? `${hiredWorkerName} is hired${agreedAmount ? ` for ₹${agreedAmount.toLocaleString()}` : ''}. Mark the job complete once the work is done.`
                  : `You have been hired for this job${agreedAmount ? ` for ₹${agreedAmount.toLocaleString()}` : ''}.`}
              </p>
              <div className="flex gap-2">
                <button
                  onClick={() => navigate('/messages', { state: { jobId: job.id } })}
                  className="flex items-center px-4 py-2 border border-blue-200 text-blue-700 bg-white rounded-lg hover:bg-blue-50"
                >
                  <MessageCircle className="w-4 h-4 mr-2" />
                  Message
                </button>
                {isCustomer && (
                  <button
                    onClick={() => setShowPaymentModal(true)}
                    disabled={!agreedAmount}
                    className="flex items-center px-4 py-2 bg-orange-600 text-white rounded-lg hover:bg-orange-700 shadow-sm disabled:opacity-50"
                  >
                    <CheckCircle className="w-4 h-4 mr-2" />
                    Complete & Pay
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Action Footer for Customer */}
          {isCustomer && job.status === 'completed' && !reviewSubmitted && (
            <div className="px-6 py-4 bg-orange-50 border-t border-orange-100 flex items-center justify-between">
              <p className="text-sm text-orange-800 font-medium">Job has been completed and payment settled.</p>
              <button
                onClick={() => setShowReviewModal(true)}
                className="flex items-center px-4 py-2 bg-orange-600 text-white rounded-lg hover:bg-orange-700 shadow-sm transition-all"
              >
                <Star className="w-4 h-4 mr-2" />
                Rate Worker
              </button>
            </div>
          )}

          {/* Raise a dispute (or see the one already raised) */}
          {canRaiseDispute && (
            <div className="px-6 py-4 bg-gray-50 border-t border-gray-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              {dispute ? (
                <>
                  <p className="text-sm text-gray-700">
                    <span className="font-medium text-red-700">Problem reported:</span> {dispute.title}
                  </p>
                  <span className="inline-flex items-center px-3 py-1 rounded-full text-xs font-semibold bg-red-50 text-red-700 capitalize">
                    {dispute.status.replace('_', ' ')}
                  </span>
                </>
              ) : (
                <>
                  <p className="text-sm text-gray-600">Something went wrong with this job?</p>
                  <button
                    onClick={() => setShowDisputeModal(true)}
                    className="flex items-center px-4 py-2 border border-red-200 text-red-700 bg-white rounded-lg hover:bg-red-50"
                  >
                    <AlertTriangle className="w-4 h-4 mr-2" />
                    Report a problem
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        {/* Contractual jobs: the worker's bid, invitation and Submit Your Bid */}
        {isContract && isWorker && (
          <WorkerContractPanel job={job} onChanged={fetchJobDetails} />
        )}

        {/* Work location: exact details only for the owner and the currently hired worker
            (the server checks the assignment on every request) */}
        {isAssignedWorker && isHired && <JobWorkLocation key={job.id} job={job} viewer="worker" />}
        {isCustomer && <JobWorkLocation key={job.id} job={job} viewer="owner" />}

        {/* Content Tabs */}
        <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
          <div className="border-b border-gray-100">
            <nav className="flex px-4" aria-label="Tabs">
              {[
                { id: 'details', name: 'Details', icon: FileText },
                ...(canSeeOffers
                  ? [{ id: 'applicants', name: job.type === 'daily' ? `Applicants (${applications.length})` : `Bids (${job.bids_count || 0})`, icon: Users }]
                  : [])
              ].map((tab) => (
                <button
                  key={tab.id}
                  onClick={() => setSelectedTab(tab.id)}
                  className={`flex items-center px-6 py-4 text-sm font-semibold border-b-2 transition-colors ${
                    selectedTab === tab.id
                      ? 'border-orange-500 text-orange-600'
                      : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-200'
                  }`}
                >
                  <tab.icon className="w-4 h-4 mr-2" />
                  {tab.name}
                </button>
              ))}
            </nav>
          </div>

          <div className="p-6 sm:p-8">
            {selectedTab === 'details' ? (
              <div className="space-y-8">
                <div>
                  <h3 className="text-lg font-bold text-gray-900 mb-3">Job Description</h3>
                  <p className="text-gray-600 leading-relaxed text-lg">{job.description}</p>
                </div>

                {job.workspace_video && (
                  <div>
                    <h3 className="text-lg font-bold text-gray-900 mb-4 flex items-center">
                      <Video className="w-5 h-5 mr-2 text-orange-600" />
                      Workspace Video
                    </h3>
                    <video
                      src={assetUrl(job.workspace_video)}
                      controls
                      playsInline
                      preload="metadata"
                      className="w-full max-h-[480px] rounded-xl border border-gray-100 bg-black shadow-sm"
                      data-testid="job-workspace-video"
                    />
                  </div>
                )}

                {job.photos && job.photos.length > 0 && (
                  <div>
                    <h3 className="text-lg font-bold text-gray-900 mb-4 flex items-center">
                      <Camera className="w-5 h-5 mr-2 text-orange-600" />
                      Job Photos
                    </h3>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
                      {job.photos.map((photo, idx) => (
                        <div key={idx} className="aspect-square rounded-xl overflow-hidden border border-gray-100 group cursor-pointer relative shadow-sm">
                          <img 
                            src={assetUrl(photo)} 
                            alt={`Job work ${idx + 1}`}
                            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : isContract ? (
              <CustomerContractPanel job={job} readOnly={!isCustomer} onChanged={fetchJobDetails} />
            ) : (
              <div className="space-y-6">
                {applications.map((item) => (
                  <div key={item.id} className={`p-4 sm:p-6 rounded-2xl border ${item.status === 'accepted' ? 'border-orange-200 bg-orange-50' : 'border-gray-100 hover:border-orange-200 transition-colors'}`}>
                    <div className="flex flex-col sm:flex-row justify-between items-start gap-4">
                      <div className="flex gap-4">
                        <div className="w-12 h-12 bg-gray-100 rounded-full flex items-center justify-center">
                          <UserCircle className="w-8 h-8 text-gray-400" />
                        </div>
                        <div>
                          <h4 className="font-bold text-gray-900 mb-1">{item.worker_info?.name || `Worker #${item.worker_id.slice(0, 5)}`}</h4>
                          <div className="flex items-center gap-3">
                            <StarRating 
                              rating={item.worker_info?.rating_avg || 0} 
                              count={item.worker_info?.reviews_count || 0} 
                            />
                            {item.status === 'accepted' && (
                              <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-bold bg-green-100 text-green-800">
                                SELECTED
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                      <div className="w-full sm:w-auto text-left sm:text-right">
                        <p className="text-sm text-gray-500">Submitted {new Date(item.created_at).toLocaleDateString()}</p>
                      </div>
                    </div>
                    {item.message && (
                      <p className="mt-4 text-gray-600 bg-white bg-opacity-50 p-4 rounded-xl text-sm italic border border-gray-100 italic">
                        "{item.message}"
                      </p>
                    )}
                    {isCustomer && job.status === 'open' && (
                      <div className="mt-6">
                        <button
                          onClick={() => handleAssignWorker(item.worker_id)}
                          className="w-full sm:w-auto px-6 py-2.5 bg-orange-600 text-white font-bold rounded-xl hover:bg-orange-700 shadow-md hover:shadow-lg transition-all"
                        >
                          Hire This Worker
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
      
      <ReviewModal 
        isOpen={showReviewModal} 
        onClose={() => setShowReviewModal(false)} 
        onSubmit={handleSubmitReview}
        workerName={hiredWorkerName}
      />

      <PaymentModal
        isOpen={showPaymentModal}
        onClose={() => setShowPaymentModal(false)}
        job={job}
        amount={agreedAmount}
        onSuccess={fetchJobDetails}
      />

      <DisputeModal
        isOpen={showDisputeModal}
        onClose={() => setShowDisputeModal(false)}
        onSubmit={handleRaiseDispute}
        otherPartyName={otherPartyName}
      />
    </div>
  );
};

// My Jobs Component (Customer View)
const MyJobs = () => {
  const [jobs, setJobs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedStatus, setSelectedStatus] = useState('all');
  const navigate = useNavigate();

  useEffect(() => {
    fetchJobs();
  }, []);

  const fetchJobs = async () => {
    try {
      const response = await axios.get(`${API}/jobs`, { params: { mine: true, limit: 100 } });
      setJobs(response.data);
    } catch (error) {
      toast.error('Failed to fetch jobs');
    } finally {
      setLoading(false);
    }
  };

  const filteredJobs = jobs.filter(job => {
    if (selectedStatus === 'all') return true;
    return job.status === selectedStatus;
  });

  const getStatusIcon = (status) => {
    switch (status) {
      case 'open': return <Timer className="w-4 h-4" />;
      case 'assigned': return <UserCheck className="w-4 h-4" />;
      case 'completed': return <CheckCircle2 className="w-4 h-4" />;
      case 'cancelled': return <XCircle className="w-4 h-4" />;
      default: return <AlertCircle className="w-4 h-4" />;
    }
  };

  const getStatusColor = (status) => {
    switch (status) {
      case 'open': return 'bg-green-100 text-green-800';
      case 'assigned': return 'bg-blue-100 text-blue-800';
      case 'completed': return 'bg-gray-100 text-gray-800';
      case 'cancelled': return 'bg-red-100 text-red-800';
      default: return 'bg-yellow-100 text-yellow-800';
    }
  };

  return (
    <div className="p-6">
      <div className="mb-8">
        <div className="flex justify-between items-center mb-4">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">My Jobs</h1>
            <p className="text-gray-600">Manage and track all your job postings</p>
          </div>
          <button
            onClick={() => navigate('/post-job')}
            className="flex items-center px-4 py-2 bg-orange-600 text-white rounded-lg hover:bg-orange-700"
          >
            <Plus className="w-4 h-4 mr-2" />
            Post New Job
          </button>
        </div>

        {/* Status Filter */}
        <div className="flex gap-2 mb-6">
          {[
            { value: 'all', label: 'All Jobs' },
            { value: 'open', label: 'Open' },
            { value: 'assigned', label: 'Assigned' },
            { value: 'completed', label: 'Completed' }
          ].map((filter) => (
            <button
              key={filter.value}
              onClick={() => setSelectedStatus(filter.value)}
              className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                selectedStatus === filter.value
                  ? 'bg-orange-600 text-white'
                  : 'bg-gray-200 text-gray-700 hover:bg-gray-300'
              }`}
            >
              {filter.label}
            </button>
          ))}
        </div>
      </div>

      {/* Jobs List */}
      {loading ? (
        <div className="space-y-4">
          {[1, 2, 3].map((i) => (
            <div key={i} className="bg-white rounded-lg p-6 animate-pulse">
              <div className="h-4 bg-gray-200 rounded w-1/4 mb-2"></div>
              <div className="h-6 bg-gray-200 rounded w-3/4 mb-2"></div>
              <div className="h-4 bg-gray-200 rounded w-full mb-4"></div>
              <div className="h-4 bg-gray-200 rounded w-1/2"></div>
            </div>
          ))}
        </div>
      ) : filteredJobs.length > 0 ? (
        <div className="grid grid-cols-1 gap-6">
          {filteredJobs.map((job) => (
            <div key={job.id} className="bg-white rounded-lg shadow-sm border p-6 hover:shadow-md transition-shadow">
              <div className="flex justify-between items-start mb-4">
                <div className="flex-1">
                  <div className="flex items-center gap-3 mb-2">
                    <h3 className="text-lg font-semibold text-gray-900">{job.title}</h3>
                    <span className={`inline-flex items-center px-2 py-1 rounded-full text-xs font-medium ${
                      job.type === 'daily' 
                        ? 'bg-blue-100 text-blue-800' 
                        : 'bg-purple-100 text-purple-800'
                    }`}>
                      {job.type === 'daily' ? (
                        <>
                          <Zap className="w-3 h-3 mr-1" />
                          Daily
                        </>
                      ) : (
                        <>
                          <Target className="w-3 h-3 mr-1" />
                          Contractual
                        </>
                      )}
                    </span>
                    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${getStatusColor(job.status)}`}>
                      {getStatusIcon(job.status)}
                      <span className="ml-1 capitalize">{jobStatusText(job.status)}</span>
                    </span>
                  </div>
                  <p className="text-gray-600 mb-3 line-clamp-2">{job.description}</p>
                  <div className="flex items-center gap-6 text-sm text-gray-500">
                    <div className="flex items-center">
                      <MapPin className="w-4 h-4 mr-1" />
                      {job.location?.address}
                    </div>
                    <div className="flex items-center">
                      <IndianRupee className="w-4 h-4 mr-1" />
                      {job.type === 'contractual' ? jobPriceText(job).replace('₹', '') : job.budget_amount?.toLocaleString()}
                    </div>
                    <div className="flex items-center">
                      <Users className="w-4 h-4 mr-1" />
                      {job.applications_count + job.bids_count} {job.type === 'daily' ? 'applications' : 'bids'}
                    </div>
                    <div className="flex items-center">
                      <Calendar className="w-4 h-4 mr-1" />
                      {new Date(job.created_at).toLocaleDateString()}
                    </div>
                  </div>
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={() => navigate(`/jobs/${job.id}`)}
                    className="px-4 py-2 bg-orange-600 text-white rounded-lg hover:bg-orange-700 flex items-center"
                  >
                    <Eye className="w-4 h-4 mr-2" />
                    View Details
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="bg-white rounded-lg p-12 text-center">
          <Briefcase className="w-16 h-16 text-gray-300 mx-auto mb-4" />
          <h3 className="text-lg font-medium text-gray-900 mb-2">No jobs found</h3>
          <p className="text-gray-500 mb-4">
            {selectedStatus === 'all' 
              ? "You haven't posted any jobs yet." 
              : `No jobs with status: ${selectedStatus}`}
          </p>
          <button
            onClick={() => navigate('/post-job')}
            className="text-orange-600 hover:text-orange-700 font-medium"
          >
            Post your first job
          </button>
        </div>
      )}
    </div>
  );
};

// Job Creation Component (existing code - same as before)
const PostJobForm = () => {
  const navigate = useNavigate();
  const [step, setStep] = useState(1);
  const [jobData, setJobData] = useState({
    type: 'daily',
    title: '',
    description: '',
    category: 'skilled',
    // Chosen and confirmed on the map in step 3 (no default coordinates)
    location: { ...EMPTY_LOCATION },
    preferred_time_window: {
      start: '09:00',
      end: '17:00'
    },
    budget_amount: '',
    is_budget_negotiable: false,
    photos: [],
    // Contractual jobs: who provides materials and how long bidding stays open
    material_responsibility: '',
    bidding_duration_hours: ''
  });
  const [loading, setLoading] = useState(false);
  const [workspaceVideo, setWorkspaceVideo] = useState(null);
  const [videoUploading, setVideoUploading] = useState(false);
  const submittingRef = useRef(false);
  // A draft that was created but failed to publish; retrying publishes it instead of creating a duplicate
  const draftJobIdRef = useRef(null);

  const categories = [
    { value: 'skilled', label: 'Skilled Work', icon: Wrench, desc: 'Plumbing, electrical, carpentry' },
    { value: 'daily_wage', label: 'Daily Wage', icon: HardHat, desc: 'Construction, cleaning, moving' }
  ];

  const jobTypes = [
    { 
      value: 'daily', 
      label: 'Daily Job', 
      icon: Zap, 
      desc: 'Fixed price work - workers apply',
      features: ['Fixed pricing', 'Quick hiring', 'Same day work']
    },
    { 
      value: 'contractual', 
      label: 'Contractual Job', 
      icon: Target, 
      desc: 'Project-based - workers bid with quotes',
      features: ['Compare multiple bids', 'Workers send quotations', 'Project timeline']
    }
  ];

  const handleInputChange = (field, value) => {
    if (field.includes('.')) {
      const [parent, child] = field.split('.');
      setJobData(prev => ({
        ...prev,
        [parent]: {
          ...prev[parent],
          [child]: value
        }
      }));
    } else {
      setJobData(prev => ({
        ...prev,
        [field]: value
      }));
    }
  };

  const handleSubmit = async () => {
    if (submittingRef.current || videoUploading) return;
    submittingRef.current = true;
    setLoading(true);
    try {
      if (!draftJobIdRef.current) {
        const { material_responsibility, bidding_duration_hours, location: chosenLocation, ...rest } = jobData;
        const { manual, ...location } = chosenLocation;
        const common = { ...rest, location };
        const payload = jobData.type === 'contractual'
          ? {
              // No fixed price for contractual jobs: workers send quotations
              ...common,
              budget_amount: undefined,
              is_budget_negotiable: undefined,
              material_responsibility,
              bidding_duration_hours: Number(bidding_duration_hours)
            }
          : common;
        const response = await axios.post(`${API}/jobs`, {
          ...payload,
          workspace_video: workspaceVideo?.url || null
        });
        draftJobIdRef.current = response.data.id;
      }

      // Publish job immediately
      await axios.put(`${API}/jobs/${draftJobIdRef.current}/publish`);

      toast.success('Job posted successfully!');
      navigate('/my-jobs');
    } catch (error) {
      toast.error(getErrorMessage(error, 'Failed to post job'));
    } finally {
      submittingRef.current = false;
      setLoading(false);
    }
  };

  const canProceedToNext = () => {
    switch (step) {
      case 1:
        return jobData.type && jobData.category;
      case 2:
        return jobData.title && jobData.description && !videoUploading;
      case 3:
        if (jobData.type === 'contractual') {
          return isLocationReady(jobData.location) && jobData.material_responsibility && !validateBiddingHours(jobData.bidding_duration_hours);
        }
        return isLocationReady(jobData.location) && jobData.budget_amount;
      default:
        return true;
    }
  };

  const renderStep1 = () => (
    <div className="space-y-8">
      <div>
        <h3 className="text-lg font-semibold text-gray-900 mb-4">What type of job is this?</h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {jobTypes.map((type) => (
            <div
              key={type.value}
              onClick={() => handleInputChange('type', type.value)}
              className={`p-6 rounded-xl border-2 cursor-pointer transition-all ${
                jobData.type === type.value
                  ? 'border-orange-500 bg-orange-50'
                  : 'border-gray-200 hover:border-orange-300'
              }`}
            >
              <div className="flex items-center mb-3">
                <type.icon className={`w-8 h-8 mr-3 ${
                  jobData.type === type.value ? 'text-orange-600' : 'text-gray-600'
                }`} />
                <div>
                  <h4 className="font-semibold text-gray-900">{type.label}</h4>
                  <p className="text-sm text-gray-600">{type.desc}</p>
                </div>
              </div>
              <ul className="space-y-1">
                {type.features.map((feature, index) => (
                  <li key={index} className="flex items-center text-sm text-gray-600">
                    <CheckCircle className="w-4 h-4 text-green-500 mr-2" />
                    {feature}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>

      <div>
        <h3 className="text-lg font-semibold text-gray-900 mb-4">Select job category</h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {categories.map((category) => (
            <div
              key={category.value}
              onClick={() => handleInputChange('category', category.value)}
              className={`p-4 rounded-lg border-2 cursor-pointer transition-all ${
                jobData.category === category.value
                  ? 'border-orange-500 bg-orange-50'
                  : 'border-gray-200 hover:border-orange-300'
              }`}
            >
              <div className="flex items-center">
                <category.icon className={`w-6 h-6 mr-3 ${
                  jobData.category === category.value ? 'text-orange-600' : 'text-gray-600'
                }`} />
                <div>
                  <h4 className="font-medium text-gray-900">{category.label}</h4>
                  <p className="text-sm text-gray-600">{category.desc}</p>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );

  const renderStep2 = () => (
    <div className="space-y-6">
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-2">
          Job Title *
        </label>
        <input
          type="text"
          value={jobData.title}
          onChange={(e) => handleInputChange('title', e.target.value)}
          placeholder="e.g., Bathroom plumbing repair needed urgently"
          className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-orange-500 focus:border-transparent"
        />
      </div>

      <div>
        <label className="block text-sm font-medium text-gray-700 mb-2">
          Detailed Description *
        </label>
        <textarea
          value={jobData.description}
          onChange={(e) => handleInputChange('description', e.target.value)}
          rows={4}
          placeholder="Describe the work needed, specific requirements, materials needed, etc."
          className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-orange-500 focus:border-transparent"
        />
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label htmlFor="preferred-start-time" className="block text-sm font-medium text-gray-700 mb-2">
            Preferred Start Time
          </label>
          <TimePickerField
            id="preferred-start-time"
            label="Preferred Start Time"
            value={jobData.preferred_time_window.start}
            onChange={(value) => handleInputChange('preferred_time_window.start', value)}
            className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-orange-500 focus:border-transparent"
          />
        </div>
        <div>
          <label htmlFor="preferred-end-time" className="block text-sm font-medium text-gray-700 mb-2">
            Preferred End Time
          </label>
          <TimePickerField
            id="preferred-end-time"
            label="Preferred End Time"
            value={jobData.preferred_time_window.end}
            onChange={(value) => handleInputChange('preferred_time_window.end', value)}
            className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-orange-500 focus:border-transparent"
          />
        </div>
      </div>

      <WorkspaceVideoUpload
        value={workspaceVideo}
        onChange={setWorkspaceVideo}
        onUploadingChange={setVideoUploading}
      />
    </div>
  );

  // Stable, so typing in other fields doesn't re-render the map
  const handleLocationChange = useCallback(
    (location) => setJobData((prev) => ({ ...prev, location })),
    []
  );

  const renderStep3 = () => (
    <div className="space-y-6">
      <div>
        <LocationPicker
          value={jobData.location}
          onChange={handleLocationChange}
        />
        <p className="text-xs text-gray-500 mt-2">
          Workers see only the approximate area until you hire one. Only the hired worker gets the exact address.
        </p>
      </div>

      {jobData.type === 'contractual' ? (
        <ContractPostingFields
          material={jobData.material_responsibility}
          onMaterialChange={(value) => handleInputChange('material_responsibility', value)}
          hours={jobData.bidding_duration_hours}
          onHoursChange={(value) => handleInputChange('bidding_duration_hours', value)}
        />
      ) : (
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Budget Amount *
          </label>
          <div className="relative">
            <IndianRupee className="absolute left-3 top-3 w-5 h-5 text-gray-400" />
            <input
              type="number"
              value={jobData.budget_amount}
              onChange={(e) => handleInputChange('budget_amount', parseFloat(e.target.value) || '')}
              placeholder={jobData.type === 'daily' ? 'Fixed amount' : 'Expected budget range'}
              className="w-full pl-10 pr-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-orange-500 focus:border-transparent"
            />
          </div>
          <p className="text-sm text-gray-600 mt-1">
            💰 This will be the fixed amount workers see for this daily job
          </p>
        </div>
      )}

      <div className="bg-orange-50 rounded-lg p-4">
        <h4 className="font-medium text-orange-800 mb-2">Job Summary</h4>
        <div className="space-y-2 text-sm text-orange-700">
          <p><strong>Type:</strong> {jobTypes.find(t => t.value === jobData.type)?.label}</p>
          <p><strong>Category:</strong> {categories.find(c => c.value === jobData.category)?.label}</p>
          <p><strong>Title:</strong> {jobData.title}</p>
          {jobData.type === 'contractual' ? (
            <>
              <p><strong>Materials:</strong> {jobData.material_responsibility === 'customer' ? 'Customer will provide materials' : jobData.material_responsibility === 'worker' ? 'Worker should provide materials' : '—'}</p>
              <p><strong>Bidding Duration:</strong> {jobData.bidding_duration_hours ? `${jobData.bidding_duration_hours} hours` : '—'}</p>
            </>
          ) : (
            <p><strong>Budget:</strong> ₹{jobData.budget_amount}</p>
          )}
          <p>
            <strong>Location:</strong> {jobData.location.address || '—'}
            {jobData.location.confirmed && <span className="ml-1 text-emerald-700">(confirmed on map)</span>}
            {jobData.location.manual && jobData.location.address && <span className="ml-1 text-amber-700">(unverified address)</span>}
          </p>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-gray-50 p-4">
      <div className="max-w-2xl mx-auto">
        {/* Header */}
        <div className="bg-white rounded-xl shadow-sm p-6 mb-6">
          <div className="flex items-center justify-between mb-4">
            <button 
              onClick={() => navigate('/dashboard')}
              className="flex items-center text-gray-600 hover:text-gray-900"
            >
              <ArrowLeft className="w-5 h-5 mr-2" />
              Back to Dashboard
            </button>
            <span className="text-sm text-gray-500">Step {step} of 3</span>
          </div>
          
          <h1 className="text-2xl font-bold text-gray-900 mb-2">Post a New Job</h1>
          <p className="text-gray-600">Find the right worker for your needs</p>

          {/* Progress bar */}
          <div className="flex mt-6">
            {[1, 2, 3].map((s) => (
              <div key={s} className="flex-1">
                <div className={`h-2 rounded-full ${
                  s <= step ? 'bg-orange-500' : 'bg-gray-200'
                } ${s < 3 ? 'mr-2' : ''}`} />
              </div>
            ))}
          </div>
        </div>

        {/* Form Content */}
        <div className="bg-white rounded-xl shadow-sm p-6 mb-6">
          {step === 1 && renderStep1()}
          {step === 2 && renderStep2()}
          {step === 3 && renderStep3()}
        </div>

        {/* Navigation */}
        <div className="flex justify-between">
          <button
            onClick={() => setStep(step - 1)}
            disabled={step === 1}
            className={`px-6 py-3 rounded-lg font-medium ${
              step === 1
                ? 'bg-gray-200 text-gray-400 cursor-not-allowed'
                : 'bg-gray-200 text-gray-700 hover:bg-gray-300'
            }`}
          >
            Previous
          </button>
          
          {step < 3 ? (
            <button
              onClick={() => setStep(step + 1)}
              disabled={!canProceedToNext()}
              className={`px-6 py-3 rounded-lg font-medium ${
                canProceedToNext()
                  ? 'bg-orange-600 text-white hover:bg-orange-700'
                  : 'bg-gray-200 text-gray-400 cursor-not-allowed'
              }`}
            >
              Next Step
            </button>
          ) : (
            <button
              onClick={handleSubmit}
              disabled={loading || !canProceedToNext()}
              className="px-8 py-3 bg-orange-600 text-white rounded-lg font-medium hover:bg-orange-700 disabled:opacity-50"
            >
              {loading ? 'Posting Job...' : 'Post Job'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

// Find Jobs Component (Worker View) - Enhanced with bidding
const JOBS_PAGE_SIZE = 20;

const FindJobs = () => {
  const navigate = useNavigate();
  const [jobs, setJobs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [biddingJob, setBiddingJob] = useState(null);
  // Contractual jobs this worker has already bid on (one bid per job)
  const [myBids, setMyBids] = useState({});
  const now = useNow(30000);
  const [filters, setFilters] = useState({
    type: '',
    category: '',
    search: '',
    sortBy: 'recent'
  });

  useEffect(() => {
    fetchJobs();
  }, [filters]);

  const fetchMyBids = useCallback(async () => {
    try {
      const response = await axios.get(`${API}/worker/applications`);
      const bids = {};
      response.data.filter((a) => a.type === 'contractual').forEach((a) => { bids[a.id] = a; });
      setMyBids(bids);
    } catch {
      setMyBids({});
    }
  }, []);

  useEffect(() => {
    fetchMyBids();
  }, [fetchMyBids]);

  // Search, sorting and paging happen on the server so every open job is reachable
  const fetchJobs = async ({ append = false } = {}) => {
    try {
      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
      }
      const params = new URLSearchParams();
      if (filters.type) params.append('type', filters.type);
      if (filters.category) params.append('category', filters.category);
      if (filters.search.trim()) params.append('search', filters.search.trim());
      params.append('status', 'open');
      params.append('sort', filters.sortBy);
      params.append('limit', JOBS_PAGE_SIZE);
      params.append('skip', append ? jobs.length : 0);

      const response = await axios.get(`${API}/jobs?${params.toString()}`);
      setJobs(prev => (append ? [...prev, ...response.data] : response.data));
      setHasMore(response.data.length === JOBS_PAGE_SIZE);
    } catch (error) {
      toast.error(getErrorMessage(error, 'Failed to fetch jobs'));
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  };

  const handleApply = async (jobId, jobType) => {
    try {
      if (jobType === 'daily') {
        // Apply to daily job
        await axios.post(`${API}/jobs/${jobId}/apply`, {
          message: "I am interested in this job and available to start immediately."
        });
        toast.success('Application submitted successfully!');
      } else {
        // Open bidding modal for contractual jobs
        const job = jobs.find(j => j.id === jobId);
        setBiddingJob(job);
        return;
      }
      fetchJobs(); // Refresh to update application counts
    } catch (error) {
      toast.error(getErrorMessage(error, 'Failed to apply'));
    }
  };

  const JobCard = ({ job }) => (
    <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-6 hover:shadow-md transition-shadow">
      <div className="flex justify-between items-start mb-4">
        <div className="flex-1">
          <div className="flex items-center gap-2 mb-2">
            <span className={`inline-flex items-center px-2 py-1 rounded-full text-xs font-medium ${
              job.type === 'daily' 
                ? 'bg-blue-100 text-blue-800' 
                : 'bg-purple-100 text-purple-800'
            }`}>
              {job.type === 'daily' ? (
                <>
                  <Zap className="w-3 h-3 mr-1" />
                  Daily Job
                </>
              ) : (
                <>
                  <Target className="w-3 h-3 mr-1" />
                  Contractual
                </>
              )}
            </span>
            <span className="text-xs text-gray-500 capitalize">{job.category}</span>
          </div>
          <h3 className="text-lg font-semibold text-gray-900 mb-2">{job.title}</h3>
          <p className="text-gray-600 text-sm line-clamp-2 mb-3">{job.description}</p>
        </div>
        {job.photos && job.photos.length > 0 && (
          <div className="ml-4 flex-shrink-0 w-24 h-24 rounded-lg overflow-hidden border border-gray-100">
            <img 
              src={assetUrl(job.photos[0])} 
              alt="Job preview" 
              className="w-full h-full object-cover"
              onError={(e) => {
                e.target.style.display = 'none';
              }}
            />
          </div>
        )}
        <div className="text-right ml-4">
          {job.type === 'contractual' && (isBiddingJob(job) || !job.budget_amount) ? (
            <>
              <div className="text-base font-bold text-orange-600 whitespace-nowrap">Quotation-based</div>
              <span className="text-xs text-gray-500">Send your quote</span>
            </>
          ) : (
            <>
              <div className="text-xl font-bold text-orange-600">₹{job.budget_amount.toLocaleString()}</div>
              {job.is_budget_negotiable && (
                <span className="text-xs text-green-600">Negotiable</span>
              )}
            </>
          )}
        </div>
      </div>

      {isBiddingJob(job) && <ContractCardDetails job={job} now={now} />}

      <div className="flex items-center text-sm text-gray-500 mb-4">
        <MapPin className="w-4 h-4 mr-1" />
        <span className="mr-4">{job.location?.address || 'Location not specified'}</span>
        <Clock className="w-4 h-4 mr-1" />
        <span>{formatTimeRange(job.preferred_time_window?.start, job.preferred_time_window?.end)}</span>
      </div>

      <div className="flex items-center justify-between">
        <div className="flex items-center space-x-4 text-sm text-gray-500">
          <span>{job.applications_count + job.bids_count} {job.type === 'daily' ? 'applications' : 'bids'}</span>
          <span>Posted {new Date(job.created_at).toLocaleDateString()}</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => navigate(`/jobs/${job.id}`)}
            className="px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors flex items-center"
          >
            <Eye className="w-4 h-4 mr-2" />
            Details
          </button>
          {job.type === 'contractual' && myBids[job.id] ? (
            <button
              onClick={() => navigate(`/jobs/${job.id}`)}
              className="px-4 py-2 border border-orange-300 text-orange-700 bg-orange-50 rounded-lg hover:bg-orange-100 transition-colors flex items-center"
              title={myBids[job.id].bid_status_label}
            >
              <CheckCircle className="w-4 h-4 mr-2" />
              View Your Bid
            </button>
          ) : (
            <button
              onClick={() => handleApply(job.id, job.type)}
              className="px-4 py-2 bg-orange-600 text-white rounded-lg hover:bg-orange-700 transition-colors flex items-center"
            >
              {job.type === 'daily' ? (
                <>
                  <Send className="w-4 h-4 mr-2" />
                  Apply Now
                </>
              ) : (
                <>
                  <DollarSign className="w-4 h-4 mr-2" />
                  Submit Your Bid
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <div className="p-6">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-900 mb-2">Find Jobs</h1>
        <p className="text-gray-600">Discover work opportunities in your area</p>
      </div>

      {/* Filters */}
      <div className="bg-white rounded-lg shadow-sm p-6 mb-6">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Search</label>
            <input
              type="text"
              value={filters.search}
              onChange={(e) => setFilters({...filters, search: e.target.value})}
              placeholder="Search jobs..."
              className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-orange-500 focus:border-orange-500"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Job Type</label>
            <select
              value={filters.type}
              onChange={(e) => setFilters({...filters, type: e.target.value})}
              className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-orange-500 focus:border-orange-500"
            >
              <option value="">All Types</option>
              <option value="daily">Daily Jobs</option>
              <option value="contractual">Contractual</option>
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Category</label>
            <select
              value={filters.category}
              onChange={(e) => setFilters({...filters, category: e.target.value})}
              className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-orange-500 focus:border-orange-500"
            >
              <option value="">All Categories</option>
              <option value="skilled">Skilled Work</option>
              <option value="daily_wage">Daily Wage</option>
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Sort By</label>
            <select
              value={filters.sortBy}
              onChange={(e) => setFilters({...filters, sortBy: e.target.value})}
              className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-orange-500 focus:border-orange-500"
            >
              <option value="recent">Most Recent</option>
              <option value="budget_high">Highest Budget</option>
              <option value="budget_low">Lowest Budget</option>
            </select>
          </div>
        </div>
      </div>

      {/* Jobs List */}
      {loading ? (
        <div className="space-y-4">
          {[1, 2, 3].map((i) => (
            <div key={i} className="bg-white rounded-lg p-6 animate-pulse">
              <div className="h-4 bg-gray-200 rounded w-1/4 mb-2"></div>
              <div className="h-6 bg-gray-200 rounded w-3/4 mb-2"></div>
              <div className="h-4 bg-gray-200 rounded w-full mb-4"></div>
              <div className="h-4 bg-gray-200 rounded w-1/2"></div>
            </div>
          ))}
        </div>
      ) : jobs.length > 0 ? (
        <div className="space-y-4">
          {jobs.map((job) => (
            <JobCard key={job.id} job={job} />
          ))}
          {hasMore && (
            <div className="text-center pt-2">
              <button
                onClick={() => fetchJobs({ append: true })}
                disabled={loadingMore}
                className="px-6 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 disabled:opacity-50"
              >
                {loadingMore ? 'Loading...' : 'Load more jobs'}
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="bg-white rounded-lg p-12 text-center">
          <Briefcase className="w-16 h-16 text-gray-300 mx-auto mb-4" />
          <h3 className="text-lg font-medium text-gray-900 mb-2">No jobs found</h3>
          <p className="text-gray-500 mb-4">Try adjusting your filters to see more jobs.</p>
          <button
            onClick={() => setFilters({ type: '', category: '', search: '', sortBy: 'recent' })}
            className="text-orange-600 hover:text-orange-700 font-medium"
          >
            Clear all filters
          </button>
        </div>
      )}

      {/* Contractual quotation form (review before the one-time submission) */}
      <BidQuotationModal
        job={biddingJob}
        isOpen={!!biddingJob}
        onClose={() => setBiddingJob(null)}
        onSubmitted={() => {
          fetchMyBids();
          fetchJobs();
        }}
      />
    </div>
  );
};

// Auth Pages (Modern UI matching WorkerLogin)
const AuthPage = () => {
  const [isLogin, setIsLogin] = useState(true);
  const [formData, setFormData] = useState({
    name: '',
    phone: '',
    email: '',
    password: '',
    email_or_phone: '',
    role: 'customer'
  });
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [confirmPassword, setConfirmPassword] = useState('');
  const [confirmTouched, setConfirmTouched] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const confirmPasswordRef = useRef(null);
  const { login } = useAuth();
  const navigate = useNavigate();

  const confirmPasswordError = !isLogin && confirmTouched
    ? getConfirmPasswordError(formData.password, confirmPassword)
    : null;

  const switchMode = (loginMode) => {
    setIsLogin(loginMode);
    setConfirmTouched(false);
  };

  useEffect(() => {
    const handleRedirect = async () => {
      try {
        const googleUser = await checkRedirectResult();
        if (googleUser) {
          setLoading(true);
          const payload = {
            email: googleUser.email,
            name: googleUser.displayName || 'Customer',
            role: 'customer',
            uid: googleUser.uid,
            photo_url: googleUser.photoURL
          };
          const response = await axios.post(`${API}/auth/google`, payload);
          login(response.data);
          toast.success('Signed in with Google successfully!');
          if (response.data.user?.role === 'admin') {
            navigate('/admin/dashboard', { replace: true });
          } else {
            navigate('/dashboard', { replace: true });
          }
        }
      } catch (err) {
        console.error('Redirect sign-in error:', err);
      } finally {
        setLoading(false);
      }
    };
    handleRedirect();
  }, [login, navigate]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!isLogin && getConfirmPasswordError(formData.password, confirmPassword)) {
      setConfirmTouched(true);
      confirmPasswordRef.current?.focus();
      return;
    }
    setLoading(true);

    try {
      const endpoint = isLogin ? '/auth/login' : '/auth/register';
      const identifier = (formData.email_or_phone || formData.email || formData.phone || '').trim();
      const email = (formData.email || '').trim();
      const phone = (formData.phone || '').trim();
      const data = isLogin
        ? {
            email_or_phone: identifier,
            phone: identifier,
            email: identifier.includes('@') ? identifier.toLowerCase() : undefined,
            password: formData.password
          }
        : {
            name: (formData.name || '').trim(),
            phone: phone,
            password: formData.password,
            role: 'customer',
            ...(email ? { email: email.toLowerCase() } : {})
          };

      const response = await axios.post(`${API}${endpoint}`, data);
      login(response.data);
      toast.success(isLogin ? 'Logged in successfully!' : 'Account created successfully!');
      if (response.data.user?.role === 'admin') {
        navigate('/admin/dashboard', { replace: true });
      } else {
        navigate('/dashboard', { replace: true });
      }
    } catch (error) {
      toast.error(getErrorMessage(error, 'An error occurred'));
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setLoading(true);
    try {
      const googleUser = await signInWithGoogle();
      if (!googleUser) {
        return;
      }
      const payload = {
        email: googleUser.email,
        name: googleUser.displayName || 'Customer',
        role: 'customer',
        uid: googleUser.uid,
        photo_url: googleUser.photoURL
      };
      const response = await axios.post(`${API}/auth/google`, payload);
      login(response.data);
      toast.success('Signed in with Google successfully!');
      if (response.data.user?.role === 'admin') {
        navigate('/admin/dashboard', { replace: true });
      } else {
        navigate('/dashboard', { replace: true });
      }
    } catch (error) {
      toast.error(getErrorMessage(error, 'Google sign-in failed. Please try again.'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-orange-50 to-amber-50 flex items-center justify-center p-4">
      <div className="max-w-md w-full my-6">
        {/* Customer Portal Header Branding */}
        <div className="text-center mb-6">
          <SanyuthLogo className="w-20 h-20 rounded-xl shadow-sm mx-auto mb-3" />
          <h1 className="text-4xl font-extrabold text-orange-600 tracking-tight">Sanyuth</h1>
          <p className="text-gray-600 font-medium text-sm mt-0.5">Customer Portal</p>
          <div className="inline-flex items-center px-3.5 py-1 rounded-full text-xs font-bold bg-orange-100 text-orange-800 border border-orange-200 mt-2.5">
            <Users className="w-3.5 h-3.5 mr-1.5 text-orange-600" />
            Hire Verified Professionals
          </div>
        </div>

        {/* Auth Card */}
        <div className="bg-white rounded-2xl shadow-xl border border-orange-100 p-8">
          {/* Tab Switcher */}
          <div className="flex mb-6 bg-gray-100 rounded-xl p-1">
            <button
              type="button"
              className={`flex-1 py-2 px-4 rounded-lg text-sm font-bold transition-all ${
                isLogin ? 'bg-white shadow-sm text-gray-900' : 'text-gray-500 hover:text-gray-700'
              }`}
              onClick={() => switchMode(true)}
            >
              Customer Login
            </button>
            <button
              type="button"
              className={`flex-1 py-2 px-4 rounded-lg text-sm font-bold transition-all ${
                !isLogin ? 'bg-white shadow-sm text-gray-900' : 'text-gray-500 hover:text-gray-700'
              }`}
              onClick={() => switchMode(false)}
            >
              Create Account
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {!isLogin && (
              <>
                <div>
                  <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">Full Name</label>
                  <div className="relative">
                    <User className="w-4 h-4 text-gray-400 absolute left-3 top-3.5" />
                    <input
                      type="text"
                      required
                      placeholder="e.g. Rahul Sharma"
                      className="w-full pl-9 pr-3 py-2.5 border border-gray-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
                      value={formData.name}
                      onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">Phone Number (10 digits)</label>
                  <div className="relative">
                    <Phone className="w-4 h-4 text-gray-400 absolute left-3 top-3.5" />
                    <input
                      type="tel"
                      required
                      maxLength={10}
                      placeholder="Enter 10-digit mobile number (e.g. 9876543210)"
                      className="w-full pl-9 pr-3 py-2.5 border border-gray-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
                      value={formData.phone}
                      onChange={(e) => setFormData({ ...formData, phone: e.target.value.replace(/\D/g, '').slice(0, 10) })}
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">Email (Optional)</label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-gray-400 absolute left-3 top-3.5" />
                    <input
                      type="email"
                      placeholder="e.g. rahul@example.com (optional)"
                      className="w-full pl-9 pr-3 py-2.5 border border-gray-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
                      value={formData.email}
                      onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                    />
                  </div>
                </div>
              </>
            )}

            {isLogin && (
              <div>
                <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
                  Email or Phone Number
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-gray-400 absolute left-3 top-3.5" />
                  <input
                    type="text"
                    required
                    placeholder="Enter registered email or 10-digit phone number"
                    className="w-full pl-9 pr-3 py-2.5 border border-gray-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
                    value={formData.email_or_phone !== undefined ? formData.email_or_phone : (formData.phone || formData.email || '')}
                    onChange={(e) => {
                      const val = e.target.value;
                      setFormData({
                        ...formData,
                        email_or_phone: val,
                        phone: val,
                        email: val.includes('@') ? val : ''
                      });
                    }}
                  />
                </div>
              </div>
            )}

            <div>
              <div className="flex justify-between items-center mb-1">
                <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider">Password</label>
                {!isLogin && <span className="text-[11px] text-gray-400">Min 6 characters</span>}
              </div>
              <div className="relative">
                <Lock className="w-4 h-4 text-gray-400 absolute left-3 top-3.5" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={isLogin ? undefined : 6}
                  placeholder={isLogin ? "Enter your password" : "Create a strong password (min 6 characters)"}
                  className="w-full pl-9 pr-10 py-2.5 border border-gray-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-orange-500"
                  value={formData.password}
                  onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3 top-3 text-gray-400 hover:text-gray-600"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {!isLogin && (
              <ConfirmPasswordField
                ref={confirmPasswordRef}
                id="customer-confirm-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                onBlur={() => confirmPassword && setConfirmTouched(true)}
                error={confirmPasswordError}
                showPassword={showConfirmPassword}
                onToggleShow={() => setShowConfirmPassword(!showConfirmPassword)}
              />
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full bg-orange-600 text-white py-3 px-4 rounded-xl hover:bg-orange-700 focus:outline-none focus:ring-2 focus:ring-orange-500 font-bold shadow-md shadow-orange-600/20 disabled:opacity-50 transition flex items-center justify-center text-sm"
            >
              {loading ? (
                <Loader2 className="w-4 h-4 animate-spin mr-2" />
              ) : (
                <ArrowRight className="w-4 h-4 mr-2" />
              )}
              {isLogin ? 'Sign In to Customer Portal' : 'Create Customer Account'}
            </button>
          </form>

          {/* Social Divider */}
          <div className="relative my-6">
            <div className="absolute inset-0 flex items-center">
              <div className="w-full border-t border-gray-200"></div>
            </div>
            <div className="relative flex justify-center text-xs uppercase">
              <span className="bg-white px-3 text-gray-400 font-bold tracking-wider">Or</span>
            </div>
          </div>

          {/* Google Sign-in */}
          <button
            type="button"
            onClick={handleGoogleSignIn}
            disabled={loading}
            className="w-full flex items-center justify-center gap-3 bg-white border border-gray-300 text-gray-700 py-2.5 px-4 rounded-xl hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-orange-500 font-semibold shadow-sm transition disabled:opacity-50 text-sm"
          >
            <svg className="w-4 h-4" viewBox="0 0 24 24">
              <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
              <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
              <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
              <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
            </svg>
            Continue with Google
          </button>

          {/* Quick Cross-Portal Switcher Links */}
          <div className="mt-6 pt-5 border-t border-gray-100 flex flex-col space-y-2 text-center text-xs text-gray-500">
            <div>
              Are you a service worker?{' '}
              <Link to="/worker-login" className="text-orange-600 font-bold hover:underline">
                Worker Portal Login →
              </Link>
            </div>
          </div>
        </div>

        {/* Benefits Footnote */}
        <div className="mt-6 text-center text-xs text-gray-500 space-y-1">
          <p className="flex items-center justify-center font-medium text-gray-600">
            <ShieldCheck className="w-4 h-4 text-emerald-600 mr-1" />
            Verified Service Professionals
          </p>
          <p className="text-[11px] text-gray-400">Book trusted plumbers, electricians, painters &amp; carpenters on demand.</p>
        </div>
      </div>
    </div>
  );
};

// Dashboard Components (existing code - same as before)
const CustomerDashboard = () => {
  const [jobs, setJobs] = useState([]);
  const [mobileMissing, setMobileMissing] = useState(false);
  const [stats, setStats] = useState({
    totalJobs: 0,
    activeJobs: 0,
    completedJobs: 0,
    totalApplications: 0
  });
  const navigate = useNavigate();

  useEffect(() => {
    fetchJobs();
    // Google sign-in customers have no mobile number until they add one in My Profile
    axios.get(`${API}/customers/profile`)
      .then((r) => setMobileMissing(!!r.data.mobile_number_missing))
      .catch(() => {});
  }, []);

  const fetchJobs = async () => {
    try {
      const response = await axios.get(`${API}/jobs`, { params: { mine: true, limit: 100 } });
      setJobs(response.data);
      
      // Calculate stats
      const total = response.data.length;
      const active = response.data.filter(job => ['open', 'bidding_closed', 'assigned', 'in_progress'].includes(job.status)).length;
      const completed = response.data.filter(job => job.status === 'completed').length;
      const totalApps = response.data.reduce((sum, job) => sum + job.applications_count + job.bids_count, 0);
      
      setStats({
        totalJobs: total,
        activeJobs: active,
        completedJobs: completed,
        totalApplications: totalApps
      });
    } catch (error) {
      toast.error('Failed to fetch jobs');
    }
  };

  return (
    <div className="p-6">
      <div className="mb-8">
        <h1 className="text-2xl font-bold text-gray-900 mb-2">Customer Dashboard</h1>
        <p className="text-gray-600">Manage your job postings and track applications</p>
      </div>

      {mobileMissing && (
        <div className="mb-8">
          <MobileNumberReminder onAction={() => navigate('/my-profile')} actionLabel="Complete Profile" />
        </div>
      )}

      {/* Stats Cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-6 mb-8">
        <div className="bg-white rounded-lg shadow-sm p-6 border border-orange-100">
          <div className="flex items-center">
            <div className="p-2 bg-orange-100 rounded-lg">
              <Briefcase className="w-6 h-6 text-orange-600" />
            </div>
            <div className="ml-4">
              <p className="text-sm font-medium text-gray-600">Total Jobs</p>
              <p className="text-2xl font-bold text-gray-900">{stats.totalJobs}</p>
            </div>
          </div>
        </div>

        <div className="bg-white rounded-lg shadow-sm p-6 border border-orange-100">
          <div className="flex items-center">
            <div className="p-2 bg-blue-100 rounded-lg">
              <Clock className="w-6 h-6 text-blue-600" />
            </div>
            <div className="ml-4">
              <p className="text-sm font-medium text-gray-600">Active Jobs</p>
              <p className="text-2xl font-bold text-gray-900">{stats.activeJobs}</p>
            </div>
          </div>
        </div>

        <div className="bg-white rounded-lg shadow-sm p-6 border border-orange-100">
          <div className="flex items-center">
            <div className="p-2 bg-green-100 rounded-lg">
              <CheckCircle className="w-6 h-6 text-green-600" />
            </div>
            <div className="ml-4">
              <p className="text-sm font-medium text-gray-600">Completed</p>
              <p className="text-2xl font-bold text-gray-900">{stats.completedJobs}</p>
            </div>
          </div>
        </div>

        <div className="bg-white rounded-lg shadow-sm p-6 border border-orange-100">
          <div className="flex items-center">
            <div className="p-2 bg-purple-100 rounded-lg">
              <Users className="w-6 h-6 text-purple-600" />
            </div>
            <div className="ml-4">
              <p className="text-sm font-medium text-gray-600">Applications</p>
              <p className="text-2xl font-bold text-gray-900">{stats.totalApplications}</p>
            </div>
          </div>
        </div>
      </div>

      {/* Quick Actions */}
      <div className="bg-white rounded-lg shadow-sm p-6 mb-8 border border-orange-100">
        <h2 className="text-lg font-semibold text-gray-900 mb-4">Quick Actions</h2>
        <div className="flex flex-wrap gap-4">
          <button 
            onClick={() => navigate('/post-job')}
            className="flex items-center px-4 py-2 bg-orange-600 text-white rounded-md hover:bg-orange-700 transition-colors"
          >
            <Plus className="w-4 h-4 mr-2" />
            Post New Job
          </button>
          <button 
            onClick={() => navigate('/my-jobs')}
            className="flex items-center px-4 py-2 border border-gray-300 text-gray-700 rounded-md hover:bg-gray-50 transition-colors"
          >
            <Briefcase className="w-4 h-4 mr-2" />
            Manage Jobs
          </button>
          <button 
            onClick={() => navigate('/messages')}
            className="flex items-center px-4 py-2 border border-gray-300 text-gray-700 rounded-md hover:bg-gray-50 transition-colors"
          >
            <MessageCircle className="w-4 h-4 mr-2" />
            View Messages
          </button>
          <button 
            onClick={() => navigate('/announcements')}
            className="flex items-center px-4 py-2 border border-gray-300 text-gray-700 rounded-md hover:bg-gray-50 transition-colors"
          >
            <Megaphone className="w-4 h-4 mr-2" />
            View Announcements
          </button>
        </div>
      </div>

      {/* Bids received for each contractual job */}
      <ContractBidsDashboardCard jobs={jobs} onOpen={(job) => navigate(`/jobs/${job.id}?tab=bids`)} />

      {/* Recent Jobs */}
      <div className="bg-white rounded-lg shadow-sm border border-orange-100">
        <div className="px-6 py-4 border-b border-gray-200 flex justify-between items-center">
          <h2 className="text-lg font-semibold text-gray-900">Recent Jobs</h2>
          <button
            onClick={() => navigate('/my-jobs')}
            className="text-orange-600 hover:text-orange-700 text-sm font-medium"
          >
            View All
          </button>
        </div>
        <div className="divide-y divide-gray-200">
          {jobs.slice(0, 5).map((job) => (
            <div 
              key={job.id} 
              className="px-6 py-4 hover:bg-gray-50 cursor-pointer"
              onClick={() => navigate(`/jobs/${job.id}`)}
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center flex-1">
                  {job.photos && job.photos.length > 0 && (
                    <div className="w-12 h-12 rounded-md overflow-hidden bg-gray-100 mr-4 flex-shrink-0">
                      <img 
                        src={assetUrl(job.photos[0])} 
                        alt="Job" 
                        className="w-full h-full object-cover"
                        onError={(e) => {
                          e.target.parentNode.style.display = 'none';
                        }}
                      />
                    </div>
                  )}
                  <div className="flex-1">
                    <h3 className="text-sm font-medium text-gray-900">{job.title}</h3>
                  <div className="flex items-center mt-1 space-x-4">
                    <div className="flex items-center text-sm text-gray-500">
                      <MapPin className="w-4 h-4 mr-1" />
                      {job.location?.address}
                    </div>
                    <div className="flex items-center text-sm text-gray-500">
                      <IndianRupee className="w-4 h-4 mr-1" />
                      {job.type === 'contractual' ? jobPriceText(job).replace('₹', '') : job.budget_amount}
                    </div>
                    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                      job.status === 'open' ? 'bg-green-100 text-green-800' :
                      job.status === 'assigned' ? 'bg-blue-100 text-blue-800' :
                      job.status === 'completed' ? 'bg-gray-100 text-gray-800' :
                      'bg-yellow-100 text-yellow-800'
                    }`}>
                      {jobStatusText(job.status)}
                    </span>
                  </div>
                </div>
              </div>
                <div className="text-right">
                  <p className="text-sm font-medium text-gray-900">
                    {job.applications_count + job.bids_count} {job.type === 'daily' ? 'Applications' : 'Bids'}
                  </p>
                  <p className="text-xs text-gray-500 capitalize">{job.type} Job</p>
                </div>
              </div>
            </div>
          ))}
        </div>
        {jobs.length === 0 && (
          <div className="px-6 py-8 text-center">
            <Briefcase className="w-12 h-12 text-gray-300 mx-auto mb-4" />
            <p className="text-gray-500">No jobs posted yet</p>
            <button 
              onClick={() => navigate('/post-job')}
              className="mt-4 text-orange-600 hover:text-orange-700 font-medium"
            >
              Post your first job
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

const WorkerDashboard = () => {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState({
    stats: {
      availableJobs: 0,
      appliedJobs: 0,
      activeJobs: 0,
      profileCompletion: 85,
    }
  });

  useEffect(() => {
    fetchDashboardData();
  }, []);

  const { user } = useAuth();
  const [workerProfile, setWorkerProfile] = useState(null);

  useEffect(() => {
    axios.get(`${API}/workers/profile`).then((r) => setWorkerProfile(r.data)).catch(() => {});
  }, []);

  const fetchDashboardData = async () => {
    try {
      setLoading(true);
      const response = await axios.get(`${API}/worker/dashboard-data`);
      setData(response.data);
    } catch (error) {
      console.error('Failed to fetch worker dashboard data:', error);
      toast.error('Failed to load dashboard data');
    } finally {
      setLoading(false);
    }
  };
  
  if (loading) {
    return (
      <div className="p-6">
        <div className="animate-pulse space-y-4">
          <div className="h-8 bg-gray-200 rounded w-1/4 mb-6"></div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {[1, 2, 3].map(i => <div key={i} className="h-48 bg-gray-100 rounded-lg shadow-sm border"></div>)}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="p-6 max-w-6xl mx-auto">
      <h1 className="text-2xl font-bold text-gray-900 mb-6">Worker Dashboard</h1>

      {workerProfile && (
        <div className="bg-white p-6 rounded-lg shadow-sm border mb-8 flex flex-col sm:flex-row sm:items-center gap-4" data-testid="worker-profile-summary">
          {workerProfile.profile_photo_url ? (
            <img src={assetUrl(workerProfile.profile_photo_url)} alt="Profile" className="w-16 h-16 rounded-full object-cover border-2 border-orange-200 flex-shrink-0" />
          ) : (
            <UserCircle className="w-16 h-16 text-gray-300 flex-shrink-0" />
          )}
          <div className="flex-1 min-w-0">
            <h2 className="text-lg font-semibold text-gray-900">{user?.name}</h2>
            {workerProfile.worker_type ? (
              <>
                <p className="text-gray-600 text-sm">
                  {[
                    workerProfile.worker_type === 'shop_based' ? 'Shop-Based Worker' : 'Freelancer',
                    [workerProfile.city, workerProfile.state].filter(Boolean).join(', ')
                  ].filter(Boolean).join(' · ')}
                </p>
                <div className="flex flex-wrap gap-1.5 mt-2" data-testid="dashboard-skills">
                  {[workerProfile.primary_skill, ...(workerProfile.additional_skills || [])].filter(Boolean).map((skill, i) => (
                    <span key={skill} className={`px-2.5 py-0.5 rounded-full text-xs ${i === 0 ? 'bg-orange-600 text-white' : 'bg-orange-100 text-orange-800'}`}>
                      {skill}
                    </span>
                  ))}
                </div>
              </>
            ) : (
              <p className="text-gray-600 text-sm">Add your skills, location and work details so customers know what you do.</p>
            )}
            {workerProfile.shop_name && <p className="text-sm text-gray-500">{workerProfile.shop_name}</p>}
          </div>
          <button
            onClick={() => navigate('/profile')}
            className="border border-gray-300 text-gray-700 py-2 px-4 rounded-md hover:bg-gray-50 transition-colors"
          >
            View Profile
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-8">
        <div className="bg-white p-6 rounded-lg shadow-sm border">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold">Available Jobs</h2>
            <Search className="w-5 h-5 text-orange-400" />
          </div>
          <p className="text-3xl font-bold text-orange-600">{data.stats.availableJobs}</p>
          <p className="text-gray-600 text-sm mb-4">In your area</p>
          <button 
            onClick={() => navigate('/find-jobs')}
            className="w-full bg-orange-600 text-white py-2 px-4 rounded-md hover:bg-orange-700 transition-colors"
          >
            Browse Jobs
          </button>
        </div>
        
        <div className="bg-white p-6 rounded-lg shadow-sm border">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold">Applied Jobs</h2>
            <Calendar className="w-5 h-5 text-blue-400" />
          </div>
          <p className="text-3xl font-bold text-blue-600">{data.stats.appliedJobs}</p>
          <p className="text-gray-600 text-sm mb-4">Total applications & bids</p>
          <button 
            onClick={() => navigate('/my-applications')}
            className="w-full border border-gray-300 text-gray-700 py-2 px-4 rounded-md hover:bg-gray-50 transition-colors"
          >
            View Applications
          </button>
        </div>
        
        <div className="bg-white p-6 rounded-lg shadow-sm border">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold">Reputation</h2>
            <Star className="w-5 h-5 text-yellow-500" />
          </div>
          <div className="flex items-end gap-2 mb-1">
            <p className="text-3xl font-bold text-gray-900">{data.stats.ratingAvg?.toFixed(1) || '0.0'}</p>
            <div className="mb-1.5">
              <StarRating rating={data.stats.ratingAvg || 0} />
            </div>
          </div>
          <p className="text-gray-600 text-sm mb-4">From {data.stats.reviewsCount || 0} reviews</p>
          <div className="w-full bg-gray-100 h-2 rounded-full overflow-hidden">
            <div 
              className="bg-yellow-400 h-full transition-all duration-500" 
              style={{ width: `${(data.stats.ratingAvg || 0) * 20}%` }}
            ></div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
        <RecentAnnouncements />

        {/* Recent Reviews Section */}
        <div className="bg-white rounded-lg shadow-sm border overflow-hidden">
          <div className="px-6 py-4 border-b border-gray-100 flex justify-between items-center bg-gray-50">
            <h2 className="text-lg font-bold text-gray-900">Latest Feedback</h2>
            <div className="flex items-center text-yellow-700 bg-yellow-50 px-2 py-1 rounded text-xs font-bold ring-1 ring-yellow-200">
              <Star className="w-3 h-3 mr-1 fill-current" />
              {data.stats.ratingAvg?.toFixed(1) || '0.0'}
            </div>
          </div>
          <div className="divide-y divide-gray-100">
            {data.recentReviews && data.recentReviews.length > 0 ? (
              data.recentReviews.map((review, idx) => (
                <div key={idx} className="p-4 space-y-2">
                  <div className="flex justify-between items-start">
                    <div>
                      <p className="text-sm font-bold text-gray-900">{review.reviewer_name}</p>
                      <StarRating rating={review.stars} />
                    </div>
                    <span className="text-[10px] text-gray-400 font-medium">
                      {new Date(review.created_at).toLocaleDateString()}
                    </span>
                  </div>
                  {review.comment && (
                    <p className="text-gray-600 text-sm italic leading-relaxed bg-gray-50 p-3 rounded-lg border-l-4 border-yellow-400">
                      "{review.comment}"
                    </p>
                  )}
                </div>
              ))
            ) : (
              <div className="p-12 text-center">
                <div className="w-16 h-16 bg-gray-50 rounded-full flex items-center justify-center mx-auto mb-4 border border-dashed border-gray-300">
                  <Star className="w-8 h-8 text-gray-300" />
                </div>
                <p className="text-gray-500 text-sm italic">No reviews yet. Complete jobs to build your reputation!</p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

// Short chip text for contractual bid statuses (daily application statuses are shown as before)
const BID_STATUS_SHORT = {
  pending: 'Submitted',
  selected: 'Selected',
  accepted: 'Accepted',
  rejected: 'Not selected',
  expired: 'Expired',
  declined: 'Declined'
};

// My Applications (Worker View)
const MyApplications = () => {
  const navigate = useNavigate();
  const [applications, setApplications] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const fetchApplications = async () => {
      try {
        const response = await axios.get(`${API}/worker/applications`);
        setApplications(response.data);
      } catch (error) {
        toast.error(getErrorMessage(error, 'Failed to load your applications'));
      } finally {
        setLoading(false);
      }
    };
    fetchApplications();
  }, []);

  const statusStyles = {
    accepted: 'bg-green-100 text-green-700',
    rejected: 'bg-red-100 text-red-700',
    pending: 'bg-blue-100 text-blue-700',
    selected: 'bg-amber-100 text-amber-800',
    expired: 'bg-red-100 text-red-700',
    declined: 'bg-gray-100 text-gray-700'
  };

  return (
    <div className="p-6 max-w-4xl mx-auto">
      <h1 className="text-2xl font-bold text-gray-900 mb-2">My Applications</h1>
      <p className="text-gray-600 mb-6">Every job you have applied to or bid on</p>

      {loading ? (
        <div className="flex justify-center p-8">
          <Loader2 className="w-8 h-8 text-orange-500 animate-spin" />
        </div>
      ) : applications.length === 0 ? (
        <div className="bg-white rounded-lg p-12 text-center border">
          <Briefcase className="w-16 h-16 text-gray-300 mx-auto mb-4" />
          <p className="text-gray-500 mb-4">You haven't applied to any jobs yet.</p>
          <button
            onClick={() => navigate('/find-jobs')}
            className="text-orange-600 hover:text-orange-700 font-medium"
          >
            Find jobs
          </button>
        </div>
      ) : (
        <div className="bg-white rounded-lg shadow-sm border divide-y divide-gray-100">
          {applications.map((app) => (
            <div
              key={app.id}
              className="p-4 hover:bg-gray-50 transition-colors cursor-pointer flex justify-between items-center"
              onClick={() => navigate(`/jobs/${app.id}`)}
            >
              <div>
                <h3 className="font-bold text-gray-900">{app.title}</h3>
                <div className="flex items-center gap-3 mt-1 text-sm text-gray-500">
                  <span>{app.my_quotation != null ? `Your quote ${formatINR(app.my_quotation)}` : `₹${app.budget_amount?.toLocaleString()}`}</span>
                  <span className="capitalize">{app.type} job</span>
                  <span>Applied {new Date(app.applied_at).toLocaleDateString()}</span>
                </div>
                {app.bid_status_label && (
                  <p className="text-sm text-gray-600 mt-1">{app.bid_status_label}</p>
                )}
              </div>
              <span className={`text-xs px-2 py-1 rounded-full font-bold uppercase ${statusStyles[app.application_status] || statusStyles.pending}`}>
                {BID_STATUS_SHORT[app.application_status] && app.my_quotation != null ? BID_STATUS_SHORT[app.application_status] : app.application_status}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

// Main App Layout
const AppLayout = ({ children }) => {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [activeRoute, setActiveRoute] = useState('dashboard');

  return (
    <div className="flex h-screen bg-gray-50">
      <Sidebar 
        isOpen={sidebarOpen} 
        onClose={() => setSidebarOpen(false)} 
        activeRoute={activeRoute}
        setActiveRoute={setActiveRoute}
      />
      
      <div className="flex-1 flex flex-col overflow-hidden">
        <Header onMenuClick={() => setSidebarOpen(true)} />
        
        <main className="flex-1 overflow-x-hidden overflow-y-auto">
          {children}
        </main>
      </div>
    </div>
  );
};

// Protected Route Component
// standalone: render without the dashboard layout (sidebar and header)
const ProtectedRoute = ({ children, requiredRole, standalone = false }) => {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="flex items-center justify-center h-screen">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-orange-600"></div>
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/auth" replace />;
  }

  if (requiredRole && user.role !== requiredRole) {
    return <Navigate to="/dashboard" replace />;
  }

  // New workers finish the Worker Profile Setup before using the rest of the portal
  if (user.role === 'worker' && user.worker_profile_setup_completed === false && !location.pathname.startsWith(WORKER_SETUP_PATH)) {
    return <Navigate to={WORKER_SETUP_PATH} replace />;
  }

  return standalone ? children : <AppLayout>{children}</AppLayout>;
};

const WorkerProfileSetupPage = () => {
  const { user, refreshUser, logout } = useAuth();
  if (user?.worker_profile_setup_completed !== false) {
    return <Navigate to="/dashboard" replace />;
  }
  return <WorkerProfileSetup onCompleted={refreshUser} onLogout={logout} />;
};

// Main App Component
function App() {
  const { user, loading, authError, retryAuth, logout } = useAuth();

  if (loading) {
    return (
      <div className="flex items-center justify-center h-screen bg-gradient-to-br from-orange-50 to-amber-50">
        <div className="text-center">
          <SanyuthLogo className="w-16 h-16 rounded-xl shadow-sm mx-auto mb-4" />
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-orange-600 mx-auto mb-4"></div>
          <h2 className="text-xl font-semibold text-orange-600">Sanyuth</h2>
          <p className="text-gray-600">Loading...</p>
        </div>
      </div>
    );
  }

  // A saved session exists but the server couldn't be reached: offer a retry instead of logging out
  if (authError && !user) {
    return (
      <div className="flex items-center justify-center h-screen bg-gradient-to-br from-orange-50 to-amber-50">
        <div className="text-center max-w-sm px-4">
          <SanyuthLogo className="w-16 h-16 rounded-xl shadow-sm mx-auto mb-3" />
          <h2 className="text-xl font-semibold text-orange-600 mb-2">Sanyuth</h2>
          <p className="text-gray-600 mb-6">We couldn't reach the server. Please check your connection.</p>
          <div className="flex gap-3 justify-center">
            <button
              onClick={retryAuth}
              className="px-4 py-2 bg-orange-600 text-white rounded-md hover:bg-orange-700"
            >
              Retry
            </button>
            <button
              onClick={logout}
              className="px-4 py-2 border border-gray-300 text-gray-700 rounded-md hover:bg-gray-50"
            >
              Log out
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="App">
      <BrowserRouter>
        <Routes>
          {/* Regular User Authentication */}
          <Route 
            path="/auth" 
            element={user ? (user.role === 'admin' ? <Navigate to="/admin/dashboard" replace /> : <Navigate to="/dashboard" replace />) : <AuthPage />} 
          />

          {/* Dedicated Worker Login - Separate URL matching Sanyuth UI */}
          <Route 
            path="/worker-login" 
            element={user ? (user.role === 'admin' ? <Navigate to="/admin/dashboard" replace /> : <Navigate to="/dashboard" replace />) : <WorkerLogin />} 
          />

          {/* Admin Login - Separate URL */}
          <Route 
            path="/admin-login" 
            element={user?.role === 'admin' ? <Navigate to="/admin/dashboard" replace /> : <AdminLogin />} 
          />
          
          {/* User Dashboards */}
          <Route
            path="/dashboard"
            element={
              <ProtectedRoute>
                {user?.role === 'customer' && <CustomerDashboard />}
                {user?.role === 'worker' && <WorkerDashboard />}
                {user?.role === 'admin' && <Navigate to="/admin/dashboard" replace />}
              </ProtectedRoute>
            }
          />

          {/* Customer Routes */}
          <Route
            path="/post-job"
            element={
              <ProtectedRoute requiredRole="customer">
                <PostJobForm />
              </ProtectedRoute>
            }
          />

          <Route
            path="/my-jobs"
            element={
              <ProtectedRoute requiredRole="customer">
                <MyJobs />
              </ProtectedRoute>
            }
          />

          <Route
            path="/jobs/:jobId"
            element={
              <ProtectedRoute>
                <JobDetails />
              </ProtectedRoute>
            }
          />

          <Route
            path="/my-profile"
            element={
              <ProtectedRoute requiredRole="customer">
                <CustomerProfilePage />
              </ProtectedRoute>
            }
          />

          {/* Worker Routes */}
          <Route
            path="/find-jobs"
            element={
              <ProtectedRoute requiredRole="worker">
                <FindJobs />
              </ProtectedRoute>
            }
          />

          <Route
            path="/profile"
            element={
              <ProtectedRoute requiredRole="worker">
                <WorkerProfile />
              </ProtectedRoute>
            }
          />

          {/* Worker Profile Setup wizard and its Review page (outside the dashboard layout) */}
          <Route
            path={WORKER_SETUP_PATH}
            element={
              <ProtectedRoute requiredRole="worker" standalone>
                <WorkerProfileSetupPage />
              </ProtectedRoute>
            }
          />
          <Route
            path={`${WORKER_SETUP_PATH}/review`}
            element={
              <ProtectedRoute requiredRole="worker" standalone>
                <WorkerProfileSetupPage />
              </ProtectedRoute>
            }
          />

          <Route
            path="/my-applications"
            element={
              <ProtectedRoute requiredRole="worker">
                <MyApplications />
              </ProtectedRoute>
            }
          />

          {/* Admin Routes - Separate Portal */}
          <Route
            path="/admin/dashboard"
            element={
              <ProtectedRoute requiredRole="admin">
                <AdminDashboardComponent />
              </ProtectedRoute>
            }
          />

          <Route
            path="/admin/users"
            element={
              <ProtectedRoute requiredRole="admin">
                <AdminUserManagementComponent />
              </ProtectedRoute>
            }
          />

          <Route
            path="/admin/disputes"
            element={
              <ProtectedRoute requiredRole="admin">
                <AdminDisputeManagementComponent />
              </ProtectedRoute>
            }
          />

          <Route
            path="/admin/support"
            element={
              <ProtectedRoute requiredRole="admin">
                <AdminSupportTickets />
              </ProtectedRoute>
            }
          />

          <Route
            path="/admin/analytics"
            element={
              <ProtectedRoute requiredRole="admin">
                <AdminAnalyticsComponent />
              </ProtectedRoute>
            }
          />

          <Route
            path="/admin/features"
            element={
              <ProtectedRoute requiredRole="admin">
                <AdminNewFeaturesOverview />
              </ProtectedRoute>
            }
          />

          <Route
            path="/admin/worker-verifications"
            element={
              <ProtectedRoute requiredRole="admin">
                <AdminWorkerVerification />
              </ProtectedRoute>
            }
          />

          <Route
            path="/admin/announcements"
            element={
              <ProtectedRoute requiredRole="admin">
                <AdminAnnouncements />
              </ProtectedRoute>
            }
          />

          {/* Announcements (customers and workers) */}
          <Route
            path="/announcements"
            element={
              <ProtectedRoute>
                {user?.role === 'admin' ? <Navigate to="/admin/announcements" replace /> : <AnnouncementsPage />}
              </ProtectedRoute>
            }
          />

          {/* Worker Verification Route */}
          <Route
            path="/identity-verification"
            element={
              <ProtectedRoute requiredRole="worker">
                <WorkerVerification currentUser={user} />
              </ProtectedRoute>
            }
          />

          {/* Help Center (customers and workers) */}
          <Route
            path="/help"
            element={
              <ProtectedRoute>
                {user?.role === 'admin' ? <Navigate to="/admin/support" replace /> : <HelpCenter user={user} />}
              </ProtectedRoute>
            }
          />

          {/* Messaging Routes */}
          <Route
            path="/messages"
            element={
              <ProtectedRoute>
                <MessagingHub user={user} />
              </ProtectedRoute>
            }
          />

          {/* Default Routes */}
          <Route
            path="/"
            element={
              user ? (
                user.role === 'admin' ? <Navigate to="/admin/dashboard" replace /> : <Navigate to="/dashboard" replace />
              ) : <Navigate to="/auth" replace />
            }
          />

          {/* Admin Access */}
          <Route
            path="/admin"
            element={<Navigate to="/admin-login" replace />}
          />
          
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Routes>
      </BrowserRouter>
      
      <Toaster 
        position="top-right"
        toastOptions={{
          duration: 3000,
          style: {
            background: '#fff',
            color: '#374151',
            border: '1px solid #d1d5db'
          }
        }}
      />
    </div>
  );
}

// Wrap App with AuthProvider
export default function AppWithAuth() {
  return (
    <AuthProvider>
      <App />
    </AuthProvider>
  );
}