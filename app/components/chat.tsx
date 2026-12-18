'use client';

import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport, isToolUIPart, getToolName, UIMessage } from 'ai';
import { useState, useRef, useEffect, useCallback, useMemo, memo, useLayoutEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CHAT_API_PATH } from '../lib/config';
import { ChatSession as Session } from '@/db';
import type { DbCollection, DbLocation } from '@/db';
import {
  safeJsonParse,
  isImageOutput,
  isRetryHint,
  ImageOutput,
  MAP_FAILURE_MESSAGE,
  MAP_TOOL_ERROR_PREFIXES
} from '../lib/messageUtils';
import { dropInterruptedToolParts, isProgressOutput, type ProgressOutput } from '../lib/toolProgress';
import type { Collection } from '../lib/collections';
import { AMBIANCE_OPTIONS } from '../lib/collections';
import { useSessionContext } from './session-context';
import { CampaignPromptModal } from './campaign-modal';
import { ModalOverlay } from './modal';
import { useSession } from 'next-auth/react';
import { VALID_TERRAINS, VALID_SETTINGS, type Terrain, type Setting } from '../lib/mapPrompts';
import { ChatMarkdown } from './chat-markdown';
import { ChatInputForm } from './chat-input';
import FeedbackButton from './feedback-button';
import { ToolProgress, ProgressSummary, ThinkingIndicator, GETTING_STARTED_PROGRESS } from './tool-progress';

const MAP_TOOL_NAMES = new Set(['mapAgent', 'editEncounterMap']);

// Friendly past-tense text for the stub tools in app/lib/tools.ts. Anything not
// listed here (including future tools) falls back to a humanized tool name —
// never the raw camelCase identifier.
const TOOL_DISPLAY_TEXT: Record<string, string> = {
  generateCharacter: 'Generated a character',
  createCampaign: 'Created a campaign',
  lookupSRD: 'Looked up the rules',
};

function humanizeToolName(name: string): string {
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  return `Used ${words}`;
}

// Assistant text is Markdown; memoized on the text itself so earlier, unchanging
// messages don't re-parse on every token streamed into a later message.
const MarkdownMessage = memo(function MarkdownMessage({ text }: { text: string }) {
  return <ChatMarkdown content={text} />;
});

// Clickable map card for a finished image output.
function MapImageCard({ image, onSelect }: { image: ImageOutput; onSelect: (image: ImageOutput) => void }) {
  return (
    <div className="mt-2 rounded-lg overflow-hidden cursor-pointer"
      style={{ border: '1px solid var(--neutral-200)' }}
      onClick={() => onSelect(image)}>
      <img src={image.src} alt={image.label} className="w-full rounded-t-lg" />
      <p className="text-xs px-2 py-1"
        style={{ color: 'var(--neutral-600)', fontFamily: 'var(--font-cinzel), serif' }}>
        {image.label}
      </p>
    </div>
  );
}

// Gold-bordered notice for map-tool failures, shared by the prefix-stripped
// error string and the fixed line shown for output-error/output-denied.
function ToolErrorNotice({ children }: { children: ReactNode }) {
  return (
    <div
      className="mt-2 rounded-lg px-3 py-2 text-sm"
      style={{ background: 'var(--pale-gold)', border: '1px solid var(--accent-gold)', color: 'var(--neutral-900)' }}
    >
      {children}
    </div>
  );
}

function toCollection(db: DbCollection): Collection {
  return {
    id: db.id,
    name: db.name,
    terrain: (db.terrain as Terrain | undefined) ?? undefined,
    setting: (db.setting as Setting | undefined) ?? undefined,
    ambiance: db.ambiance ?? undefined,
    visualDetails: db.visualDetails ?? undefined,
  };
}

function extractSubAgentImage(output: unknown): ImageOutput | null {
  if (typeof output !== 'object' || output === null || !('parts' in output)) return null;
  const msg = output as UIMessage;
  for (const p of (msg.parts ?? [])) {
    if (!isToolUIPart(p) || p.state !== 'output-available') continue;
    const o = safeJsonParse(p.output);
    if (isImageOutput(o)) return o;
  }
  return null;
}

// Prepare messages loaded from DB: strip empty assistant messages (aborted streams)
// and detect if the last user message needs a response.
function prepareSessionMessages(msgs: UIMessage[]): { messages: UIMessage[]; regenerateText: string | null } {
  if (msgs.length === 0) return { messages: msgs, regenerateText: null };

  let cleaned = [...msgs];
  const last = cleaned[cleaned.length - 1];

  // Drop trailing empty assistant message (stream was aborted before any text arrived)
  if (last.role === 'assistant') {
    const hasText = last.parts.some(
      (p) => p.type === 'text' && (p as { type: 'text'; text: string }).text.length > 0
    );
    if (!hasText) cleaned = cleaned.slice(0, -1);
  }

  if (cleaned.length === 0) return { messages: cleaned, regenerateText: null };

  const newLast = cleaned[cleaned.length - 1];
  if (newLast.role === 'user') {
    const textPart = newLast.parts.find((p) => p.type === 'text') as { type: 'text'; text: string } | undefined;
    const text = textPart?.text ?? null;
    if (text) {
      // Remove the user message from display; sendMessage will re-add it when regenerating
      return { messages: cleaned.slice(0, -1), regenerateText: text };
    }
  }

  return { messages: cleaned, regenerateText: null };
}

function GuestBanner() {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  return (
    <div
      data-nosnippet
      style={{
        position: 'relative',
        background: '#fef3c7',
        borderBottom: '1px solid #f59e0b',
        padding: '6px 16px',
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        flexShrink: 0,
      }}
    >
      <span style={{ fontSize: '0.875rem', color: '#0f172a', textAlign: 'center' }}>
        You&apos;re chatting as a guest.{' '}
        <a href="/auth/sign-in" style={{ fontWeight: 600, color: '#2563eb', textDecoration: 'underline' }}>
          Sign in
        </a>{' '}
        to save your conversations, access past campaigns, and download homebrew content.
      </span>
      <button
        onClick={() => setDismissed(true)}
        style={{
          position: 'absolute',
          right: '10px',
          padding: '6px',
          color: '#334155',
          background: 'none',
          border: 'none',
          cursor: 'pointer',
          fontSize: '1.1rem',
          lineHeight: 1,
        }}
        aria-label="Dismiss"
      >
        ✕
      </button>
    </div>
  );
}


interface ChatProps {
  initialSessionId?: string;
}

function downloadImage(img: ImageOutput) {
  const a = document.createElement('a');
  a.href = img.src;
  a.download = `${img.label.replace(/[^a-z0-9]/gi, '-')}.png`;
  a.click();
}

function ImageThumbnail({
  img,
  onSelect,
  onDelete,
  onDownload,
}: {
  img: ImageOutput;
  onSelect: () => void;
  onDelete: () => void;
  onDownload: () => void;
}) {
  return (
    <div
      className="relative group rounded-lg overflow-hidden cursor-pointer"
      style={{ border: '1px solid var(--neutral-200)' }}
      onClick={onSelect}
    >
      <img src={img.src} alt={img.label} className="w-full aspect-square object-cover" />
      <p className="text-xs px-1.5 py-1 truncate" style={{ color: 'var(--neutral-600)' }}>
        {img.label}
      </p>
      <div className="absolute top-1 right-1 flex md:hidden md:group-hover:flex gap-1">
        <button
          onClick={(e) => { e.stopPropagation(); onDownload(); }}
          className="w-6 h-6 rounded text-xs flex items-center justify-center"
          style={{ background: 'rgba(255,255,255,0.9)', color: 'var(--neutral-600)' }}
          title="Download"
        >↓</button>
        <button
          onClick={(e) => { e.stopPropagation(); onDelete(); }}
          className="w-6 h-6 rounded text-xs flex items-center justify-center"
          style={{ background: 'rgba(255,255,255,0.9)', color: '#dc2626' }}
          title="Delete"
        >✕</button>
      </div>
    </div>
  );
}

function ImageModal({
  img,
  onClose,
  onDelete,
  onDownload,
}: {
  img: ImageOutput;
  onClose: () => void;
  onDelete: () => void;
  onDownload: () => void;
}) {
  return (
    <ModalOverlay onClose={onClose} backdrop="rgba(0,0,0,0.7)">
      <div className="relative bg-white rounded-xl overflow-hidden max-w-2xl w-full mx-4 max-h-[90dvh] flex flex-col">
        <img src={img.src} alt={img.label} className="w-full object-contain max-h-[60dvh]" />
        <div className="px-4 py-3 flex flex-col gap-2">
          <p className="text-sm font-semibold" style={{ color: 'var(--neutral-900)', fontFamily: 'var(--font-cinzel), serif' }}>
            {img.label}
          </p>
          {img.prompt && (
            <details className="text-sm" style={{ color: 'var(--neutral-700)' }}>
              <summary
                className="cursor-pointer text-xs uppercase tracking-wider mb-1"
                style={{ color: 'var(--neutral-600)' }}
              >
                Generation prompt
              </summary>
              <p className="whitespace-pre-wrap leading-relaxed mt-1">{img.prompt}</p>
            </details>
          )}
          <div className="flex gap-2 pt-1">
            <button
              onClick={onDownload}
              className="flex-1 text-sm rounded py-1.5 font-semibold"
              style={{ background: 'var(--primary-blue)', color: '#fff' }}
            >
              Download
            </button>
            <button
              onClick={() => { onDelete(); onClose(); }}
              className="text-sm rounded py-1.5 px-3"
              style={{ background: 'transparent', color: '#dc2626', border: '1px solid #dc2626' }}
            >
              Delete
            </button>
            <button
              onClick={onClose}
              className="text-sm rounded py-1.5 px-3"
              style={{ background: 'transparent', color: 'var(--neutral-600)', border: '1px solid var(--neutral-200)' }}
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </ModalOverlay>
  );
}

const CollectionFolder = memo(function CollectionFolder({
  collection,
  isActive,
  images,
  pills,
  locations,
  autoEdit,
  onActivate,
  onDelete,
  onUpdate,
  onSelectImage,
  onDeleteImage,
  onExpand,
}: {
  collection: Collection;
  isActive: boolean;
  images: import('../lib/messageUtils').ImageOutput[];
  pills: string[];
  locations?: DbLocation[];
  autoEdit?: boolean;
  onActivate: (id: string, isActive: boolean) => void;
  onDelete: (id: string) => void;
  onUpdate: (updated: Collection) => void;
  onSelectImage: (img: ImageOutput) => void;
  onDeleteImage: (src: string) => void;
  onExpand?: (id: string) => void;
}) {
  const [open, setOpen] = useState(images.length > 0);
  const [editing, setEditing] = useState(autoEdit ?? false);

  useEffect(() => {
    if (images.length > 0) setOpen(true);
  }, [images.length]);

  const onExpandRef = useRef(onExpand);
  useLayoutEffect(() => { onExpandRef.current = onExpand; });
  useEffect(() => {
    if (open) onExpandRef.current?.(collection.id);
  }, [open, collection.id]);
  const [draft, setDraft] = useState<Collection>({ ...collection });

  function handleSave() {
    const saved = { ...draft };
    if (!saved.name.trim() || saved.name === 'New Collection') {
      const base = draft.setting ?? draft.terrain ?? 'Location';
      saved.name = `The ${base.charAt(0).toUpperCase()}${base.slice(1)}`;
    }
    onUpdate(saved);
    setEditing(false);
  }

  return (
    <div
      className="rounded-lg overflow-hidden transition-all"
      style={{
        border: isActive ? '1.5px solid var(--primary-blue)' : '1px solid var(--neutral-200)',
        background: isActive ? 'var(--pale-blue)' : '#fff',
      }}
    >
      {/* Row header */}
      <div className="flex items-center gap-2 px-2.5 py-2 cursor-pointer" onClick={() => onActivate(collection.id, isActive)}>
        <span
          className="flex-shrink-0 rounded-full"
          style={{
            width: 8, height: 8,
            background: isActive ? 'var(--primary-blue)' : 'var(--neutral-200)',
            boxShadow: isActive ? '0 0 0 2px rgba(37,99,235,0.2)' : 'none',
          }}
        />
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold truncate" style={{ color: isActive ? 'var(--primary-blue)' : 'var(--neutral-900)', fontFamily: 'var(--font-cinzel), serif' }}>
            {collection.name}
          </p>
          {pills.length > 0 ? (
            <div className="flex flex-wrap gap-1 mt-0.5">
              {pills.map((pill) => (
                <span key={pill} className="text-xs rounded px-1.5 py-px" style={{ background: 'var(--neutral-100)', color: 'var(--neutral-600)', border: '1px solid var(--neutral-200)' }}>
                  {pill}
                </span>
              ))}
            </div>
          ) : (
            <p className="text-xs mt-0.5" style={{ color: 'var(--neutral-600)' }}>No location context</p>
          )}
        </div>
        <div className="flex items-center gap-1 flex-shrink-0" onClick={(e) => e.stopPropagation()}>
          <span className="text-xs" style={{ color: 'var(--neutral-600)' }}>{images.length}</span>
          <button className="text-xs rounded px-1 min-w-6 h-6" style={{ color: 'var(--neutral-600)' }}
            onClick={(e) => { e.stopPropagation(); setEditing((v) => !v); }} title="Edit">✎</button>
          <button className="text-xs rounded px-1 min-w-6 h-6" style={{ color: 'var(--neutral-600)' }}
            onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }} title="Toggle">{open ? '▼' : '▶'}</button>
          <button className="text-xs rounded px-1 min-w-6 h-6" style={{ color: '#dc2626' }}
            onClick={(e) => { e.stopPropagation(); onDelete(collection.id); }} title="Delete">✕</button>
        </div>
      </div>

      {/* Inline edit form */}
      {editing && (
        <div className="px-3 pb-3 pt-2" style={{ borderTop: '1px solid var(--neutral-200)' }} onClick={(e) => e.stopPropagation()}>
          {/* Name */}
          <div className="mb-3">
            <label className="block text-sm uppercase tracking-wider mb-1" style={{ color: 'var(--neutral-600)' }}>
              Name <span style={{ color: 'var(--neutral-600)', opacity: 0.6 }}>(optional — auto-generated)</span>
            </label>
            <input
              className="w-full text-base rounded px-3 py-2 outline-none"
              style={{ border: '1px solid var(--neutral-200)', background: 'var(--neutral-100)', color: 'var(--neutral-900)' }}
              value={draft.name === 'New Collection' ? '' : draft.name}
              placeholder="e.g. Gilded Hollow"
              onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value || 'New Collection' }))}
            />
          </div>

          {/* Terrain + Setting */}
          <div className="grid grid-cols-2 gap-2 mb-3">
            <div>
              <label className="block text-sm uppercase tracking-wider mb-1" style={{ color: 'var(--neutral-600)' }}>Terrain</label>
              <select
                className="w-full text-base rounded px-2 py-2 outline-none"
                style={{ border: '1px solid var(--neutral-200)', background: 'var(--neutral-100)', color: 'var(--neutral-900)' }}
                value={draft.terrain ?? ''}
                onChange={(e) => setDraft((d) => ({ ...d, terrain: (e.target.value as typeof d.terrain) || undefined }))}
              >
                <option value="">Any</option>
                {VALID_TERRAINS.map((t) => <option key={t} value={t}>{t.charAt(0).toUpperCase() + t.slice(1)}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-sm uppercase tracking-wider mb-1" style={{ color: 'var(--neutral-600)' }}>Setting</label>
              <select
                className="w-full text-base rounded px-2 py-2 outline-none"
                style={{ border: '1px solid var(--neutral-200)', background: 'var(--neutral-100)', color: 'var(--neutral-900)' }}
                value={draft.setting ?? ''}
                onChange={(e) => setDraft((d) => ({ ...d, setting: (e.target.value as typeof d.setting) || undefined }))}
              >
                <option value="">None</option>
                {VALID_SETTINGS.map((s) => <option key={s} value={s}>{s.charAt(0).toUpperCase() + s.slice(1)}</option>)}
              </select>
            </div>
          </div>

          {/* Ambiance pills */}
          <div className="mb-3">
            <label className="block text-sm uppercase tracking-wider mb-1.5" style={{ color: 'var(--neutral-600)' }}>Ambiance</label>
            <div className="flex flex-wrap gap-1.5">
              {AMBIANCE_OPTIONS.map(({ label }) => (
                <button
                  key={label}
                  className="text-sm rounded-full px-3 py-1 transition-all"
                  style={{
                    border: `1px solid ${draft.ambiance === label ? 'var(--primary-blue)' : 'var(--neutral-200)'}`,
                    background: draft.ambiance === label ? 'var(--pale-blue)' : 'var(--neutral-100)',
                    color: draft.ambiance === label ? 'var(--primary-blue)' : 'var(--neutral-600)',
                  }}
                  onClick={() => setDraft((d) => ({ ...d, ambiance: d.ambiance === label ? undefined : label }))}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Visual details */}
          <div className="mb-3">
            <label className="block text-sm uppercase tracking-wider mb-1" style={{ color: 'var(--neutral-600)' }}>
              Visual details <span style={{ opacity: 0.6 }}>(optional)</span>
            </label>
            <textarea
              className="w-full text-base rounded px-3 py-2 outline-none resize-none"
              style={{ border: '1px solid var(--neutral-200)', background: 'var(--neutral-100)', color: 'var(--neutral-900)', height: 64 }}
              placeholder="e.g. pearl-dust walls, glowing fungi, raised cypress walkways..."
              value={draft.visualDetails ?? ''}
              onChange={(e) => setDraft((d) => ({ ...d, visualDetails: e.target.value || undefined }))}
            />
          </div>

          {/* Actions */}
          <div className="flex gap-2">
            <button
              className="flex-1 text-base rounded py-2 font-semibold transition-all"
              style={{ background: 'var(--primary-blue)', color: '#fff', border: 'none' }}
              onClick={handleSave}
            >
              Save
            </button>
            <button
              className="flex-1 text-base rounded py-2 transition-all"
              style={{ background: 'transparent', color: 'var(--neutral-600)', border: '1px solid var(--neutral-200)' }}
              onClick={() => { setDraft({ ...collection }); setEditing(false); }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Images */}
      {open && images.length > 0 && (
        <div className="grid grid-cols-2 gap-1.5 p-2" style={{ borderTop: '1px solid var(--neutral-200)' }}>
          {images.map((img, i) => (
            <ImageThumbnail
              key={i}
              img={img}
              onSelect={() => onSelectImage(img)}
              onDelete={() => onDeleteImage(img.src)}
              onDownload={() => downloadImage(img)}
            />
          ))}
        </div>
      )}
      {open && images.length === 0 && (!locations || locations.length === 0) && (
        <p className="text-xs px-3 pb-2" style={{ color: 'var(--neutral-600)' }}>No maps yet</p>
      )}
      {open && locations && locations.length > 0 && (
        <div className="px-3 pb-2 pt-1" style={{ borderTop: '1px solid var(--neutral-200)' }}>
          <p className="text-xs uppercase tracking-wider mb-1" style={{ color: 'var(--neutral-600)' }}>
            Saved maps
          </p>
          {locations.slice(0, 5).map((loc) => (
            <p key={loc.id} className="text-xs truncate py-0.5" style={{ color: 'var(--neutral-700)' }}>
              {loc.name}
            </p>
          ))}
          {locations.length > 5 && (
            <p className="text-xs" style={{ color: 'var(--neutral-600)' }}>+{locations.length - 5} more</p>
          )}
        </div>
      )}
    </div>
  );
});

export default function Chat({ initialSessionId }: ChatProps) {
  const [input, setInput] = useState('');
  const [rightSidebarOpen, setRightSidebarOpen] = useState(false);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [activeCollectionId, setActiveCollectionId] = useState<string | null>(null);
  const [locationsByCollection, setLocationsByCollection] = useState<Record<string, DbLocation[]>>({});
  const [selectedImage, setSelectedImage] = useState<ImageOutput | null>(null);
  const [deletedSrcs, setDeletedSrcs] = useState<Set<string>>(new Set());
  const messagesEndRef = useRef<HTMLDivElement>(null);
  // Last progress snapshot per toolCallId, plus when it was stored and when the
  // final output first rendered — lets the collapsed summary keep an accurate
  // total even if the fully-done snapshot never gets its own render.
  const lastProgressRef = useRef<Map<string, { snapshot: ProgressOutput; receivedAt: number; finalAt?: number }>>(
    new Map()
  );
  const activeSessionIdRef = useRef<string | null>(null);
  const messagesRef = useRef<UIMessage[]>([]);
  // The last messages array a PUT stored, and for which session
  const lastPersistedRef = useRef<{ id: string; messages: UIMessage[] } | null>(null);
  const pendingMessageRef = useRef<string | null>(null);
  const activeCollectionRef = useRef<Collection | undefined>(undefined);
  const loadingLocationsRef = useRef<Set<string>>(new Set());
  const [newlyAddedId, setNewlyAddedId] = useState<string | null>(null);
  const [showAddMenu, setShowAddMenu] = useState(false);
  const addMenuRef = useRef<HTMLDivElement>(null);
  const [showExistingPicker, setShowExistingPicker] = useState(false);
  const [allCollections, setAllCollections] = useState<Collection[]>([]);
  const [pickerSearch, setPickerSearch] = useState('');
  const [loadingPicker, setLoadingPicker] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);

  const { sessions, setSessions, activeSessionId, setActiveSessionId, setHandlers, campaigns, campaignActions, openSidebar } = useSessionContext();
  const { status: authStatus } = useSession();
  const [campaignPromptOpen, setCampaignPromptOpen] = useState(false);
  // Latest new-session create; kept after it resolves so the prompt's choice can chain on it
  const sessionCreateRef = useRef<Promise<Session> | null>(null);
  // Set while a create is in flight, so a double click creates one session
  const creatingSessionRef = useRef(false);

  const activeCollection = collections.find((c) => c.id === activeCollectionId) ?? undefined;

  const transport = useMemo(
    () => new DefaultChatTransport({
      api: CHAT_API_PATH,
      body: () => ({
        sessionId: activeSessionIdRef.current,
        activeCollection: activeCollectionRef.current,
      }),
    }),
    []
  );

  const { messages, sendMessage, status, setMessages, stop } = useChat({ transport });

  // Keep refs in sync so async callbacks always have current values
  useEffect(() => {
    activeSessionIdRef.current = activeSessionId;
  }, [activeSessionId]);

  useEffect(() => {
    activeCollectionRef.current = activeCollection;
  }, [activeCollection]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  const persistMessages = useCallback(async (id: string, msgs: UIMessage[]) => {
    const r = await fetch(`/api/sessions/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: dropInterruptedToolParts(msgs) }),
    });
    if (r.ok) lastPersistedRef.current = { id, messages: msgs };
    return r.json() as Promise<{ session?: Session }>;
  }, []);

  // On mount: load or create initial session
  useEffect(() => {
    async function init() {
      if (authStatus !== 'authenticated') return;

      const list: Session[] = await fetch('/api/sessions')
        .then((r) => r.json())
        .then((d) => d.sessions ?? []);

      if (list.length === 0) {
        const created = await fetch('/api/sessions', { method: 'POST' })
          .then((r) => r.json())
          .then((d) => d.session as Session);
        if (created) {
          setSessions([created]);
          setActiveSessionId(created.id);
        }
        return;
      }

      setSessions(list);
      const active = initialSessionId
        ? (list.find((s) => s.id === initialSessionId) ?? list[0])
        : list[0];
      setActiveSessionId(active.id);
      try {
        const parsed = JSON.parse(active.messages) as UIMessage[];
        const { messages: preparedMsgs, regenerateText } = prepareSessionMessages(parsed);
        setMessages(preparedMsgs);
        pendingMessageRef.current = regenerateText;
      } catch {
        setMessages([]);
      }
    }
    if (authStatus !== 'loading') init();
  }, [authStatus, initialSessionId, setMessages, setSessions, setActiveSessionId]);

  useEffect(() => {
    if (authStatus !== 'authenticated') return;
    setNewlyAddedId(null);
    setActiveCollectionId(null);
    if (!activeSessionId) {
      setCollections([]);
      setLocationsByCollection({});
      return;
    }
    let cancelled = false;
    fetch(`/api/collections?sessionId=${activeSessionId}`)
      .then((r) => r.json())
      .then((data: DbCollection[]) => {
        if (!cancelled && Array.isArray(data)) setCollections(data.map(toCollection));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [authStatus, activeSessionId]);

  // Persist messages when a response completes
  useEffect(() => {
    const id = activeSessionIdRef.current;
    if (status === 'ready' && messages.length > 0 && id) {
      persistMessages(id, messages).then((d) => {
        if (d.session) {
          // Keep the locally-known campaign_id: this response may have been
          // committed before a concurrent assignment and must not undo it
          setSessions((prev) =>
            prev.map((s) => (s.id === d.session!.id ? { ...d.session!, campaign_id: s.campaign_id } : s))
          );
        }
      });
    }
  }, [messages, status, persistMessages]);

  // Auto-regenerate when a session is loaded with an unanswered user message.
  // Uses a ref (not state) so the null-clear on first fire prevents double-sends
  // in React strict mode.
  useEffect(() => {
    const text = pendingMessageRef.current;
    if (!text || status !== 'ready') return;
    pendingMessageRef.current = null;
    sendMessage({ text });
  }, [activeSessionId, status, sendMessage]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const saveCurrentSession = useCallback(async () => {
    const id = activeSessionIdRef.current;
    const current = messagesRef.current;
    if (!id || current.length === 0) return;
    // Skip when this exact array is already stored; an interrupted stream
    // leaves a newer one, which still saves
    if (lastPersistedRef.current?.id === id && lastPersistedRef.current.messages === current) return;
    await persistMessages(id, current);
  }, [persistMessages]);

  const fetchLocations = useCallback(async (collectionId: string) => {
    if (loadingLocationsRef.current.has(collectionId)) return;
    loadingLocationsRef.current.add(collectionId);
    try {
      const res = await fetch(`/api/collections/${collectionId}/locations?sessionId=${activeSessionIdRef.current ?? ''}`);
      const locs: DbLocation[] = await res.json();
      setLocationsByCollection((prev) => ({ ...prev, [collectionId]: Array.isArray(locs) ? locs : [] }));
    } catch {
      loadingLocationsRef.current.delete(collectionId);
    }
  }, []);

  const handleAddCollection = useCallback(async () => {
    if (authStatus === 'authenticated') {
      if (!activeSessionId) return;
      const col: DbCollection = await fetch('/api/collections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'New Collection', sessionId: activeSessionId }),
      }).then((r) => r.json());
      if (col?.id) {
        setCollections((prev) => [...prev, toCollection(col)]);
        setActiveCollectionId(col.id);
        setNewlyAddedId(col.id);
      }
    } else {
      const id = crypto.randomUUID();
      setCollections((prev) => [...prev, { id, name: 'New Collection' }]);
      setActiveCollectionId(id);
      setNewlyAddedId(id);
    }
  }, [authStatus, activeSessionId]);

  const handleOpenPicker = useCallback(async () => {
    if (!activeSessionId) return;
    setShowAddMenu(false);
    setPickerSearch('');
    setLoadingPicker(true);
    setShowExistingPicker(true);
    try {
      const res = await fetch(`/api/collections/all?excludeSessionId=${activeSessionId}`);
      const data: DbCollection[] = await res.json();
      setAllCollections(Array.isArray(data) ? data.map(toCollection) : []);
    } catch {
      setAllCollections([]);
    } finally {
      setLoadingPicker(false);
    }
  }, [activeSessionId]);

  const handleLinkCollection = useCallback(async (collectionId: string) => {
    if (!activeSessionId) return;
    setShowExistingPicker(false);
    try {
      const res = await fetch(`/api/collections/${collectionId}/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: activeSessionId }),
      });
      if (!res.ok) throw new Error(`Failed to link collection: ${res.status}`);
      const linked: DbCollection = await res.json();
      if (linked?.id) {
        setCollections((prev) => [...prev, toCollection(linked)]);
        setActiveCollectionId(linked.id);
      }
    } catch (err) {
      console.error('Failed to add collection to session:', err);
    }
  }, [activeSessionId]);

  const handleUpdateCollection = useCallback(async (updated: Collection) => {
    setCollections((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
    if (authStatus === 'authenticated') {
      await fetch(`/api/collections/${updated.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: updated.name,
          terrain: updated.terrain ?? null,
          setting: updated.setting ?? null,
          ambiance: updated.ambiance ?? null,
          visualDetails: updated.visualDetails ?? null,
        }),
      });
    }
  }, [authStatus]);

  const handleDeleteCollection = useCallback(async (id: string) => {
    if (authStatus !== 'authenticated') {
      setCollections((prev) => prev.filter((c) => c.id !== id));
      if (activeCollectionId === id) setActiveCollectionId(null);
      return;
    }

    const res = await fetch(`/api/collections/${id}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: activeSessionId, confirmed: false }),
    });
    const data = await res.json() as { deleted: boolean; reason?: string };

    if (data.reason === 'removed_from_session') {
      setCollections((prev) => prev.filter((c) => c.id !== id));
      if (activeCollectionId === id) setActiveCollectionId(null);
      return;
    }

    if (data.reason === 'requires_confirmation') {
      if (!window.confirm('Delete this collection and all its saved maps permanently?')) return;
      await fetch(`/api/collections/${id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: activeSessionId, confirmed: true }),
      });
      setCollections((prev) => prev.filter((c) => c.id !== id));
      if (activeCollectionId === id) setActiveCollectionId(null);
      return;
    }

    if (data.deleted) {
      setCollections((prev) => prev.filter((c) => c.id !== id));
      if (activeCollectionId === id) setActiveCollectionId(null);
    }
  }, [authStatus, activeCollectionId, activeSessionId]);

  const handleSelectSession = useCallback(
    async (id: string) => {
      if (id === activeSessionIdRef.current) return;
      stop();

      const session = await fetch(`/api/sessions`)
        .then((r) => r.json())
        .then((d) => (d.sessions as Session[]).find((s) => s.id === id));

      if (!session) return;

      // Save after the async fetch so React has flushed stop()'s state update
      // and messagesRef.current includes the final streaming content.
      await saveCurrentSession();

      setActiveSessionId(id);
      try {
        const parsed = JSON.parse(session.messages) as UIMessage[];
        const { messages: preparedMsgs, regenerateText } = prepareSessionMessages(parsed);
        setMessages(preparedMsgs);
        pendingMessageRef.current = regenerateText;
      } catch {
        setMessages([]);
      }
    },
    [saveCurrentSession, setMessages, stop]
  );

  const handleNewSession = useCallback(async () => {
    stop();

    if (authStatus !== 'authenticated') {
      setMessages([]);
      return;
    }

    if (creatingSessionRef.current) return;
    creatingSessionRef.current = true;

    // Open before any await so the prompt paints in the click's frame; the
    // chosen campaign is assigned once the create returns
    if (campaigns.length > 0) setCampaignPromptOpen(true);

    const previousId = activeSessionIdRef.current;
    const previousMessages = messagesRef.current;
    try {
      // saveCurrentSession captures the current id and messages synchronously, so
      // the chat can clear at once while the save and the create run in parallel.
      // Clearing early can't wipe the old session: the persist effect skips empty
      // message lists, and nulling the id detaches the chat from the old session
      // so nothing is persisted into it while the create is in flight.
      saveCurrentSession().catch(console.error);
      setMessages([]);
      setActiveSessionId(null);

      // The insert (and the activation, if any) is queued before this resolves, so
      // functional updates chained on it apply after it (state and refs are not
      // updated yet)
      const created = fetch('/api/sessions', { method: 'POST' })
        .then((r) => {
          if (!r.ok) throw new Error(`Failed to create session: ${r.status}`);
          return r.json();
        })
        .then(({ session }: { session: Session }) => {
          setSessions((prev) => [session, ...prev]);
          // Activate only while still detached: the user may have picked a session,
          // or init() finished, during the wait
          if (activeSessionIdRef.current === null) setActiveSessionId(session.id);
          return session;
        });
      sessionCreateRef.current = created;
      await created;
    } catch (err) {
      console.error(err);
      setCampaignPromptOpen(false);
      // A non-null id means a session was picked or init() finished during the wait
      if (activeSessionIdRef.current === null) {
        setActiveSessionId(previousId);
        setMessages(previousMessages);
      }
      window.alert('Starting a new session failed. Please try again.');
    } finally {
      creatingSessionRef.current = false;
    }
  }, [authStatus, campaigns, saveCurrentSession, setActiveSessionId, setCampaignPromptOpen, setMessages, setSessions, stop]);

  const handleDeleteSession = useCallback(
    async (id: string) => {
      await fetch(`/api/sessions/${id}`, { method: 'DELETE' });
      const next = sessions.filter((s) => s.id !== id);

      if (id === activeSessionIdRef.current) {
        if (next.length > 0) {
          setSessions(next);
          const active = next[0];
          setActiveSessionId(active.id);
          try {
            setMessages(JSON.parse(active.messages) as UIMessage[]);
          } catch {
            setMessages([]);
          }
        } else {
          // Create a fresh session when all are deleted (authenticated users only)
          if (authStatus !== 'authenticated') {
            setMessages([]);
            return;
          }
          const session = await fetch('/api/sessions', { method: 'POST' })
            .then((r) => r.json())
            .then((d) => d.session as Session);
          setSessions([session]);
          setActiveSessionId(session.id);
          setMessages([]);
        }
      } else {
        setSessions(next);
      }
    },
    [authStatus, sessions, setMessages]
  );

  const handleRenameSession = useCallback(async (id: string, name: string) => {
    const res = await fetch(`/api/sessions/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    const { session } = await res.json();
    // campaign_id kept from local state — see the persist effect for why
    setSessions((prev) => prev.map((s) => (s.id === id ? { ...session, campaign_id: s.campaign_id } : s)));
  }, []);

  const handleStarSession = useCallback(async (id: string, starred: boolean) => {
    const res = await fetch(`/api/sessions/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ starred }),
    });
    const { session } = await res.json();
    setSessions((prev) => prev.map((s) => (s.id === id ? { ...session, campaign_id: s.campaign_id } : s)));
  }, []);

  // Register handlers into context so Sidebar (via AppShell) can call them
  useEffect(() => {
    setHandlers({
      onNewSession: handleNewSession,
      onSelectSession: handleSelectSession,
      onDeleteSession: handleDeleteSession,
      onRenameSession: handleRenameSession,
      onStarSession: handleStarSession,
    });
    return () => setHandlers(null);
  }, [handleNewSession, handleSelectSession, handleDeleteSession, handleRenameSession, handleStarSession, setHandlers]);

  useEffect(() => {
    if (!showAddMenu && !showExistingPicker) return;
    function handleClickOutside(e: MouseEvent) {
      if (addMenuRef.current && !addMenuRef.current.contains(e.target as Node)) {
        setShowAddMenu(false);
      }
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setShowExistingPicker(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showAddMenu, showExistingPicker]);

  const collectionImages = useMemo(() =>
    messages.flatMap((msg) =>
      msg.parts
        .filter(isToolUIPart)
        .filter((p) => p.state === 'output-available')
        .flatMap((p) => {
          const parsed = safeJsonParse(p.output);
          if (isImageOutput(parsed)) return [parsed];
          const img = extractSubAgentImage(p.output);
          return img ? [img] : [];
        })
    ).filter((img) => !deletedSrcs.has(img.src)),
    [messages, deletedSrcs]
  );

  const handleDeleteImage = useCallback((src: string) => {
    setDeletedSrcs((prev) => new Set(prev).add(src));
    setSelectedImage((cur) => (cur?.src === src ? null : cur));
  }, []);

  const collectionDataMap = useMemo(() => {
    const map = new Map<string, { folderImages: ImageOutput[]; pills: string[] }>();
    for (const col of collections) {
      map.set(col.id, {
        folderImages: collectionImages.filter((img) => img.collectionId === col.id),
        pills: [col.terrain, col.setting, col.ambiance].filter(Boolean) as string[],
      });
    }
    return map;
  }, [collections, collectionImages]);

  const handleActivateCollection = useCallback((id: string, currentlyActive: boolean) => {
    setActiveCollectionId(currentlyActive ? null : id);
  }, []);

  // Signed-in sends need a session; there is none while the first one loads or a new one is created
  const sessionPending = authStatus === 'authenticated' && !activeSessionId;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || status !== 'ready' || sessionPending) return;
    sendMessage({ text: input });
    setInput('');
  };

  // Thinking row: shown while waiting for the first token, or between a
  // finished tool call and the reply text that follows it.
  const lastMessage = messages[messages.length - 1];
  const lastPart = lastMessage?.parts[lastMessage.parts.length - 1];
  const lastPartIsFinishedTool =
    lastMessage?.role === 'assistant' &&
    !!lastPart &&
    isToolUIPart(lastPart) &&
    lastPart.state === 'output-available' &&
    !lastPart.preliminary;
  const showThinking = status === 'submitted' || (status === 'streaming' && lastPartIsFinishedTool);

  return (
    <div className="flex flex-1 h-full overflow-hidden">
      {/* Chat column */}
      <div className="flex flex-col flex-1 min-w-0">

        {/* Header */}
        <header
          className="relative flex items-center gap-4 px-4 md:px-6 py-5 md:py-14 border-b"
          style={{
            borderColor: 'var(--neutral-200)',
            backgroundImage:
              'linear-gradient(135deg, rgba(219,234,254,0.70) 0%, rgba(248,250,252,0.65) 100%), url(/images/features/chart-realm.webp)',
            backgroundSize: 'cover',
            backgroundPosition: 'center',
          }}
        >
          {/* Mobile-only: left hamburger to open sessions sidebar */}
          <button
            className="md:hidden flex flex-col justify-center gap-1 p-1.5 rounded-lg transition-all"
            style={{ color: 'var(--neutral-600)' }}
            onClick={() => openSidebar?.()}
            title="Open sessions"
          >
            <span className="block w-5 h-0.5 rounded" style={{ background: 'currentColor' }} />
            <span className="block w-5 h-0.5 rounded" style={{ background: 'currentColor' }} />
            <span className="block w-5 h-0.5 rounded" style={{ background: 'currentColor' }} />
          </button>

          <div className="ml-auto flex items-center gap-3">
            <span
              className="w-2 h-2 rounded-full"
              style={{
                background:
                  status === 'streaming' ? 'var(--primary-blue)' : 'var(--neutral-200)',
                boxShadow:
                  status === 'streaming' ? '0 0 0 3px rgba(37,99,235,0.2)' : 'none',
                animation: status === 'streaming' ? 'pulse 1.5s infinite' : 'none',
              }}
            />
            <span className="text-sm capitalize" style={{ color: 'var(--neutral-600)' }}>
              {status}
            </span>
            {/* Collections grid icon */}
            <button
              onClick={() => setRightSidebarOpen((o) => !o)}
              className="flex items-center justify-center p-1.5 rounded-lg transition-all"
              style={{ color: 'var(--neutral-600)' }}
              title="Toggle collections"
            >
              <svg width="18" height="18" viewBox="0 0 16 16" fill="none">
                <rect x="1" y="1" width="6" height="6" rx="1" stroke="currentColor" strokeWidth="1.5"/>
                <rect x="9" y="1" width="6" height="6" rx="1" stroke="currentColor" strokeWidth="1.5"/>
                <rect x="1" y="9" width="6" height="6" rx="1" stroke="currentColor" strokeWidth="1.5"/>
                <rect x="9" y="9" width="6" height="6" rx="1" stroke="currentColor" strokeWidth="1.5"/>
              </svg>
            </button>
          </div>
        </header>

        {authStatus === 'unauthenticated' && <GuestBanner />}

        {/* Messages */}
        <div className="relative flex-1 min-h-0 flex flex-col">
        <div className="flex-1 overflow-y-auto px-4 py-6 space-y-4">
          {messages.map((message: ReturnType<typeof useChat>['messages'][number], msgIndex) => {
            const isLastMessage = msgIndex === messages.length - 1;
            const isLive = isLastMessage && (status === 'submitted' || status === 'streaming');
            return (
            <div
              key={message.id}
              className={`flex w-full max-w-[800px] mx-auto ${message.role === 'user' ? 'justify-end md:pl-[50px]' : 'justify-start md:pr-[50px]'}`}
            >
              <div
                className="max-w-full rounded-xl px-4 py-3 text-base leading-relaxed"
                style={
                  message.role === 'user'
                    ? {
                        background: 'var(--pale-gold)',
                        border: '1px solid var(--light-gold)',
                        color: 'var(--neutral-900)',
                      }
                    : {
                        background: '#ffffff',
                        border: '1px solid var(--neutral-200)',
                        color: 'var(--neutral-700)',
                        boxShadow: '0 1px 4px rgba(0,0,0,0.04)',
                      }
                }
              >
                {message.parts.map((part, i) => {
                  if (part.type === 'text') {
                    if (message.role === 'user') {
                      return (
                        <span key={i} className="whitespace-pre-wrap">
                          {part.text}
                        </span>
                      );
                    }
                    return <MarkdownMessage key={i} text={part.text} />;
                  }
                  if (isToolUIPart(part)) {
                    const name = getToolName(part);
                    const isMapTool = MAP_TOOL_NAMES.has(name);

                    // No output yet: mapAgent / editEncounterMap show a "Getting started" step.
                    if (part.state === 'input-streaming' || part.state === 'input-available') {
                      if (!isMapTool) return null;
                      return <ToolProgress key={i} progress={GETTING_STARTED_PROGRESS} live={isLive} />;
                    }

                    // Map-tool failures: a fixed friendly line, never the raw errorText.
                    if (part.state === 'output-error' || part.state === 'output-denied') {
                      if (!isMapTool) return null;
                      return <ToolErrorNotice key={i}>{MAP_FAILURE_MESSAGE}</ToolErrorNotice>;
                    }

                    if (part.state !== 'output-available') return null;
                    const rawOutput = part.output;

                    // Preliminary progress snapshot. Remembered per toolCallId, along with
                    // when it first arrived, so the collapsed summary can show accurate
                    // timings once the final output arrives.
                    if (isProgressOutput(rawOutput)) {
                      if (lastProgressRef.current.get(part.toolCallId)?.snapshot !== rawOutput) {
                        lastProgressRef.current.set(part.toolCallId, { snapshot: rawOutput, receivedAt: Date.now() });
                      }
                      return <ToolProgress key={i} progress={rawOutput} live={isLive} />;
                    }

                    // Direct image output (string JSON with {type:'image'})
                    const imgData = safeJsonParse(rawOutput);
                    if (isImageOutput(imgData) && !deletedSrcs.has(imgData.src)) {
                      const entry = lastProgressRef.current.get(part.toolCallId);
                      if (entry && entry.finalAt === undefined) entry.finalAt = Date.now();
                      return (
                        <div key={i}>
                          {entry && (
                            <ProgressSummary progress={entry.snapshot} elapsedMs={entry.finalAt! - entry.receivedAt} />
                          )}
                          <MapImageCard image={imgData} onSelect={setSelectedImage} />
                        </div>
                      );
                    }

                    // Sub-agent UIMessage output (mapAgent wraps a ToolLoopAgent)
                    const subAgentImg = extractSubAgentImage(rawOutput);
                    if (subAgentImg && !deletedSrcs.has(subAgentImg.src)) {
                      return <MapImageCard key={i} image={subAgentImg} onSelect={setSelectedImage} />;
                    }

                    // Retry hints are corrective guidance for the model, not user-facing output.
                    if (isRetryHint(rawOutput)) return null;

                    // Encounter map / edit errors: a friendly notice, prefix stripped.
                    if (typeof rawOutput === 'string') {
                      const errorPrefix = MAP_TOOL_ERROR_PREFIXES.find((prefix) => rawOutput.startsWith(prefix));
                      if (errorPrefix) {
                        return <ToolErrorNotice key={i}>{rawOutput.slice(errorPrefix.length)}</ToolErrorNotice>;
                      }
                    }

                    // Any other tool output: a one-line muted chip, friendly text only.
                    return (
                      <div key={i} className="mt-2 text-xs" style={{ color: 'var(--neutral-600)' }}>
                        {TOOL_DISPLAY_TEXT[name] ?? humanizeToolName(name)}
                      </div>
                    );
                  }
                  return null;
                })}
              </div>
            </div>
            );
          })}
          {showThinking && <ThinkingIndicator />}
          <div ref={messagesEndRef} />
        </div>
        <FeedbackButton anchored />
        </div>

        {/* Input */}
        <div
          className="px-4 py-4"
          style={{ background: 'var(--neutral-100)', paddingBottom: 'calc(1rem + env(safe-area-inset-bottom))' }}
        >
          <ChatInputForm
            input={input}
            status={status}
            sessionId={activeSessionId}
            sendDisabled={sessionPending}
            formClassName="w-full max-w-[800px] mx-auto"
            onSubmit={handleSubmit}
            onChange={setInput}
          />
        </div>
      </div>

      {/* Right sidebar */}
      {rightSidebarOpen && (
        <div
          className="fixed inset-0 z-50 flex flex-col md:relative md:inset-auto md:z-auto md:flex-shrink-0 md:w-[35rem] md:border-l md:transition-all"
          style={{ background: 'var(--neutral-100)', borderColor: 'var(--neutral-200)' }}
        >
          {/* Mobile topbar */}
          <div
            className="flex md:hidden items-center justify-between px-4 py-3 border-b"
            style={{ background: 'var(--primary-blue)', borderColor: 'var(--pale-blue)' }}
          >
            <button
              onClick={() => setRightSidebarOpen(false)}
              className="flex items-center gap-2 py-1 text-sm font-medium text-white"
            >
              ← Back to Chat
            </button>
            <span style={{ fontFamily: 'var(--font-cinzel), serif', color: '#fff', fontSize: '0.9rem', fontWeight: 600 }}>
              Collections
            </span>
          </div>

          {/* Desktop header */}
          <div
            className="hidden md:flex items-center justify-between px-4 py-3 border-b"
            style={{ borderColor: 'var(--neutral-200)' }}
          >
            <span
              className="text-sm font-semibold tracking-wide"
              style={{ fontFamily: 'var(--font-cinzel), serif', color: 'var(--neutral-900)' }}
            >
              Collections
            </span>
            <button
              onClick={() => setRightSidebarOpen(false)}
              className="text-xs rounded px-1.5 py-0.5 transition-all"
              style={{ color: 'var(--neutral-600)' }}
              title="Close"
            >
              ✕
            </button>
          </div>
          <div className="flex-1 overflow-y-auto">
            {/* Collections header */}
            <div
              className="flex items-center justify-between px-3 py-2 border-b"
              style={{ borderColor: 'var(--neutral-200)' }}
            >
              <span className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--neutral-600)' }}>
                Collections
              </span>
              <div ref={addMenuRef} className="relative">
                <button
                  onClick={() => setShowAddMenu((v) => !v)}
                  className="flex items-center justify-center w-6 h-6 rounded transition-all"
                  style={{ background: 'var(--neutral-200)', color: 'var(--neutral-600)' }}
                  title="Add collection"
                >
                  +
                </button>
                {showAddMenu && (
                  <div
                    className="absolute right-0 mt-1 rounded shadow-lg z-50 min-w-max"
                    style={{
                      background: 'var(--surface)',
                      border: '1px solid var(--neutral-200)',
                      top: '100%',
                    }}
                  >
                    <button
                      onClick={() => {
                        setShowAddMenu(false);
                        handleAddCollection();
                      }}
                      className="block w-full text-left px-3 py-2 text-xs whitespace-nowrap transition-colors"
                      style={{ color: 'var(--neutral-800)' }}
                      onMouseEnter={(e) =>
                        (e.currentTarget.style.background = 'var(--neutral-100)')
                      }
                      onMouseLeave={(e) =>
                        (e.currentTarget.style.background = 'transparent')
                      }
                    >
                      New Collection
                    </button>
                    {authStatus === 'authenticated' && (
                      <button
                        onClick={handleOpenPicker}
                        className="block w-full text-left px-3 py-2 text-xs whitespace-nowrap transition-colors"
                        style={{ color: 'var(--neutral-800)' }}
                        onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--neutral-100)')}
                        onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                      >
                        Add Existing…
                      </button>
                    )}
                  </div>
                )}
                {showExistingPicker && (
                  <div
                    ref={pickerRef}
                    className="absolute right-0 mt-1 rounded shadow-lg z-50"
                    style={{
                      background: 'var(--surface)',
                      border: '1px solid var(--neutral-200)',
                      top: '100%',
                      width: '220px',
                    }}
                  >
                    <div className="px-3 pt-2 pb-1">
                      <p className="text-xs font-semibold uppercase tracking-wider mb-2" style={{ color: 'var(--neutral-600)' }}>
                        Add Existing Collection
                      </p>
                      <input
                        autoFocus
                        type="text"
                        value={pickerSearch}
                        onChange={(e) => setPickerSearch(e.target.value)}
                        placeholder="Search…"
                        className="w-full text-xs rounded px-2 py-1.5 outline-none"
                        style={{
                          background: 'var(--neutral-100)',
                          border: '1px solid var(--neutral-200)',
                          color: 'var(--neutral-800)',
                        }}
                      />
                    </div>
                    <div className="overflow-y-auto max-h-48 pb-1">
                      {loadingPicker ? (
                        <p className="text-xs px-3 py-2" style={{ color: 'var(--neutral-500)' }}>Loading…</p>
                      ) : allCollections.filter((c) =>
                          c.name.toLowerCase().includes(pickerSearch.toLowerCase())
                        ).length === 0 ? (
                        <p className="text-xs px-3 py-2" style={{ color: 'var(--neutral-500)' }}>
                          {pickerSearch ? 'No matches' : 'No other collections'}
                        </p>
                      ) : (
                        allCollections
                          .filter((c) => c.name.toLowerCase().includes(pickerSearch.toLowerCase()))
                          .map((c) => (
                            <button
                              key={c.id}
                              onClick={() => handleLinkCollection(c.id)}
                              className="block w-full text-left px-3 py-2 transition-colors"
                              onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--neutral-100)')}
                              onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                            >
                              <p className="text-xs font-semibold truncate" style={{ color: 'var(--neutral-900)', fontFamily: 'var(--font-cinzel), serif' }}>
                                {c.name}
                              </p>
                              {(c.terrain || c.setting) && (
                                <div className="flex gap-1 mt-0.5 flex-wrap">
                                  {c.terrain && (
                                    <span className="text-xs rounded px-1.5 py-px" style={{ background: 'var(--neutral-100)', color: 'var(--neutral-600)', border: '1px solid var(--neutral-200)' }}>
                                      {c.terrain}
                                    </span>
                                  )}
                                  {c.setting && (
                                    <span className="text-xs rounded px-1.5 py-px" style={{ background: 'var(--neutral-100)', color: 'var(--neutral-600)', border: '1px solid var(--neutral-200)' }}>
                                      {c.setting}
                                    </span>
                                  )}
                                </div>
                              )}
                            </button>
                          ))
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Collection folders */}
            {collections.length === 0 ? (
              <p className="text-xs text-center mt-6 px-4" style={{ color: 'var(--neutral-600)' }}>
                No collections yet — add one to keep your maps visually consistent
              </p>
            ) : (
              <div className="flex flex-col gap-1 p-2">
                {collections.map((col) => {
                  const isActive = col.id === activeCollectionId;
                  const { folderImages = [], pills = [] } = collectionDataMap.get(col.id) ?? {};
                  return (
                    <CollectionFolder
                      key={col.id}
                      collection={col}
                      isActive={isActive}
                      images={folderImages}
                      pills={pills}
                      locations={locationsByCollection[col.id]}
                      autoEdit={col.id === newlyAddedId}
                      onActivate={handleActivateCollection}
                      onDelete={handleDeleteCollection}
                      onUpdate={handleUpdateCollection}
                      onSelectImage={setSelectedImage}
                      onDeleteImage={handleDeleteImage}
                      onExpand={fetchLocations}
                    />
                  );
                })}
              </div>
            )}

            {/* Uncategorized */}
            {(() => {
              const uncategorized = collectionImages.filter((img) => !img.collectionId);
              if (uncategorized.length === 0) return null;
              return (
                <div className="p-2">
                  <p className="text-xs uppercase tracking-wider px-1 mb-2" style={{ color: 'var(--neutral-600)' }}>
                    Uncategorized
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    {uncategorized.map((img, i) => (
                      <ImageThumbnail
                        key={i}
                        img={img}
                        onSelect={() => setSelectedImage(img)}
                        onDelete={() => handleDeleteImage(img.src)}
                        onDownload={() => downloadImage(img)}
                      />
                    ))}
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {selectedImage && createPortal(
        <ImageModal
          img={selectedImage}
          onClose={() => setSelectedImage(null)}
          onDelete={() => handleDeleteImage(selectedImage.src)}
          onDownload={() => downloadImage(selectedImage)}
        />,
        document.body
      )}

      {campaignPromptOpen && campaigns.length > 0 && createPortal(
        <CampaignPromptModal
          campaigns={campaigns}
          onChoose={(campaignId) => {
            setCampaignPromptOpen(false);
            if (campaignId) {
              // A failed create is already rolled back in handleNewSession, and
              // assignSessionToCampaign handles its own errors
              sessionCreateRef.current
                ?.then((s) => campaignActions.assignSessionToCampaign(s.id, campaignId))
                .catch(() => {});
            }
          }}
          onClose={() => setCampaignPromptOpen(false)}
        />,
        document.body
      )}
    </div>
  );
}
