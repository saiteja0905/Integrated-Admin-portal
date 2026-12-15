import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { 
  Users, 
  Briefcase, 
  IndianRupee, 
  AlertTriangle, 
  TrendingUp, 
  Shield, 
  Settings, 
  Bell,
  Eye,
  CheckCircle,
  XCircle,
  Flag,
  FileText,
  BarChart3,
  UserCheck,
  MessageSquare,
  Activity,
  Calendar,
  Search,
  Filter,
  Download,
  Plus,
  Edit,
  Trash2,
  AlertCircle,
  Clock,
  Star,
  Phone,
  Mail,
  MapPin,
  DollarSign,
  Target
} from 'lucide-react';
import { toast } from 'sonner';
import axios from 'axios';
import { API, getErrorMessage } from '../lib/api';
import { ContractBidHistory } from './ContractBidding';

// Main Admin Dashboard Component
export const AdminDashboard = () => {
  const navigate = useNavigate();
  const [dashboardStats, setDashboardStats] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetchDashboardStats();
  }, []);

  const fetchDashboardStats = async () => {
    try {
      const response = await axios.get(`${API}/admin/dashboard`);
      setDashboardStats(response.data);
    } catch (error) {
      toast.error('Failed to fetch dashboard data');
    } finally {
      setLoading(false);
    }
  };

  if (loading) {
    return <AdminDashboardSkeleton />;
  }

  return (
    <div className="p-6 space-y-8">
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-3xl font-bold text-gray-900">Admin Dashboard</h1>
          <p className="text-gray-600">Complete platform oversight and management</p>
        </div>
        <div className="flex items-center space-x-4">
          <button
            onClick={() => navigate('/admin/announcements')}
            className="px-4 py-2 bg-orange-600 text-white rounded-lg hover:bg-orange-700"
          >
            <Plus className="w-4 h-4 mr-2 inline" />
            New Announcement
          </button>
        </div>
      </div>

      {/* Key Metrics Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
        <MetricCard
          title="Total Users"
          value={dashboardStats?.total_users || 0}
          icon={Users}
          color="blue"
          subtext={`${dashboardStats?.total_customers || 0} customers, ${dashboardStats?.total_workers || 0} workers`}
        />
        <MetricCard
          title="Active Jobs"
          value={dashboardStats?.active_jobs || 0}
          icon={Briefcase}
          color="green"
          subtext={`${dashboardStats?.completed_jobs || 0} completed`}
        />
        <MetricCard
          title="Monthly Revenue"
          value={`₹${(dashboardStats?.total_revenue_month || 0).toLocaleString()}`}
          icon={IndianRupee}
          color="orange"
          subtext={`₹${(dashboardStats?.total_revenue_today || 0).toLocaleString()} today`}
        />
        <MetricCard
          title="Pending Issues"
          value={(dashboardStats?.pending_disputes || 0) + (dashboardStats?.pending_kyc || 0)}
          icon={AlertTriangle}
          color="red"
          subtext={`${dashboardStats?.pending_disputes || 0} disputes, ${dashboardStats?.pending_kyc || 0} KYC`}
        />
      </div>

      {/* Charts and Recent Activity */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Revenue Chart */}
        <div className="lg:col-span-2 bg-white rounded-lg shadow-sm border p-6">
          <h3 className="text-lg font-semibold mb-4">Revenue Overview</h3>
          <div className="flex h-64 items-end pb-8 gap-4 px-4 overflow-x-auto border-b border-l">
            {/* CSS Bar Chart Simulation */}
            {[45, 60, 30, 80, 50, 95, 75].map((val, idx) => (
              <div key={idx} className="flex flex-col items-center flex-1 group">
                <div 
                  className="w-full bg-orange-500 hover:bg-orange-600 rounded-t-sm transition-all duration-300 relative"
                  style={{ height: `${val}%` }}
                >
                  <span className="absolute -top-6 left-1/2 -translate-x-1/2 text-xs font-bold text-gray-600 opacity-0 group-hover:opacity-100 transition-opacity">
                    ₹{val * 1000}
                  </span>
                </div>
                <span className="text-xs text-gray-500 mt-2">Day {idx + 1}</span>
              </div>
            ))}
          </div>
        </div>

        {/* Recent Activities */}
        <div className="bg-white rounded-lg shadow-sm border p-6">
          <h3 className="text-lg font-semibold mb-4">Recent Activities</h3>
          <div className="space-y-4">
            {dashboardStats?.recent_activities?.map((activity, index) => (
              <div key={index} className="flex items-center space-x-3">
                <div className="w-2 h-2 bg-orange-500 rounded-full"></div>
                <div className="flex-1">
                  <p className="text-sm text-gray-900">{activity.description}</p>
                  <p className="text-xs text-gray-500">{activity.time}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Top Performing Workers */}
      <div className="bg-white rounded-lg shadow-sm border p-6">
        <h3 className="text-lg font-semibold mb-4">Top Performing Workers</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b">
                <th className="text-left py-2">Name</th>
                <th className="text-left py-2">Rating</th>
                <th className="text-left py-2">Reviews</th>
                <th className="text-left py-2">Status</th>
              </tr>
            </thead>
            <tbody>
              {dashboardStats?.top_performing_workers?.map((worker, index) => (
                <tr key={index} className="border-b">
                  <td className="py-2">{worker.name}</td>
                  <td className="py-2">
                    <div className="flex items-center">
                      <Star className="w-4 h-4 text-yellow-400 mr-1" />
                      {worker.rating_avg}
                    </div>
                  </td>
                  <td className="py-2">{worker.reviews_count}</td>
                  <td className="py-2">
                    <span className="px-2 py-1 bg-green-100 text-green-800 rounded-full text-xs">
                      Active
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

// Metric Card Component
const MetricCard = ({ title, value, icon: Icon, color, subtext }) => {
  const colorClasses = {
    blue: 'bg-blue-100 text-blue-600',
    green: 'bg-green-100 text-green-600',
    orange: 'bg-orange-100 text-orange-600',
    red: 'bg-red-100 text-red-600'
  };

  return (
    <div className="bg-white rounded-lg shadow-sm border p-6">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-sm font-medium text-gray-600">{title}</p>
          <p className="text-2xl font-bold text-gray-900 mt-1">{value}</p>
          {subtext && <p className="text-xs text-gray-500 mt-1">{subtext}</p>}
        </div>
        <div className={`p-3 rounded-lg ${colorClasses[color]}`}>
          <Icon className="w-6 h-6" />
        </div>
      </div>
    </div>
  );
};

// User Management: customer, worker and admin accounts (see AdminUserManagement.js)
export { AdminUserManagement } from './AdminUserManagement';

// Dispute Management Component
export const AdminDisputeManagement = () => {
  const [disputes, setDisputes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedDispute, setSelectedDispute] = useState(null);

  useEffect(() => {
    fetchDisputes();
  }, []);

  const fetchDisputes = async () => {
    try {
      const response = await axios.get(`${API}/admin/disputes`);
      setDisputes(response.data);
    } catch (error) {
      toast.error('Failed to fetch disputes');
    } finally {
      setLoading(false);
    }
  };

  const handleDisputeAction = async (disputeId, actionType, details = {}) => {
    try {
      await axios.post(`${API}/admin/disputes/${disputeId}/action`, {
        action_type: actionType,
        details,
        notes: details.notes || ''
      });
      toast.success('Action completed successfully');
      fetchDisputes();
    } catch (error) {
      toast.error('Failed to process action');
    }
  };

  return (
    <div className="p-6 space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Dispute Management</h1>
          <p className="text-gray-600">Resolve customer and worker disputes</p>
        </div>
        <div className="flex items-center space-x-2">
          <span className="text-sm text-gray-500">
            {disputes.filter(d => d.status === 'open').length} Open Disputes
          </span>
        </div>
      </div>

      {/* Dispute Queue */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Open Disputes */}
        <div className="bg-white rounded-lg shadow-sm border">
          <div className="px-4 py-3 border-b bg-red-50">
            <h3 className="font-medium text-red-800">Open ({disputes.filter(d => d.status === 'open').length})</h3>
          </div>
          <div className="p-4 space-y-3 max-h-96 overflow-y-auto">
            {disputes.filter(d => d.status === 'open').map((dispute) => (
              <DisputeCard
                key={dispute.id}
                dispute={dispute}
                onSelect={() => setSelectedDispute(dispute)}
                onAction={handleDisputeAction}
              />
            ))}
          </div>
        </div>

        {/* Under Review */}
        <div className="bg-white rounded-lg shadow-sm border">
          <div className="px-4 py-3 border-b bg-yellow-50">
            <h3 className="font-medium text-yellow-800">Under Review ({disputes.filter(d => d.status === 'under_review').length})</h3>
          </div>
          <div className="p-4 space-y-3 max-h-96 overflow-y-auto">
            {disputes.filter(d => d.status === 'under_review').map((dispute) => (
              <DisputeCard
                key={dispute.id}
                dispute={dispute}
                onSelect={() => setSelectedDispute(dispute)}
                onAction={handleDisputeAction}
              />
            ))}
          </div>
        </div>

        {/* Resolved */}
        <div className="bg-white rounded-lg shadow-sm border">
          <div className="px-4 py-3 border-b bg-green-50">
            <h3 className="font-medium text-green-800">Resolved ({disputes.filter(d => d.status === 'resolved').length})</h3>
          </div>
          <div className="p-4 space-y-3 max-h-96 overflow-y-auto">
            {disputes.filter(d => d.status === 'resolved').map((dispute) => (
              <DisputeCard
                key={dispute.id}
                dispute={dispute}
                onSelect={() => setSelectedDispute(dispute)}
                onAction={handleDisputeAction}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

// Dispute Card Component
const DisputeCard = ({ dispute, onSelect, onAction }) => {
  const severityColors = {
    low: 'bg-blue-100 text-blue-800',
    medium: 'bg-yellow-100 text-yellow-800',
    high: 'bg-red-100 text-red-800',
    critical: 'bg-purple-100 text-purple-800'
  };

  return (
    <div
      className="p-3 border rounded-lg cursor-pointer hover:bg-gray-50"
      onClick={onSelect}
    >
      <div className="flex items-start justify-between mb-2">
        <h4 className="font-medium text-sm">{dispute.title}</h4>
        <span className={`px-2 py-1 rounded-full text-xs ${severityColors[dispute.severity]}`}>
          {dispute.severity}
        </span>
      </div>
      <p className="text-xs text-gray-600 mb-2 line-clamp-2">{dispute.description}</p>
      <div className="flex items-center justify-between text-xs text-gray-500">
        <span>{dispute.category}</span>
        <span>{new Date(dispute.created_at).toLocaleDateString()}</span>
      </div>
    </div>
  );
};

// Analytics Component
export const AdminAnalytics = () => {
  const [analytics, setAnalytics] = useState({
    revenue: null,
    jobs: null,
    users: null
  });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetchAnalytics();
  }, []);

  const fetchAnalytics = async () => {
    try {
      const [revenueRes, jobsRes] = await Promise.all([
        axios.get(`${API}/admin/analytics/revenue?period=month`),
        axios.get(`${API}/admin/analytics/jobs`)
      ]);

      setAnalytics({
        revenue: revenueRes.data,
        jobs: jobsRes.data,
        users: { total_users: 150, growth_rate: 12.5 } // Mock data
      });
    } catch (error) {
      toast.error('Failed to fetch analytics');
    } finally {
      setLoading(false);
    }
  };

  if (loading) {
    return <div className="p-6"><div className="animate-pulse">Loading analytics...</div></div>;
  }

  return (
    <div className="p-6 space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">Platform Analytics</h1>
        <p className="text-gray-600">Insights and performance metrics</p>
      </div>

      {/* Key Metrics */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="bg-white rounded-lg shadow-sm border p-6">
          <h3 className="text-lg font-semibold mb-4">Revenue Analytics</h3>
          <div className="space-y-2">
            <div className="text-3xl font-bold text-green-600">
              ₹{analytics.revenue?.total_revenue?.toLocaleString() || 0}
            </div>
            <div className="text-sm text-gray-600">
              {analytics.revenue?.total_transactions || 0} transactions
            </div>
          </div>
        </div>

        <div className="bg-white rounded-lg shadow-sm border p-6">
          <h3 className="text-lg font-semibold mb-4">Job Performance</h3>
          <div className="space-y-2">
            <div className="text-3xl font-bold text-blue-600">
              {analytics.jobs?.completion_rate || 0}%
            </div>
            <div className="text-sm text-gray-600">
              {analytics.jobs?.completed_jobs || 0} / {analytics.jobs?.total_jobs || 0} jobs completed
            </div>
          </div>
        </div>

        <div className="bg-white rounded-lg shadow-sm border p-6">
          <h3 className="text-lg font-semibold mb-4">User Growth</h3>
          <div className="space-y-2">
            <div className="text-3xl font-bold text-purple-600">
              {analytics.users?.growth_rate || 0}%
            </div>
            <div className="text-sm text-gray-600">
              Monthly growth rate
            </div>
          </div>
        </div>
      </div>

      {/* Category Performance */}
      <div className="bg-white rounded-lg shadow-sm border p-6">
        <h3 className="text-lg font-semibold mb-4">Job Category Performance</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b">
                <th className="text-left py-2">Category</th>
                <th className="text-left py-2">Job Count</th>
                <th className="text-left py-2">Avg Amount</th>
                <th className="text-left py-2">Performance</th>
              </tr>
            </thead>
            <tbody>
              {analytics.jobs?.category_stats?.map((category, index) => (
                <tr key={index} className="border-b">
                  <td className="py-2 capitalize">{category._id}</td>
                  <td className="py-2">{category.job_count}</td>
                  <td className="py-2">₹{Math.round(category.avg_amount).toLocaleString()}</td>
                  <td className="py-2">
                    <div className="w-full bg-gray-200 rounded-full h-2">
                      <div 
                        className="bg-orange-600 h-2 rounded-full" 
                        style={{ width: `${(category.job_count / analytics.jobs.total_jobs) * 100}%` }}
                      ></div>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

// Dashboard Skeleton
const AdminDashboardSkeleton = () => (
  <div className="p-6 space-y-8 animate-pulse">
    <div className="h-8 bg-gray-200 rounded w-1/4"></div>
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
      {[1, 2, 3, 4].map((i) => (
        <div key={i} className="h-24 bg-gray-200 rounded-lg"></div>
      ))}
    </div>
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      <div className="lg:col-span-2 h-64 bg-gray-200 rounded-lg"></div>
      <div className="h-64 bg-gray-200 rounded-lg"></div>
    </div>
  </div>
);

// Admin Contract Management (route /admin/features): assigned contracts
export const AdminNewFeaturesOverview = () => {
  const [chainingData, setChainingData] = useState(null);
  const [fairStartData, setFairStartData] = useState(null);
  const [askProData, setAskProData] = useState(null);
  const [hiredJobsData, setHiredJobsData] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetchAllMetrics();
  }, []);

  const fetchAllMetrics = async () => {
    try {
      setLoading(true);
      const token = localStorage.getItem('token');
      const headers = { Authorization: `Bearer ${token}` };

      const [ch, fs, pro, hired] = await Promise.all([
        axios.get(`${API}/admin/job-chaining`, { headers }).catch(() => ({ data: null })),
        axios.get(`${API}/admin/fair-start`, { headers }).catch(() => ({ data: null })),
        axios.get(`${API}/admin/ask-pro`, { headers }).catch(() => ({ data: null })),
        axios.get(`${API}/admin/hired-jobs`, { headers }).catch(() => ({ data: null }))
      ]);

      setChainingData(ch.data);
      setFairStartData(fs.data);
      setAskProData(pro.data);
      setHiredJobsData(hired.data);
    } catch (err) {
      console.error(err);
      toast.error('Failed to load features analytics');
    } finally {
      setLoading(false);
    }
  };

  if (loading) {
    return <div className="p-6"><div className="animate-pulse">Loading Contract Management...</div></div>;
  }

  return (
    <div className="p-6 space-y-8">
      <div>
        <h1 className="text-3xl font-bold text-gray-900">Contract Management</h1>
        <p className="text-gray-600">Contractual jobs that have been assigned to workers</p>
      </div>

      <HiredJobsTable data={hiredJobsData} />
    </div>
  );
};

const HIRING_STATUS_STYLES = {
  assigned: { label: 'Hired', className: 'bg-blue-100 text-blue-800' },
  in_progress: { label: 'In Progress', className: 'bg-amber-100 text-amber-800' },
  completed: { label: 'Completed', className: 'bg-green-100 text-green-800' },
  cancelled: { label: 'Cancelled', className: 'bg-gray-100 text-gray-700' }
};

const formatHiredDate = (value) => {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? '—'
    : date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
};

const HiredJobsTable = ({ data }) => {
  const hiredJobs = data?.hired_jobs || [];
  // Contractual rows can expand to show their bidding history
  const [openHistory, setOpenHistory] = useState(null);

  return (
    <div className="bg-white p-6 rounded-2xl border border-gray-200 shadow-sm">
      <div className="flex justify-between items-center mb-4">
        <h3 className="font-bold text-gray-900 text-lg">🤝 Assigned Contracts</h3>
        <span className="px-2.5 py-1 bg-orange-100 text-orange-800 rounded-full text-xs font-bold">
          {hiredJobs.length} Assigned
        </span>
      </div>

      {!data ? (
        <p className="text-sm text-gray-500">Assigned contracts could not be loaded. Refresh the page to try again.</p>
      ) : hiredJobs.length === 0 ? (
        <p className="text-sm text-gray-500">No contracts have been assigned yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-gray-600">
                <th className="text-left py-2 pr-4 font-medium">Job</th>
                <th className="text-left py-2 pr-4 font-medium">Customer</th>
                <th className="text-left py-2 pr-4 font-medium">Hired Worker</th>
                <th className="text-left py-2 pr-4 font-medium">Worker Type / Business Details</th>
                <th className="text-right py-2 pr-4 font-medium">Final Hiring Amount</th>
                <th className="text-left py-2 pr-4 font-medium">Status</th>
                <th className="text-left py-2 font-medium">Hired On</th>
              </tr>
            </thead>
            <tbody>
              {hiredJobs.map((job) => {
                const status = HIRING_STATUS_STYLES[job.status] || {
                  label: job.status ? job.status.replace(/_/g, ' ') : 'Unknown',
                  className: 'bg-gray-100 text-gray-700'
                };
                const isContract = job.job_type === 'contractual';
                const historyOpen = openHistory === job.assignment_id;
                return (
                  <React.Fragment key={job.assignment_id}>
                  <tr className={`align-top ${historyOpen ? '' : 'border-b last:border-b-0'}`}>
                    <td className="py-3 pr-4">
                      <p className="font-medium text-gray-900">{job.job_title}</p>
                      {job.job_type && <p className="text-xs text-gray-500 capitalize">{job.job_type}</p>}
                      {isContract && job.job_id && (
                        <button
                          type="button"
                          onClick={() => setOpenHistory(historyOpen ? null : job.assignment_id)}
                          className="text-xs font-medium text-orange-600 hover:text-orange-700 mt-1"
                          aria-expanded={historyOpen}
                        >
                          {historyOpen ? 'Hide bids' : 'View bids'}
                        </button>
                      )}
                    </td>
                    <td className="py-3 pr-4">
                      <p className="text-gray-900">{job.customer?.name}</p>
                      {job.customer?.phone && <p className="text-xs text-gray-500">{job.customer.phone}</p>}
                    </td>
                    <td className="py-3 pr-4">
                      <p className="text-gray-900">{job.worker?.name}</p>
                      {job.worker?.phone && <p className="text-xs text-gray-500">{job.worker.phone}</p>}
                    </td>
                    <td className="py-3 pr-4 text-gray-700">
                      {isContract ? (job.worker_details || 'Not specified') : '—'}
                    </td>
                    <td className="py-3 pr-4 text-right font-semibold text-gray-900 whitespace-nowrap">
                      {job.final_amount != null ? `₹${job.final_amount.toLocaleString('en-IN')}` : '—'}
                      {job.amount_label && <p className="text-xs font-normal text-gray-500">{job.amount_label}</p>}
                    </td>
                    <td className="py-3 pr-4">
                      <span className={`px-2 py-1 rounded-full text-xs font-semibold capitalize whitespace-nowrap ${status.className}`}>
                        {status.label}
                      </span>
                    </td>
                    <td className="py-3 text-gray-600 whitespace-nowrap">{formatHiredDate(job.hired_at)}</td>
                  </tr>
                  {historyOpen && (
                    <tr className="border-b last:border-b-0">
                      <td colSpan={7} className="pb-4 pt-1 px-3 bg-gray-50 rounded-lg">
                        <ContractBidHistory jobId={job.job_id} />
                      </td>
                    </tr>
                  )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
