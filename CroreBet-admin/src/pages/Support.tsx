import { useEffect, useState, useRef } from 'react';
import { useAuth } from '../store/auth';
import api from '../api/axios';

type Status = 'pending' | 'in_progress' | 'solved';
type Message = {
  attachmentType?: string;
  read: boolean;
  id: string;
  sender: string;
  message: string;
  createdAt: string;
};
type Conversation = {
  id: number;
  agentId: string | null;
  agentName: string | null;
  topic: string;
  confirmed: boolean;
  name: string;
  mobile: string;
  status: Status;
  chatMessages: Message[];
  _count: { chatMessages: number };
};
type Question = { question: string; answer: string };

function AutomaticAnswers({ onClose }: { onClose: () => void }) {
  const [questions, setQuestions] = useState<Question[] | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    api
      .get('/support/admin/questions')
      .then(({ data }) => setQuestions(data.data))
      .catch(() => setError('Could not load automatic answers.'));
  }, []);
  const update = (index: number, field: keyof Question, value: string) => {
    setQuestions(
      (old) => old?.map((item, i) => (i === index ? { ...item, [field]: value } : item)) ?? null,
    );
    setSaved(false);
  };
  const save = async () => {
    if (!questions || saving) return;
    setSaving(true);
    setError('');
    setSaved(false);
    try {
      const { data } = await api.put('/support/admin/questions', { questions });
      setQuestions(data.data);
      setSaved(true);
    } catch {
      setError('Could not save. Use distinct questions and complete each answer and try again.');
    } finally {
      setSaving(false);
    }
  };
  return (
    <section className="bg-brand-card border border-brand-border rounded-lg p-4 space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-bold text-slate-100">Automatic questions and answers</h2>
          <p className="text-xs text-slate-400">
            Choose up to six topics. Deposit and withdrawal questions include a read-only status check.
          </p>
        </div>
        <button className="text-slate-300" onClick={onClose}>
          Close
        </button>
      </div>
      {questions?.map((item, i) => (
        <div className="space-y-2 border border-brand-border rounded-lg p-3" key={i}>
          <div className="flex justify-between text-slate-200">
            <strong>Question {i + 1}</strong>
            <button
              className="text-red-300"
              onClick={() => {
                setQuestions(questions.filter((_, n) => n !== i));
                setSaved(false);
              }}
            >
              Remove
            </button>
          </div>
          <input
            aria-label={`Question ${i + 1}`}
            className="input w-full"
            placeholder="Question"
            maxLength={200}
            value={item.question}
            onChange={(e) => update(i, 'question', e.target.value)}
          />
          <textarea
            aria-label={`Answer ${i + 1}`}
            className="input w-full"
            placeholder="Automatic answer"
            maxLength={1000}
            value={item.answer}
            onChange={(e) => update(i, 'answer', e.target.value)}
          />
        </div>
      ))}
      {error && (
        <p role="alert" className="text-red-300">
          {error}
        </p>
      )}
      {saved && (
        <p role="status" className="text-emerald-300">
          Automatic answers saved.
        </p>
      )}
      {questions && (
        <div className="flex flex-wrap gap-2">
          <button
            className="px-3 py-2 bg-slate-700 text-white rounded disabled:opacity-50"
            disabled={questions.length >= 6}
            onClick={() => {
              setQuestions([...questions, { question: '', answer: '' }]);
              setSaved(false);
            }}
          >
            Add question
          </button>
          <button
            className="px-3 py-2 bg-brand-accent text-slate-900 rounded font-semibold disabled:opacity-50"
            disabled={saving || questions.some((q) => !q.question.trim() || !q.answer.trim())}
            onClick={() => void save()}
          >
            {saving ? 'Saving...' : 'Save answers'}
          </button>
        </div>
      )}
    </section>
  );
}

type Detail = Conversation & { messages: Message[]; payment: string | null };
const labels = { pending: 'Pending', in_progress: 'In progress', solved: 'Solved' };
const colors = {
  pending: 'bg-amber-950 text-amber-200',
  in_progress: 'bg-sky-950 text-sky-200',
  solved: 'bg-emerald-950 text-emerald-200',
};
function StatusBadge({ status }: { status: Status }) {
  return (
    <span className={'rounded-full px-3 py-1 text-xs whitespace-nowrap font-semibold ' + colors[status]}>
      {labels[status]}
    </span>
  );
}
function Attachment({ message }: { message: Message }) {
  const src = '/api/support/admin/attachments/' + encodeURIComponent(message.id);
  if (!message.attachmentType) return null;
  return message.attachmentType === 'video/mp4' ? (
    <video className="mt-2 max-h-56 max-w-full rounded" controls preload="none" src={src} />
  ) : (
    <a href={src} target="_blank" rel="noopener noreferrer">
      <img
        loading="lazy"
        alt="View attached receipt or image"
        src={src}
        className="mt-2 max-h-44 max-w-full rounded object-contain"
      />
    </a>
  );
}

export default function Support() {
  const [rows, setRows] = useState<Conversation[]>([]);
  const [id, setId] = useState<number | null>(null);
  const [ticket, setTicket] = useState<Detail | null>(null);
  const [agent, setAgent] = useState('');
  const superAdmin = useAuth((s) => s.admin?.role === 'superadmin');
  const [filter, setFilter] = useState<Status | 'all'>('all');
  const [search, setSearch] = useState('');
  const [answers, setAnswers] = useState(false);
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [error, setError] = useState('');
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const selected = rows.find((t) => t.id === id);
  const thread = ticket?.id === id ? ticket : null;
  const mine = thread?.agentId === agent;
  const reply = id ? (drafts[id] ?? '') : '';
  const last = thread?.messages[thread.messages.length - 1]?.id;
  useEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [last]);
  useEffect(() => {
    let stopped = false;
    let timeout: number | undefined;
    const controller = new AbortController();
    async function load(wait = false) {
      if (document.hidden) {
        timeout = window.setTimeout(() => load(), 3000);
        return;
      }
      try {
        const { data } = await api.get('/support/admin/conversations', {
          signal: controller.signal,
          params: { open: id ?? undefined, wait: wait ? 1 : 0 },
        });
        if (stopped) return;
        setOffline(false);
        setRows(data.data);
        setTicket(data.current);
        setAgent(data.agentId);
        timeout = window.setTimeout(() => load(true), 150);
      } catch {
        if (!stopped) {
          setOffline(true);
          timeout = window.setTimeout(() => load(), 8000);
        }
      }
    }
    void load();
    return () => {
      stopped = true;
      controller.abort();
      window.clearTimeout(timeout);
    };
  }, [id, refresh]);

  async function action(status?: Status) {
    if (!id || busy || (!status && !reply.trim())) return;
    setBusy(true);
    setError('');
    const url = '/support/admin/conversations/' + id;
    try {
      if (status) await api.put(url + '/status', { status });
      else {
        await api.post(url, { message: reply.trim() });
        setDrafts((old) => ({ ...old, [id]: '' }));
      }
    } catch (e: any) {
      setError(e.response?.data?.message ?? 'Unable to update this ticket. Try again.');
    } finally {
      setRefresh((n) => n + 1);
      setBusy(false);
    }
  }
  const shown = rows.filter(
    (r) =>
      (filter === 'all' || r.status === filter) &&
      [r.name, r.mobile, 'CB-' + r.id, r.topic]
        .join(' ')
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );
  const unread = rows.reduce((n, r) => n + r._count.chatMessages, 0);
  return (
    <main className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Support inbox</h1>
          <p className="text-sm text-slate-400">
            {offline ? 'Reconnecting…' : unread + ' unread messages'}
          </p>
        </div>
        <button className="btn bg-slate-700" onClick={() => setAnswers(!answers)}>
          Automatic answers
        </button>
      </div>
      {answers && <AutomaticAnswers onClose={() => setAnswers(false)} />}
      <div className="flex flex-wrap gap-2">
        {(['all', 'pending', 'in_progress', 'solved'] as const).map((s) => (
          <button
            key={s}
            aria-pressed={filter === s}
            onClick={() => setFilter(s)}
            className={
              'btn text-sm ' +
              (s === filter ? 'bg-emerald-300 text-slate-950' : 'bg-slate-800 text-slate-200')
            }
          >
            {s === 'all' ? 'All' : labels[s]} ·{' '}
            {rows.filter((r) => s === 'all' || r.status === s).length}
          </button>
        ))}
      </div>
      {error && (
        <div role="alert" className="text-red-300">
          {error}
        </div>
      )}
      <div className="grid gap-4 xl:grid-cols-[minmax(290px,34%)_1fr]">
        <aside className="min-w-0 rounded-2xl bg-[#121f32] border border-slate-700 overflow-hidden">
          <div className="p-3">
            <input
              type="search"
              aria-label="Search tickets"
              className="input"
              placeholder="Name, mobile or ticket number"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="max-h-64 xl:max-h-[65vh] overflow-auto">
            {shown.map((row) => (
              <button
                key={row.id}
                disabled={busy}
                className={
                  'w-full text-left p-4 border-t border-slate-700 hover:bg-slate-700 ' +
                  (id === row.id ? 'bg-[#244452]' : '')
                }
                onClick={() => {
                  setId(row.id);
                  setError('');
                  setRefresh((v) => v + 1);
                }}
              >
                <div className="flex items-center gap-2 justify-between">
                  <strong className="truncate">{row.name}</strong>
                  <StatusBadge status={row.status} />
                </div>
                <div className="text-xs text-slate-300 my-1">
                  CB-{row.id} · {row.mobile}
                </div>
                <div className="text-sm truncate">{row.topic}</div>
                <div className="flex gap-2 items-center justify-between text-sm text-slate-400 mt-1">
                  <span className="truncate">{row.chatMessages[0]?.message}</span>
                  {!!row._count.chatMessages && (
                    <b className="bg-emerald-300 rounded-full text-slate-900 px-2">
                      {row._count.chatMessages}
                    </b>
                  )}
                </div>
              </button>
            ))}
            {!shown.length && <p className="text-slate-400 p-5">No matching tickets</p>}
          </div>
        </aside>
        <section className="rounded-2xl min-w-0 bg-[#121f32] border border-slate-700 overflow-hidden flex flex-col">
          {!thread || !selected ? (
            <div className="m-auto text-center py-24 px-6">
              <h2 className="text-lg font-semibold">
                {id ? 'Loading ticket…' : rows.length ? 'Select a conversation' : 'No open tickets'}
              </h2>
              <p className="text-sm text-slate-300 mt-2">
                When a user asks for support, their question and the assistant’s answer appear here.
              </p>
            </div>
          ) : (
            <>
              <div className="p-4 border-b border-slate-700 bg-[#192a40] flex flex-wrap gap-3 items-center">
                <span className="grid place-items-center rounded-full bg-teal-900 text-emerald-100 h-10 w-10">
                  {selected.name.slice(0, 2).toUpperCase()}
                </span>
                <div className="flex-1 min-w-0 break-words">
                  <strong>{selected.name}</strong>
                  <p className="text-sm text-slate-300">
                    CB-{thread.id} · {thread.topic}
                  </p>
                </div>
                <StatusBadge status={thread.status} />
                <button
                  disabled={busy}
                  aria-label="Close conversation"
                  className="text-xl px-2"
                  onClick={() => setId(null)}
                >
                  ×
                </button>
              </div>
              {thread.payment && (
                <div className="p-3 text-sm bg-slate-800 text-sky-200">{thread.payment}</div>
              )}
              <div ref={list} className="p-4 flex-1 space-y-3 max-h-[49vh] min-h-52 overflow-y-auto">
                {thread.messages.map((m) => (
                  <div
                    key={m.id}
                    className={
                      'w-fit max-w-[90%] rounded-xl px-4 py-3 ' +
                      (m.sender === 'admin' ? 'ml-auto bg-[#12433c]' : 'bg-[#1e3047]')
                    }
                  >
                    <div className="text-xs text-slate-300 mb-1">
                      {m.sender === 'admin'
                        ? 'Agent'
                        : m.sender === 'assistant'
                          ? 'Assistant'
                          : selected.name}{' '}
                      · {new Date(m.createdAt).toLocaleString()}
                    </div>
                    <p className="whitespace-pre-wrap break-words">{m.message}</p>
                    <Attachment message={m} />
                  </div>
                ))}
              </div>
              <div className="p-4 border-t border-slate-700 space-y-3">
                {thread.status === 'pending' ? (
                  <button
                    className="btn-primary w-full"
                    disabled={busy}
                    onClick={() => action('in_progress')}
                  >
                    Take over chat
                  </button>
                ) : thread.status === 'solved' ? (
                  <button disabled={busy} className="btn bg-slate-700" onClick={() => action('pending')}>
                    Reopen ticket
                  </button>
                ) : (
                  <>
                    <div className="flex items-center gap-3 text-sm flex-wrap text-emerald-200">
                      <span>{thread.agentName} · Assistant paused</span>
                      {(mine || superAdmin) && (
                        <button
                          className="ml-auto text-slate-300 underline"
                          disabled={busy}
                          onClick={() => action('pending')}
                        >
                          Return to queue
                        </button>
                      )}
                    </div>
                    {mine && (
                      <>
                        {thread.confirmed ? (
                          <button
                            className="btn-primary w-full"
                            disabled={busy}
                            onClick={() => action('solved')}
                          >
                            User confirmed · Mark solved
                          </button>
                        ) : (
                          <>
                            <textarea
                              key={id}
                              aria-label="Admin reply"
                              className="input"
                              maxLength={4000}
                              disabled={busy}
                              value={reply}
                              placeholder="Write a reply…"
                              onChange={(e) => {
                                const value = e.target.value;
                                setDrafts((old) => ({ ...old, [thread.id]: value }));
                              }}
                            />
                            <div className="flex flex-wrap gap-3 items-center">
                              <button
                                className="text-sm text-emerald-200"
                                disabled={busy}
                                onClick={() =>
                                  setDrafts((old) => ({
                                    ...old,
                                    [thread.id]:
                                      thread.payment ??
                                      'I’m reviewing your question. I’ll update you here.',
                                  }))
                                }
                              >
                                {thread.payment ? 'Use verified status' : 'Insert quick reply'}
                              </button>
                              <button
                                className="btn-primary ml-auto disabled:opacity-50"
                                disabled={busy || !reply.trim()}
                                onClick={() => action()}
                              >
                                {busy ? 'Sending…' : 'Send reply →'}
                              </button>
                            </div>
                          </>
                        )}
                      </>
                    )}
                  </>
                )}
              </div>
            </>
          )}
        </section>
      </div>
    </main>
  );
}
