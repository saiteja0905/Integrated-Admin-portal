import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import axios from 'axios';
import { toast } from 'sonner';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  ChevronRight,
  HelpCircle,
  Inbox,
  LifeBuoy,
  Loader2,
  MessageSquarePlus,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Ticket
} from 'lucide-react';
import { API, getErrorMessage } from '../lib/api';
import { formatDateTime, isTicketClosed } from '../lib/support';
import {
  AiAvatar,
  TicketContext,
  TicketMessages,
  TicketReplyBox,
  TicketStatusBadge
} from './SupportTicketParts';
import { HelpFaqs } from './HelpFaqs';

const STILL_NEED_HELP_TEXT = "No, I still need help. That didn't solve my problem.";

const UsageChip = ({ usage }) => {
  if (!usage) return null;
  const low = usage.remaining <= 2;
  return (
    <span
      className={`inline-flex items-center px-3 py-1 rounded-full text-xs font-medium ${
        low ? 'bg-red-50 text-red-700' : 'bg-orange-50 text-orange-700'
      }`}
      data-testid="ai-usage"
    >
      <Sparkles className="w-3.5 h-3.5 mr-1" />
      {usage.remaining} of {usage.limit} AI messages left today
    </span>
  );
};

const IssueButton = ({ label, onClick, muted }) => (
  <button
    type="button"
    onClick={onClick}
    className={`w-full flex items-center justify-between text-left px-4 py-3 rounded-lg border transition-colors ${
      muted
        ? 'border-dashed border-gray-300 text-gray-700 hover:border-orange-400 hover:bg-orange-50'
        : 'border-gray-200 text-gray-900 hover:border-orange-400 hover:bg-orange-50'
    }`}
  >
    <span className="text-sm font-medium">{label}</span>
    <ChevronRight className="w-4 h-4 text-gray-400 flex-shrink-0 ml-3" />
  </button>
);

// ---------------------------------------------------------------------------
// Ticket creation
// ---------------------------------------------------------------------------

const TicketForm = ({ user, issues, conversation, selectedIssue, onCreated, onCancel }) => {
  const userMessages = (conversation?.messages || []).filter((m) => m.role === 'user').map((m) => m.content);
  const [title, setTitle] = useState((selectedIssue?.label || userMessages[0] || '').slice(0, 120));
  const [category, setCategory] = useState(selectedIssue?.key || conversation?.issue_key || 'other');
  const [description, setDescription] = useState(
    userMessages.filter((m) => m !== STILL_NEED_HELP_TEXT).join('\n').slice(0, 3000)
  );
  const [jobId, setJobId] = useState('');
  const [jobs, setJobs] = useState([]);
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState({});
  const submittingRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const requests = [axios.get(`${API}/jobs`, { params: { mine: true, limit: 100 } })];
        if (user.role === 'worker') requests.push(axios.get(`${API}/worker/applications`));
        const [mine, applied] = await Promise.all(requests);
        const merged = new Map();
        (mine.data || []).forEach((j) => merged.set(j.id, j.title));
        (applied?.data || []).forEach((j) => merged.set(j.id, j.title));
        if (!cancelled) setJobs([...merged].map(([id, jobTitle]) => ({ id, title: jobTitle })));
      } catch {
        // Linking a job is optional; the form works without the list
      }
    };
    load();
    return () => { cancelled = true; };
  }, [user.role]);

  const allIssues = [...(issues?.primary || []), ...(issues?.secondary || [])];

  const validate = () => {
    const next = {};
    if (title.trim().length < 3) next.title = 'Add a short title (at least 3 characters).';
    if (description.trim().length < 10) next.description = 'Describe the problem in at least 10 characters.';
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const submit = async (e) => {
    e.preventDefault();
    if (submittingRef.current || !validate()) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      const response = await axios.post(`${API}/support/tickets`, {
        title: title.trim(),
        description: description.trim(),
        category,
        conversation_id: conversation?.id || null,
        job_id: jobId || null
      });
      toast.success(`Ticket ${response.data.ticket_number} created. Our team will reply soon.`);
      onCreated(response.data);
    } catch (error) {
      toast.error(getErrorMessage(error, 'Could not create the ticket. Please try again.'));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const inputClass = 'w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-orange-500 focus:border-transparent';

  return (
    <form onSubmit={submit} className="bg-white rounded-lg shadow-sm border p-6 space-y-4" noValidate>
      <div className="flex items-center">
        <Ticket className="w-5 h-5 text-orange-600 mr-2" />
        <h2 className="text-lg font-semibold text-gray-900">Create a support ticket</h2>
      </div>
      <p className="text-sm text-gray-600">
        Our support team will review your ticket and reply here.
        {conversation?.messages?.length > 0 && ' Your AI Support conversation will be attached.'}
      </p>

      <div>
        <label htmlFor="ticket-title" className="block text-sm font-medium text-gray-700 mb-1">Title</label>
        <input
          id="ticket-title"
          value={title}
          onChange={(e) => { setTitle(e.target.value); if (errors.title) setErrors((p) => ({ ...p, title: null })); }}
          onBlur={() => title && title.trim().length < 3 && setErrors((p) => ({ ...p, title: 'Add a short title (at least 3 characters).' }))}
          maxLength={120}
          className={inputClass}
        />
        {errors.title && <p className="text-sm text-red-600 mt-1">{errors.title}</p>}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label htmlFor="ticket-category" className="block text-sm font-medium text-gray-700 mb-1">Category</label>
          <select id="ticket-category" value={category} onChange={(e) => setCategory(e.target.value)} className={inputClass}>
            {allIssues.map((issue) => <option key={issue.key} value={issue.key}>{issue.label}</option>)}
            <option value="other">Something else</option>
          </select>
        </div>
        <div>
          <label htmlFor="ticket-job" className="block text-sm font-medium text-gray-700 mb-1">Related job (optional)</label>
          <select id="ticket-job" value={jobId} onChange={(e) => setJobId(e.target.value)} className={inputClass}>
            <option value="">No specific job</option>
            {jobs.map((job) => <option key={job.id} value={job.id}>{job.title}</option>)}
          </select>
        </div>
      </div>

      <div>
        <label htmlFor="ticket-description" className="block text-sm font-medium text-gray-700 mb-1">Describe the problem</label>
        <textarea
          id="ticket-description"
          value={description}
          onChange={(e) => { setDescription(e.target.value); if (errors.description) setErrors((p) => ({ ...p, description: null })); }}
          onBlur={() => description && description.trim().length < 10 && setErrors((p) => ({ ...p, description: 'Describe the problem in at least 10 characters.' }))}
          rows={5}
          maxLength={3000}
          placeholder="What happened, what you expected, and any error message you saw"
          className={inputClass}
        />
        {errors.description && <p className="text-sm text-red-600 mt-1">{errors.description}</p>}
      </div>

      <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-3">
        <button type="button" onClick={onCancel} className="px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50">
          Back
        </button>
        <button
          type="submit"
          disabled={submitting}
          className="inline-flex items-center justify-center px-6 py-2 bg-orange-600 text-white rounded-lg font-medium hover:bg-orange-700 disabled:opacity-50"
        >
          {submitting && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
          Create Ticket
        </button>
      </div>
    </form>
  );
};

// ---------------------------------------------------------------------------
// Guided AI help
// ---------------------------------------------------------------------------

const GuidedHelp = ({ user, onTicketCreated }) => {
  const [config, setConfig] = useState(null);
  const [usage, setUsage] = useState(null);
  const [loadError, setLoadError] = useState(false);
  const [stage, setStage] = useState('primary'); // primary | secondary | chat | resolved | ticket
  const [conversation, setConversation] = useState(null);
  const [resumable, setResumable] = useState(null);
  const [selectedIssue, setSelectedIssue] = useState(null);
  const [pendingText, setPendingText] = useState(null);
  const [chatError, setChatError] = useState(null); // { message, text, issueKey }
  const [limitReached, setLimitReached] = useState(false);
  const [draft, setDraft] = useState('');
  const sendingRef = useRef(false);
  const scrollRef = useRef(null);

  const loadConfig = useCallback(async () => {
    setLoadError(false);
    try {
      const [cfg, current] = await Promise.all([
        axios.get(`${API}/help/config`),
        axios.get(`${API}/help/conversations/current`)
      ]);
      setConfig(cfg.data);
      setUsage(cfg.data.usage);
      setLimitReached(cfg.data.usage.remaining <= 0);
      setResumable(current.data.conversation?.messages?.length ? current.data.conversation : null);
    } catch {
      setLoadError(true);
    }
  }, []);

  useEffect(() => { loadConfig(); }, [loadConfig]);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [conversation?.messages?.length, pendingText, chatError]);

  const sending = pendingText !== null;
  const messages = conversation?.messages || [];
  const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
  const lastIsAssistant = messages.length > 0 && messages[messages.length - 1].role === 'assistant';
  const active = !conversation || conversation.status === 'active';

  const sendMessage = async (text, issueKey = null) => {
    const message = text.trim();
    if (!message || sendingRef.current) return;
    if (limitReached) return;
    sendingRef.current = true;
    setChatError(null);
    setPendingText(message);
    try {
      const response = await axios.post(`${API}/help/chat`, {
        conversation_id: conversation?.id || null,
        issue_key: conversation ? null : issueKey,
        message
      });
      setConversation(response.data.conversation);
      setUsage(response.data.usage);
      setLimitReached(response.data.usage.remaining <= 0);
      setDraft('');
    } catch (error) {
      const status = error?.response?.status;
      if (status === 429) {
        setLimitReached(true);
        setUsage((u) => (u ? { ...u, used: u.limit, remaining: 0 } : u));
      } else {
        setChatError({
          message: getErrorMessage(error, 'Something went wrong. Please try again.'),
          text: message,
          issueKey
        });
      }
    } finally {
      sendingRef.current = false;
      setPendingText(null);
    }
  };

  const startIssue = (issue) => {
    setSelectedIssue(issue);
    setConversation(null);
    setChatError(null);
    setStage('chat');
    sendMessage(issue.label, issue.key);
  };

  const openFreeChat = () => {
    setSelectedIssue(null);
    setConversation(null);
    setChatError(null);
    setStage('chat');
  };

  const resumeConversation = () => {
    setConversation(resumable);
    setSelectedIssue(resumable.issue_key ? { key: resumable.issue_key, label: resumable.issue_label } : null);
    setResumable(null);
    setStage('chat');
  };

  const startOver = () => {
    setConversation(null);
    setSelectedIssue(null);
    setChatError(null);
    setDraft('');
    setStage('primary');
  };

  const markResolved = async () => {
    try {
      const response = await axios.post(`${API}/help/conversations/${conversation.id}/resolve`);
      setConversation(response.data);
      setStage('resolved');
    } catch (error) {
      toast.error(getErrorMessage(error, 'Could not save that. Please try again.'));
    }
  };

  if (loadError) {
    return (
      <div className="bg-white rounded-lg border p-8 text-center">
        <AlertCircle className="w-10 h-10 text-red-400 mx-auto mb-3" />
        <p className="text-gray-700 mb-4">We couldn't load the Help Center. Check your connection and try again.</p>
        <button onClick={loadConfig} className="inline-flex items-center px-4 py-2 bg-orange-600 text-white rounded-lg hover:bg-orange-700">
          <RefreshCw className="w-4 h-4 mr-2" />
          Try again
        </button>
      </div>
    );
  }

  if (!config) {
    return (
      <div className="flex justify-center p-8">
        <Loader2 className="w-8 h-8 text-orange-500 animate-spin" />
      </div>
    );
  }

  if (stage === 'ticket') {
    return (
      <TicketForm
        user={user}
        issues={config.issues}
        conversation={conversation}
        selectedIssue={selectedIssue}
        onCancel={() => setStage(conversation ? 'chat' : 'primary')}
        onCreated={(ticket) => { setConversation(null); setStage('primary'); onTicketCreated(ticket); }}
      />
    );
  }

  if (stage === 'resolved') {
    return (
      <div className="bg-white rounded-lg shadow-sm border p-8 text-center">
        <CheckCircle2 className="w-12 h-12 text-green-500 mx-auto mb-3" />
        <h2 className="text-lg font-semibold text-gray-900 mb-1">Glad we could help!</h2>
        <p className="text-gray-600 mb-6">This conversation is marked as resolved. Come back any time you need help.</p>
        <button onClick={startOver} className="px-6 py-2 bg-orange-600 text-white rounded-lg font-medium hover:bg-orange-700">
          Back to Help Center
        </button>
      </div>
    );
  }

  if (stage === 'primary' || stage === 'secondary') {
    const isPrimary = stage === 'primary';
    const list = isPrimary ? config.issues.primary : config.issues.secondary;
    return (
      <div className="space-y-4">
        {resumable && isPrimary && (
          <div className="bg-orange-50 border border-orange-200 rounded-lg p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <p className="text-sm text-orange-800">
              You have an unfinished conversation{resumable.issue_label ? `: "${resumable.issue_label}"` : ''}.
            </p>
            <button onClick={resumeConversation} className="text-sm font-medium text-orange-700 hover:text-orange-800 whitespace-nowrap">
              Continue conversation
            </button>
          </div>
        )}

        <div className="bg-white rounded-lg shadow-sm border p-6">
          {!isPrimary && (
            <button onClick={() => setStage('primary')} className="flex items-center text-sm text-gray-600 hover:text-gray-900 mb-4">
              <ArrowLeft className="w-4 h-4 mr-1" />
              Back
            </button>
          )}
          <h2 className="text-lg font-semibold text-gray-900">
            {isPrimary ? 'What do you need help with?' : 'Here are some other common issues'}
          </h2>
          <p className="text-sm text-gray-600 mb-4">
            {isPrimary ? 'Choose the issue that best matches your problem.' : 'Pick one, or describe your problem to AI Support.'}
          </p>
          <div className="space-y-2">
            {list.map((issue) => (
              <IssueButton key={issue.key} label={issue.label} onClick={() => startIssue(issue)} />
            ))}
            {isPrimary ? (
              <IssueButton label="Something else" muted onClick={() => setStage('secondary')} />
            ) : (
              <button
                type="button"
                onClick={openFreeChat}
                className="w-full flex items-center justify-center px-4 py-3 rounded-lg bg-orange-600 text-white font-medium hover:bg-orange-700"
              >
                <MessageSquarePlus className="w-4 h-4 mr-2" />
                My problem is not listed — Chat with AI Support
              </button>
            )}
          </div>
          {!config.ai_available && (
            <p className="text-sm text-amber-700 mt-4">
              AI Support isn't available right now. You can still create a support ticket.
            </p>
          )}
        </div>

        <p className="text-sm text-gray-600 text-center">
          Prefer to talk to our team?{' '}
          <button onClick={() => setStage('ticket')} className="font-medium text-orange-600 hover:text-orange-700">
            Create a support ticket
          </button>
        </p>
      </div>
    );
  }

  // Chat stage
  const showOptions = active && !sending && lastIsAssistant && lastAssistant?.options?.length > 0 && !limitReached;
  const showResolution = active && !sending && lastIsAssistant && lastAssistant?.ask_if_resolved;
  const showTicketCta = limitReached || (lastIsAssistant && lastAssistant?.suggest_ticket) || chatError;

  return (
    <div className="bg-white rounded-lg shadow-sm border flex flex-col">
      <div className="flex items-center justify-between px-4 py-3 border-b">
        <button onClick={startOver} className="flex items-center text-sm text-gray-600 hover:text-gray-900">
          <ArrowLeft className="w-4 h-4 mr-1" />
          All issues
        </button>
        <span className="text-sm font-medium text-gray-700 truncate ml-3">{selectedIssue?.label || 'AI Support'}</span>
      </div>

      <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-4 min-h-[280px] max-h-[60vh]" aria-live="polite">
        {messages.length === 0 && !sending && !chatError && (
          <div className="flex gap-3">
            <AiAvatar />
            <div className="bg-gray-100 rounded-lg px-4 py-3 text-sm text-gray-800 max-w-[85%]">
              Hi! I'm Sanyuth AI Support. Describe your problem in your own words and I'll help you fix it.
            </div>
          </div>
        )}

        {messages.map((m) => (
          m.role === 'user' ? (
            <div key={m.id} className="flex justify-end">
              <div className="bg-orange-600 text-white rounded-lg px-4 py-2.5 text-sm max-w-[85%] whitespace-pre-line break-words">
                {m.content}
              </div>
            </div>
          ) : (
            <div key={m.id} className="flex gap-3">
              <AiAvatar />
              <div className="max-w-[85%]">
                <p className="text-xs font-semibold text-orange-700 mb-1">Sanyuth AI Support</p>
                <div className="bg-gray-100 rounded-lg px-4 py-3 text-sm text-gray-800 whitespace-pre-line break-words">
                  {m.content}
                </div>
              </div>
            </div>
          )
        ))}

        {sending && (
          <>
            <div className="flex justify-end">
              <div className="bg-orange-600 text-white rounded-lg px-4 py-2.5 text-sm max-w-[85%] whitespace-pre-line break-words opacity-80">
                {pendingText}
              </div>
            </div>
            <div className="flex gap-3 items-center" data-testid="ai-typing">
              <AiAvatar />
              <div className="bg-gray-100 rounded-lg px-4 py-3 text-sm text-gray-500 flex items-center">
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                Sanyuth AI is thinking...
              </div>
            </div>
          </>
        )}

        {chatError && (
          <div role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
            <AlertCircle className="w-5 h-5 flex-shrink-0" />
            <div>
              <p>{chatError.message}</p>
              <button
                type="button"
                onClick={() => sendMessage(chatError.text, chatError.issueKey)}
                className="mt-1 inline-flex items-center font-medium underline hover:text-red-800"
              >
                <RotateCcw className="w-3.5 h-3.5 mr-1" />
                Try again
              </button>
            </div>
          </div>
        )}

        {showOptions && (
          <div className="flex flex-wrap gap-2 pl-11">
            {lastAssistant.options.map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => sendMessage(option)}
                className="px-3 py-1.5 rounded-full border border-orange-300 text-sm text-orange-700 bg-white hover:bg-orange-50"
              >
                {option}
              </button>
            ))}
          </div>
        )}

        {showResolution && (
          <div className="ml-11 border border-gray-200 rounded-lg p-3">
            <p className="text-sm font-medium text-gray-800 mb-2">Did this resolve your problem?</p>
            <div className="flex flex-col sm:flex-row gap-2">
              <button
                type="button"
                onClick={markResolved}
                className="inline-flex items-center justify-center px-4 py-2 bg-green-600 text-white rounded-lg text-sm font-medium hover:bg-green-700"
              >
                <CheckCircle2 className="w-4 h-4 mr-2" />
                Yes, my problem is resolved
              </button>
              {!limitReached && (
                <button
                  type="button"
                  onClick={() => sendMessage(STILL_NEED_HELP_TEXT)}
                  className="inline-flex items-center justify-center px-4 py-2 border border-gray-300 text-gray-700 rounded-lg text-sm font-medium hover:bg-gray-50"
                >
                  No, I still need help
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {limitReached && (
        <div className="mx-4 mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800" role="status">
          You've used all {usage?.limit || 10} AI Support messages for today. The limit resets at midnight (IST).
          You can still create a support ticket and our team will reply.
        </div>
      )}

      {showTicketCta && (
        <div className="mx-4 mb-3">
          <button
            type="button"
            onClick={() => setStage('ticket')}
            className="w-full sm:w-auto inline-flex items-center justify-center px-4 py-2 bg-orange-600 text-white rounded-lg text-sm font-medium hover:bg-orange-700"
          >
            <Ticket className="w-4 h-4 mr-2" />
            Create a support ticket
          </button>
        </div>
      )}

      <div className="border-t p-4 space-y-2">
        <form
          onSubmit={(e) => { e.preventDefault(); sendMessage(draft); }}
          className="flex gap-2"
        >
          <label htmlFor="help-message" className="sr-only">Describe your problem</label>
          <textarea
            id="help-message"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(draft); }
            }}
            rows={1}
            maxLength={1000}
            disabled={limitReached || !active}
            placeholder={limitReached ? 'Daily AI limit reached' : 'Describe your problem...'}
            className="flex-1 px-3 py-2 border border-gray-300 rounded-lg text-sm resize-none focus:ring-2 focus:ring-orange-500 focus:border-transparent disabled:bg-gray-50"
          />
          <button
            type="submit"
            disabled={sending || !draft.trim() || limitReached || !active}
            aria-label="Send message"
            className="inline-flex items-center justify-center px-4 py-2 bg-orange-600 text-white rounded-lg hover:bg-orange-700 disabled:opacity-50"
          >
            {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
          </button>
        </form>
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <UsageChip usage={usage} />
          {!showTicketCta && (
            <button type="button" onClick={() => setStage('ticket')} className="text-sm font-medium text-orange-600 hover:text-orange-700 text-left">
              Still stuck? Create a support ticket
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Ticket tracking
// ---------------------------------------------------------------------------

const MyTickets = ({ user, ticketId, onSelect }) => {
  const [tickets, setTickets] = useState(null);
  const [ticket, setTicket] = useState(null);
  const [loadingTicket, setLoadingTicket] = useState(false);
  const [reopening, setReopening] = useState(false);

  const loadTickets = useCallback(async () => {
    try {
      const response = await axios.get(`${API}/support/tickets`);
      setTickets(response.data);
    } catch (error) {
      setTickets([]);
      toast.error(getErrorMessage(error, 'Could not load your tickets'));
    }
  }, []);

  const loadTicket = useCallback(async (id) => {
    setLoadingTicket(true);
    try {
      const response = await axios.get(`${API}/support/tickets/${id}`);
      setTicket(response.data);
    } catch (error) {
      toast.error(getErrorMessage(error, 'Could not load this ticket'));
      onSelect(null);
    } finally {
      setLoadingTicket(false);
    }
  }, [onSelect]);

  useEffect(() => { loadTickets(); }, [loadTickets]);
  useEffect(() => {
    if (ticketId) loadTicket(ticketId);
    else setTicket(null);
  }, [ticketId, loadTicket]);

  const sendReply = async (body, clientMessageId) => {
    try {
      const response = await axios.post(`${API}/support/tickets/${ticket.id}/messages`, {
        body,
        client_message_id: clientMessageId
      });
      setTicket(response.data);
      loadTickets();
    } catch (error) {
      toast.error(getErrorMessage(error, 'Could not send your reply'));
      throw error;
    }
  };

  const reopen = async () => {
    setReopening(true);
    try {
      const response = await axios.post(`${API}/support/tickets/${ticket.id}/reopen`);
      setTicket(response.data);
      loadTickets();
      toast.success('Ticket reopened');
    } catch (error) {
      toast.error(getErrorMessage(error, 'Could not reopen the ticket'));
    } finally {
      setReopening(false);
    }
  };

  if (ticketId) {
    if (loadingTicket || !ticket) {
      return <div className="flex justify-center p-8"><Loader2 className="w-8 h-8 text-orange-500 animate-spin" /></div>;
    }
    const closed = isTicketClosed(ticket.status);
    return (
      <div className="space-y-4">
        <button onClick={() => onSelect(null)} className="flex items-center text-sm text-gray-600 hover:text-gray-900">
          <ArrowLeft className="w-4 h-4 mr-1" />
          All tickets
        </button>
        <div className="bg-white rounded-lg shadow-sm border p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
            <div>
              <p className="text-xs font-semibold text-gray-500">{ticket.ticket_number} · {ticket.category_label}</p>
              <h2 className="text-lg font-semibold text-gray-900">{ticket.title}</h2>
              <p className="text-xs text-gray-500 mt-1">
                Created {formatDateTime(ticket.created_at)} · Updated {formatDateTime(ticket.updated_at)}
              </p>
            </div>
            <TicketStatusBadge status={ticket.status} userRole={user.role} />
          </div>
          {ticket.status === 'resolved' && ticket.resolved_at && (
            <p className="text-sm text-green-700 flex items-center">
              <CheckCircle2 className="w-4 h-4 mr-2" />
              Resolved on {formatDateTime(ticket.resolved_at)}
            </p>
          )}
          <TicketContext ticket={ticket} />
        </div>

        <div className="bg-white rounded-lg shadow-sm border p-6 space-y-4">
          <h3 className="font-semibold text-gray-900">Conversation with Sanyuth Support</h3>
          <TicketMessages ticket={ticket} viewer="user" />
          {closed ? (
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-t pt-4">
              <p className="text-sm text-gray-600">This ticket is {ticket.status}. Reopen it if you still need help.</p>
              <button
                onClick={reopen}
                disabled={reopening}
                className="inline-flex items-center justify-center px-4 py-2 border border-orange-300 text-orange-700 rounded-lg text-sm font-medium hover:bg-orange-50 disabled:opacity-50"
              >
                {reopening ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <RotateCcw className="w-4 h-4 mr-2" />}
                Reopen ticket
              </button>
            </div>
          ) : (
            <div className="border-t pt-4">
              <TicketReplyBox onSend={sendReply} placeholder="Reply to Sanyuth Support..." />
            </div>
          )}
        </div>
      </div>
    );
  }

  if (tickets === null) {
    return <div className="flex justify-center p-8"><Loader2 className="w-8 h-8 text-orange-500 animate-spin" /></div>;
  }

  if (tickets.length === 0) {
    return (
      <div className="bg-white rounded-lg p-12 text-center border">
        <Inbox className="w-14 h-14 text-gray-300 mx-auto mb-4" />
        <p className="text-gray-600">You don't have any support tickets.</p>
        <p className="text-sm text-gray-500 mt-1">If AI Support can't solve a problem, you can create a ticket from the Get Help tab.</p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <button onClick={loadTickets} className="inline-flex items-center text-sm text-gray-600 hover:text-gray-900">
          <RefreshCw className="w-4 h-4 mr-1" />
          Refresh
        </button>
      </div>
      <div className="bg-white rounded-lg shadow-sm border divide-y divide-gray-100">
        {tickets.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => onSelect(t.id)}
            className="w-full text-left p-4 hover:bg-gray-50 transition-colors flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
          >
            <div className="min-w-0">
              <p className="text-xs font-semibold text-gray-500">{t.ticket_number} · {t.category_label}</p>
              <h3 className="font-semibold text-gray-900 truncate">{t.title}</h3>
              <p className="text-xs text-gray-500 mt-0.5">
                Updated {formatDateTime(t.updated_at)}
                {t.last_message_role === 'admin' && <span className="ml-2 text-orange-600 font-medium">New reply from Support</span>}
              </p>
            </div>
            <TicketStatusBadge status={t.status} userRole={user.role} />
          </button>
        ))}
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export const HelpCenter = ({ user }) => {
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = searchParams.get('tab') === 'tickets' ? 'tickets' : 'help';
  const ticketId = searchParams.get('ticket');

  const selectTicket = useCallback((id) => {
    setSearchParams(id ? { tab: 'tickets', ticket: id } : { tab: 'tickets' });
  }, [setSearchParams]);

  const tabs = useMemo(() => ([
    { id: 'help', label: 'Get Help', icon: LifeBuoy },
    { id: 'tickets', label: 'My Tickets', icon: Ticket }
  ]), []);

  return (
    <div className="p-4 sm:p-6 max-w-4xl mx-auto">
      <div className="flex items-center mb-1">
        <HelpCircle className="w-6 h-6 text-orange-600 mr-2" />
        <h1 className="text-2xl font-bold text-gray-900">Help Center</h1>
      </div>
      <p className="text-gray-600 mb-6">Get instant answers from Sanyuth AI Support, or contact our team.</p>

      <div className="border-b border-gray-200 mb-6">
        <nav className="flex" aria-label="Help Center tabs">
          {tabs.map((t) => (
            <button
              key={t.id}
              onClick={() => setSearchParams(t.id === 'tickets' ? { tab: 'tickets' } : {})}
              className={`flex items-center px-4 sm:px-6 py-3 text-sm font-semibold border-b-2 transition-colors ${
                tab === t.id
                  ? 'border-orange-500 text-orange-600'
                  : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-200'
              }`}
              aria-current={tab === t.id ? 'page' : undefined}
            >
              <t.icon className="w-4 h-4 mr-2" />
              {t.label}
            </button>
          ))}
        </nav>
      </div>

      {tab === 'help' ? (
        <>
          <GuidedHelp user={user} onTicketCreated={(ticket) => selectTicket(ticket.id)} />
          <HelpFaqs role={user?.role} />
        </>
      ) : (
        <MyTickets user={user} ticketId={ticketId} onSelect={selectTicket} />
      )}
    </div>
  );
};
