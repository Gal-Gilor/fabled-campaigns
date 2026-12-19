'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

interface FeedbackRowActionsProps {
  id: string;
  status: string;
  email: string | null;
}

const buttonClass =
  'min-h-[44px] rounded-md px-4 text-sm font-medium transition-opacity hover:opacity-75 disabled:opacity-50';
const buttonStyle = {
  border: '1px solid var(--neutral-300)',
  color: 'var(--neutral-700)',
  background: 'white',
};

export default function FeedbackRowActions({ id, status, email }: FeedbackRowActionsProps) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  async function copyEmail() {
    if (!email) return;
    try {
      await navigator.clipboard.writeText(email);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('Could not copy the email.');
    }
  }

  async function updateStatus(next: 'read' | 'archived') {
    setPending(true);
    setError(null);
    try {
      const res = await fetch(`/api/feedback/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: next }),
      });
      if (!res.ok) {
        setError('Could not update this message. Try again.');
        return;
      }
      router.refresh();
    } catch {
      setError('Could not update this message. Try again.');
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      {email && (
        <button type="button" className={buttonClass} style={buttonStyle} onClick={copyEmail}>
          {copied ? 'Copied' : 'Copy'}
        </button>
      )}
      {status !== 'read' && (
        <button
          type="button"
          className={buttonClass}
          style={buttonStyle}
          disabled={pending}
          onClick={() => updateStatus('read')}
        >
          Mark read
        </button>
      )}
      {status !== 'archived' && (
        <button
          type="button"
          className={buttonClass}
          style={buttonStyle}
          disabled={pending}
          onClick={() => updateStatus('archived')}
        >
          Archive
        </button>
      )}
      {error && (
        <p role="alert" className="text-xs" style={{ color: '#b91c1c' }}>
          {error}
        </p>
      )}
    </div>
  );
}
