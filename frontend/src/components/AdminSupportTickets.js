import React, { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import axios from 'axios';
import { toast } from 'sonner';
import { ArrowLeft, CheckCircle2, Inbox, Loader2, RefreshCw, RotateCcw, Search } from 'lucide-react';
import { API, getErrorMessage } from '../lib/api';
import {
  TICKET_PRIORITIES,
  TICKET_STATUSES,
  formatDateTime,
  isTicketClosed,
  priorityLabel,
  ticketStatusLabel
} from '../lib/support';
import {
  TicketContext,
  TicketHistory,
  TicketMessages,
  TicketPriorityBadge,
  TicketReplyBox,
  TicketStatusBadge
} from './SupportTicketParts';

const selectClass = 'px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white focus:ring-2 focus:ring-orange-500 focus:border-transparent';

const RoleBadge = ({ role }) => (
  <span className={`inline-flex px-2 py-0.5 rounded-full text-xs font-semibold capitalize ${
    role === 'worker' ? 'bg-indigo-100 text-indigo-800' : 'bg-teal-100 text-teal-800'
  }`}>
    {role}
  </span>
);

const TicketDetail = ({ ticketId, onBack, onChanged }) => {
  const [ticket, setTicket] = useState(null);
  const [status, setStatus] = useState('');
  const [priority, setPriority] = useState('');
  const [resolution, setResolution] = useState('');
  const [saving, setSaving] = useState(false);

  const applyTicket = (data) => {
    setTicket(data);
    setStatus(data.status);
    setPriority(data.priority);
    setResolution(data.resolution || '');
  };

  const load = useCallback(async () => {
    try {
      const response = await axios.get(`${API}/support/tickets/${ticketId}`);
      applyTicket(response.data);
    } catch (error) {
      toast.error(getErrorMessage(error, 'Could not load this ticket'));
      onBack();
    }
  }, [ticketId, onBack]);

  useEffect(() => { load(); }, [load]);

  const update = async (changes, successMessage) => {
    setSaving(true);
    try {
      const response = await axios.patch(`${API}/admin/support/tickets/${ticketId}`, changes);
      applyTicket(response.data);
      onChanged();
      toast.success(successMessage);
    } catch (error) {
      toast.error(getErrorMessage(error, 'Could not update the ticket'));
    } finally {
      setSaving(false);
    }
  };

  const sendReply = async (body, clientMessageId) => {
    try {
      const response = await axios.post(`${API}/support/tickets/${ticketId}/messages`, {
        body,
        client_message_id: clientMessageId
      });
      applyTicket(response.data);
      onChanged();
    } catch (error) {
      toast.error(getErrorMessage(error, 'Could not send the reply'));
      throw error;
    }
  };

  if (!ticket) {
    return <div className="flex justify-center p-8"><Loader2 className="w-8 h-8 text-orange-500 animate-spin" /></div>;
  }

  const dirty = status !== ticket.status || priority !== ticket.priority || resolution.trim() !== (ticket.resolution || '');

  return (
    <div className="space-y-6">
      <button onClick={onBack} className="flex items-center text-sm text-gray-600 hover:text-gray-900">
        <ArrowLeft className="w-4 h-4 mr-1" />
        All tickets
      </button>

      <div className="bg-white rounded-lg shadow-sm border p-6">
        <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-4">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-gray-500">{ticket.ticket_number} · {ticket.category_label}</p>
            <h2 className="text-xl font-bold text-gray-900">{ticket.title}</h2>
            <div className="flex flex-wrap items-center gap-2 mt-2 text-sm text-gray-600">
              <span className="font-medium text-gray-900">{ticket.user_name}</span>
              <RoleBadge role={ticket.user_role} />
              <span className="text-xs text-gray-500">User ID: {ticket.user_id}</span>
            </div>
            <p className="text-xs text-gray-500 mt-1">
              Created {formatDateTime(ticket.created_at)} · Updated {formatDateTime(ticket.updated_at)}
              {ticket.resolved_at && ` · Resolved ${formatDateTime(ticket.resolved_at)}`}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <TicketStatusBadge status={ticket.status} userRole={ticket.user_role} />
            <TicketPriorityBadge priority={ticket.priority} />
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          <div className="bg-white rounded-lg shadow-sm border p-6">
            <TicketContext ticket={ticket} />
          </div>

          <div className="bg-white rounded-lg shadow-sm border p-6 space-y-4">
            <h3 className="font-semibold text-gray-900">Conversation with user</h3>
            <TicketMessages ticket={ticket} viewer="admin" />
            <div className="border-t pt-4">
              <TicketReplyBox onSend={sendReply} placeholder={`Reply to ${ticket.user_name}...`} />
            </div>
          </div>
        </div>

        <div className="space-y-6">
          <div className="bg-white rounded-lg shadow-sm border p-6 space-y-4">
            <h3 className="font-semibold text-gray-900">Manage ticket</h3>
            <div>
              <label htmlFor="ticket-status" className="block text-sm font-medium text-gray-700 mb-1">Status</label>
              <select id="ticket-status" value={status} onChange={(e) => setStatus(e.target.value)} className={`w-full ${selectClass}`}>
                {TICKET_STATUSES.map((s) => <option key={s} value={s}>{ticketStatusLabel(s, ticket.user_role)}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="ticket-priority" className="block text-sm font-medium text-gray-700 mb-1">Priority</label>
              <select id="ticket-priority" value={priority} onChange={(e) => setPriority(e.target.value)} className={`w-full ${selectClass}`}>
                {TICKET_PRIORITIES.map((p) => <option key={p} value={p}>{priorityLabel(p)}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="ticket-resolution" className="block text-sm font-medium text-gray-700 mb-1">Resolution details</label>
              <textarea
                id="ticket-resolution"
                value={resolution}
                onChange={(e) => setResolution(e.target.value)}
                rows={3}
                maxLength={2000}
                placeholder="How the problem was solved (visible to the user)"
                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-orange-500 focus:border-transparent"
              />
            </div>
            <button
              onClick={() => update({ status, priority, resolution: resolution.trim() || null }, 'Ticket updated')}
              disabled={saving || !dirty}
              className="w-full inline-flex items-center justify-center px-4 py-2 bg-orange-600 text-white rounded-lg font-medium hover:bg-orange-700 disabled:opacity-50"
            >
              {saving && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
              Save Changes
            </button>
            {isTicketClosed(ticket.status) ? (
              <button
                onClick={() => update({ status: 'open', priority }, 'Ticket reopened')}
                disabled={saving}
                className="w-full inline-flex items-center justify-center px-4 py-2 border border-orange-300 text-orange-700 rounded-lg font-medium hover:bg-orange-50 disabled:opacity-50"
              >
                <RotateCcw className="w-4 h-4 mr-2" />
                Reopen Ticket
              </button>
            ) : (
              <button
                onClick={() => update({ status: 'resolved', priority, resolution: resolution.trim() || null }, 'Ticket marked as resolved')}
                disabled={saving}
                className="w-full inline-flex items-center justify-center px-4 py-2 bg-green-600 text-white rounded-lg font-medium hover:bg-green-700 disabled:opacity-50"
              >
                <CheckCircle2 className="w-4 h-4 mr-2" />
                Mark Resolved
              </button>
            )}
          </div>

          <div className="bg-white rounded-lg shadow-sm border p-6">
            <h3 className="font-semibold text-gray-900 mb-3">Ticket history</h3>
            <TicketHistory ticket={ticket} />
          </div>
        </div>
      </div>
    </div>
  );
};

export const AdminSupportTickets = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const ticketId = searchParams.get('ticket');
  const [filters, setFilters] = useState({ role: '', status: '', priority: '' });
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  const loadTickets = useCallback(async () => {
    setLoading(true);
    try {
      const params = {};
      Object.entries(filters).forEach(([k, v]) => { if (v) params[k] = v; });
      if (search) params.search = search;
      const response = await axios.get(`${API}/admin/support/tickets`, { params });
      setData(response.data);
    } catch (error) {
      toast.error(getErrorMessage(error, 'Failed to load support tickets'));
    } finally {
      setLoading(false);
    }
  }, [filters, search]);

  useEffect(() => { loadTickets(); }, [loadTickets]);

  const openTicket = useCallback((id) => setSearchParams(id ? { ticket: id } : {}), [setSearchParams]);
  const backToList = useCallback(() => setSearchParams({}), [setSearchParams]);

  if (ticketId) {
    return (
      <div className="p-6">
        <TicketDetail ticketId={ticketId} onBack={backToList} onChanged={loadTickets} />
      </div>
    );
  }

  const counts = data?.status_counts || {};
  const tickets = data?.tickets || [];

  return (
    <div className="p-6 space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">Support Tickets</h1>
        <p className="text-gray-600">Help Center tickets from customers and workers</p>
      </div>

      <div className="flex flex-wrap gap-2">
        {TICKET_STATUSES.map((s) => (
          <button
            key={s}
            onClick={() => setFilters((f) => ({ ...f, status: f.status === s ? '' : s }))}
            className={`px-3 py-1.5 rounded-full text-sm font-medium border transition-colors ${
              filters.status === s ? 'bg-orange-600 text-white border-orange-600' : 'bg-white text-gray-700 border-gray-200 hover:border-orange-300'
            }`}
          >
            {ticketStatusLabel(s)} · {counts[s] || 0}
          </button>
        ))}
      </div>

      <div className="bg-white rounded-lg shadow-sm border p-4 flex flex-col lg:flex-row gap-3">
        <form
          className="flex-1 flex gap-2"
          onSubmit={(e) => { e.preventDefault(); setSearch(searchInput.trim()); }}
        >
          <div className="relative flex-1">
            <Search className="absolute left-3 top-2.5 w-4 h-4 text-gray-400" />
            <label htmlFor="ticket-search" className="sr-only">Search tickets</label>
            <input
              id="ticket-search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search by ticket ID, user name or user ID"
              className="w-full pl-9 pr-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-orange-500 focus:border-transparent"
            />
          </div>
          <button type="submit" className="px-4 py-2 bg-orange-600 text-white rounded-lg text-sm font-medium hover:bg-orange-700">
            Search
          </button>
        </form>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <select aria-label="Filter by role" value={filters.role} onChange={(e) => setFilters((f) => ({ ...f, role: e.target.value }))} className={selectClass}>
            <option value="">All users</option>
            <option value="customer">Customers</option>
            <option value="worker">Workers</option>
          </select>
          <select aria-label="Filter by status" value={filters.status} onChange={(e) => setFilters((f) => ({ ...f, status: e.target.value }))} className={selectClass}>
            <option value="">All statuses</option>
            {TICKET_STATUSES.map((s) => <option key={s} value={s}>{ticketStatusLabel(s)}</option>)}
          </select>
          <select aria-label="Filter by priority" value={filters.priority} onChange={(e) => setFilters((f) => ({ ...f, priority: e.target.value }))} className={selectClass}>
            <option value="">All priorities</option>
            {TICKET_PRIORITIES.map((p) => <option key={p} value={p}>{priorityLabel(p)}</option>)}
          </select>
          <button onClick={loadTickets} className="inline-flex items-center justify-center px-3 py-2 border border-gray-300 rounded-lg text-sm text-gray-700 hover:bg-gray-50">
            <RefreshCw className="w-4 h-4 mr-1" />
            Refresh
          </button>
        </div>
      </div>

      <div className="bg-white rounded-lg shadow-sm border">
        {loading && !data ? (
          <div className="flex justify-center p-8"><Loader2 className="w-8 h-8 text-orange-500 animate-spin" /></div>
        ) : tickets.length === 0 ? (
          <div className="p-12 text-center">
            <Inbox className="w-12 h-12 text-gray-300 mx-auto mb-3" />
            <p className="text-gray-600">No tickets match these filters.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-gray-600">
                  <th className="text-left py-3 px-4 font-medium">Ticket</th>
                  <th className="text-left py-3 px-4 font-medium">User</th>
                  <th className="text-left py-3 px-4 font-medium">Category</th>
                  <th className="text-left py-3 px-4 font-medium">Priority</th>
                  <th className="text-left py-3 px-4 font-medium">Status</th>
                  <th className="text-left py-3 px-4 font-medium">Updated</th>
                </tr>
              </thead>
              <tbody>
                {tickets.map((t) => (
                  <tr
                    key={t.id}
                    onClick={() => openTicket(t.id)}
                    className="border-b last:border-b-0 hover:bg-orange-50 cursor-pointer align-top"
                  >
                    <td className="py-3 px-4">
                      <p className="text-xs font-semibold text-gray-500">{t.ticket_number}</p>
                      <p className="font-medium text-gray-900">{t.title}</p>
                      {t.last_message_role && t.last_message_role !== 'admin' && (
                        <p className="text-xs text-orange-600 font-medium">Awaiting support reply</p>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <p className="text-gray-900">{t.user_name}</p>
                      <RoleBadge role={t.user_role} />
                    </td>
                    <td className="py-3 px-4 text-gray-700">{t.category_label}</td>
                    <td className="py-3 px-4"><TicketPriorityBadge priority={t.priority} /></td>
                    <td className="py-3 px-4"><TicketStatusBadge status={t.status} userRole={t.user_role} /></td>
                    <td className="py-3 px-4 text-gray-600 whitespace-nowrap">{formatDateTime(t.updated_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
