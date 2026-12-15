import React, { useRef, useState } from 'react';
import { Bot, ChevronDown, ChevronRight, Loader2, Send, User as UserIcon, Headphones, Briefcase } from 'lucide-react';
import {
  formatDateTime,
  newClientId,
  priorityClass,
  priorityLabel,
  ticketStatusClass,
  ticketStatusLabel
} from '../lib/support';

export const TicketStatusBadge = ({ status, userRole }) => (
  <span className={`inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold whitespace-nowrap ${ticketStatusClass(status)}`}>
    {ticketStatusLabel(status, userRole)}
  </span>
);

export const TicketPriorityBadge = ({ priority }) => (
  <span className={`inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold whitespace-nowrap ${priorityClass(priority)}`}>
    {priorityLabel(priority)} priority
  </span>
);

const Section = ({ title, children }) => (
  <div>
    <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-2">{title}</h4>
    {children}
  </div>
);

// Description, AI summary, attempted steps, related job and the attached AI conversation
export const TicketContext = ({ ticket }) => {
  const [showConversation, setShowConversation] = useState(false);
  const aiConversation = ticket.ai_conversation || [];

  return (
    <div className="space-y-5">
      <Section title="Description">
        <p className="text-sm text-gray-800 whitespace-pre-line">{ticket.description}</p>
      </Section>

      {ticket.job_title && (
        <Section title="Related job">
          <p className="text-sm text-gray-800 flex items-center">
            <Briefcase className="w-4 h-4 mr-2 text-gray-400" />
            {ticket.job_title}
          </p>
        </Section>
      )}

      {ticket.ai_summary && (
        <Section title="AI conversation summary">
          <p className="text-sm text-gray-800 bg-orange-50 border border-orange-100 rounded-lg p-3">{ticket.ai_summary}</p>
        </Section>
      )}

      {ticket.troubleshooting_steps?.length > 0 && (
        <Section title="Troubleshooting already tried">
          <ul className="list-disc pl-5 space-y-1 text-sm text-gray-800">
            {ticket.troubleshooting_steps.map((step, idx) => <li key={idx}>{step}</li>)}
          </ul>
        </Section>
      )}

      {aiConversation.length > 0 && (
        <div>
          <button
            type="button"
            onClick={() => setShowConversation((v) => !v)}
            className="flex items-center text-sm font-medium text-orange-600 hover:text-orange-700"
            aria-expanded={showConversation}
          >
            {showConversation ? <ChevronDown className="w-4 h-4 mr-1" /> : <ChevronRight className="w-4 h-4 mr-1" />}
            {showConversation ? 'Hide' : 'View'} AI Support conversation ({aiConversation.length} messages)
          </button>
          {showConversation && (
            <div className="mt-3 space-y-2 border rounded-lg p-3 bg-gray-50 max-h-80 overflow-y-auto">
              {aiConversation.map((m, idx) => (
                <div key={idx} className="text-sm">
                  <span className={`font-semibold ${m.role === 'user' ? 'text-gray-900' : 'text-orange-700'}`}>
                    {m.role === 'user' ? ticket.user_name || 'User' : 'Sanyuth AI Support'}:
                  </span>{' '}
                  <span className="text-gray-700 whitespace-pre-line">{m.content}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {ticket.resolution && (
        <Section title="Resolution">
          <p className="text-sm text-gray-800 bg-green-50 border border-green-100 rounded-lg p-3 whitespace-pre-line">{ticket.resolution}</p>
        </Section>
      )}
    </div>
  );
};

// Conversation between the user and the support team. viewer: 'user' | 'admin'
export const TicketMessages = ({ ticket, viewer }) => {
  const messages = ticket.messages || [];
  if (messages.length === 0) {
    return (
      <p className="text-sm text-gray-500">
        {viewer === 'admin' ? 'No replies yet. Reply below to start the conversation.' : 'Our support team will reply here.'}
      </p>
    );
  }
  return (
    <div className="space-y-3">
      {messages.map((m) => {
        const fromSupport = m.sender_role === 'admin';
        const mine = viewer === 'admin' ? fromSupport : !fromSupport;
        const name = fromSupport
          ? (viewer === 'admin' ? `${m.sender_name} (Support)` : 'Sanyuth Support')
          : (viewer === 'admin' ? m.sender_name : 'You');
        return (
          <div key={m.id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
            <div className={`max-w-[85%] rounded-lg px-4 py-2.5 ${mine ? 'bg-orange-600 text-white' : 'bg-gray-100 text-gray-900'}`}>
              <div className={`flex items-center text-xs mb-1 ${mine ? 'text-orange-100' : 'text-gray-500'}`}>
                {fromSupport ? <Headphones className="w-3 h-3 mr-1" /> : <UserIcon className="w-3 h-3 mr-1" />}
                <span className="font-semibold mr-2">{name}</span>
                <span>{formatDateTime(m.created_at)}</span>
              </div>
              <p className="text-sm whitespace-pre-line break-words">{m.body}</p>
            </div>
          </div>
        );
      })}
    </div>
  );
};

export const TicketReplyBox = ({ onSend, disabled, disabledMessage, placeholder }) => {
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const clientIdRef = useRef(newClientId());

  if (disabled) {
    return disabledMessage ? <p className="text-sm text-gray-500">{disabledMessage}</p> : null;
  }

  const submit = async (e) => {
    e.preventDefault();
    const text = body.trim();
    if (!text || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    try {
      await onSend(text, clientIdRef.current);
      setBody('');
      clientIdRef.current = newClientId();
    } catch {
      // The caller shows the error; the text stays so it can be sent again
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-col sm:flex-row gap-2">
      <label htmlFor="ticket-reply" className="sr-only">Reply</label>
      <textarea
        id="ticket-reply"
        value={body}
        onChange={(e) => setBody(e.target.value)}
        rows={2}
        maxLength={2000}
        placeholder={placeholder || 'Write a reply...'}
        className="flex-1 px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-orange-500 focus:border-transparent"
      />
      <button
        type="submit"
        disabled={sending || !body.trim()}
        className="inline-flex items-center justify-center px-4 py-2 bg-orange-600 text-white rounded-lg font-medium hover:bg-orange-700 disabled:opacity-50"
      >
        {sending ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Send className="w-4 h-4 mr-2" />}
        Send
      </button>
    </form>
  );
};

const HISTORY_TEXT = {
  created: () => 'Ticket created',
  reopened: (d) => `Reopened (was ${d.from?.replace(/_/g, ' ')})`,
  status_changed: (d) => `Status changed from ${d.from?.replace(/_/g, ' ')} to ${d.to?.replace(/_/g, ' ')}`,
  priority_changed: (d) => `Priority changed from ${d.from} to ${d.to}`,
  resolution_updated: () => 'Resolution details updated'
};

export const TicketHistory = ({ ticket }) => (
  <ul className="space-y-2">
    {(ticket.history || []).map((h) => (
      <li key={h.id} className="text-sm text-gray-700 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1">
        <span>
          {(HISTORY_TEXT[h.action] || (() => h.action))(h.details || {})}
          <span className="text-gray-500"> — {h.actor_role === 'admin' ? `${h.actor_name} (Support)` : h.actor_name}</span>
        </span>
        <span className="text-xs text-gray-500 whitespace-nowrap">{formatDateTime(h.created_at)}</span>
      </li>
    ))}
  </ul>
);

export const AiAvatar = () => (
  <div className="w-8 h-8 rounded-full bg-orange-100 text-orange-600 flex items-center justify-center flex-shrink-0">
    <Bot className="w-4 h-4" />
  </div>
);
