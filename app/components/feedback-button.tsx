'use client';
import { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { usePathname } from 'next/navigation';
import { showFixedFeedbackButton } from '../lib/feedback';

// Loaded on the first click only, so pages that never open the form pay nothing for it.
const FeedbackModal = dynamic(() => import('./feedback-modal'), { ssr: false });

export default function FeedbackButton({ anchored = false }: { anchored?: boolean }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  // Start hidden to avoid a flash inside iframes (the chat's wiki modal).
  const [embedded, setEmbedded] = useState(true);

  useEffect(() => {
    try {
      setEmbedded(window.self !== window.top);
    } catch {
      setEmbedded(true);
    }
  }, []);

  if (embedded) return null;
  if (!anchored && !showFixedFeedbackButton(pathname)) return null;

  const placement = anchored
    ? 'absolute z-10 right-4 bottom-4'
    : 'fixed z-40 right-5 bottom-[calc(20px+env(safe-area-inset-bottom))]';

  return (
    <>
      <button
        type="button"
        aria-label="Send feedback"
        onClick={() => setOpen(true)}
        className={`${placement} print:hidden flex items-center justify-center gap-2 rounded-full text-sm font-medium cursor-pointer w-11 h-11 md:w-auto md:h-auto md:px-4 md:py-2.5 hover:bg-[var(--neutral-100)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary-blue)]`}
        style={{
          background: '#fff',
          border: '1px solid var(--neutral-300)',
          color: 'var(--neutral-700)',
          fontFamily: 'var(--font-roboto), sans-serif',
          boxShadow: '0 4px 14px rgba(15, 23, 42, 0.12)',
        }}
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          style={{ color: 'var(--primary-blue)' }}
        >
          <path
            d="M21 11.5a8.5 8.5 0 0 1-12.4 7.55L3 20.5l1.45-5.2A8.5 8.5 0 1 1 21 11.5Z"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
        </svg>
        <span className="hidden md:inline">Feedback</span>
      </button>
      {open && <FeedbackModal onClose={() => setOpen(false)} />}
    </>
  );
}
