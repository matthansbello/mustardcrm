'use client';

import React, { useState } from 'react';
import { Loader2, Mail } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { connectGoogle, googleApi, isNotConnected } from '@/lib/workspace/client/googleApi';
import { toast } from '@/lib/workspace/client/toast';

interface Props {
  pageId: string;
  /** Default subject. */
  title?: string;
  className?: string;
  /** Render as a menu row instead of a button. */
  variant?: 'button' | 'menu';
}

const splitEmails = (s: string) =>
  s
    .split(/[,;\s]+/)
    .map((e) => e.trim())
    .filter(Boolean);

/** "Send as email": a page or row, from the member's own Gmail (gmail.send). */
export function SendAsEmailButton({ pageId, title = '', className = '', variant = 'button' }: Props) {
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState('');
  const [cc, setCc] = useState('');
  const [subject, setSubject] = useState(title);
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [needsConnect, setNeedsConnect] = useState(false);

  const send = async () => {
    setSending(true);
    try {
      await googleApi.sendEmail({ pageId, to: splitEmails(to), cc: splitEmails(cc), subject: subject.trim() || undefined, message: message.trim() || undefined });
      toast.success('Email sent from your Gmail.');
      setOpen(false);
      setTo('');
      setCc('');
      setMessage('');
    } catch (err) {
      if (isNotConnected(err)) setNeedsConnect(true);
      else toast.error(err);
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      <button
        type="button"
        className={variant === 'menu' ? `flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[13px] text-fg hover:bg-surface-2 ${className}` : `btn btn-secondary btn-sm ${className}`}
        onClick={() => {
          setSubject((s) => s || title);
          setOpen(true);
        }}
      >
        <Mail className="h-3.5 w-3.5" /> Send as email
      </button>
      <Modal
        isOpen={open}
        onClose={() => setOpen(false)}
        title="Send as email"
        description="Sent from your own Gmail account. Recipients get the page’s content; the link back needs workspace access."
        locked={sending}
        size="md"
        footer={
          needsConnect ? (
            <button type="button" className="btn btn-primary" onClick={() => void connectGoogle('gmail').catch((e) => toast.error(e))}>
              Connect Gmail
            </button>
          ) : (
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setOpen(false)}>
                Cancel
              </button>
              <button type="button" className="btn btn-primary" disabled={sending || !splitEmails(to).length} onClick={() => void send()}>
                {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Send'}
              </button>
            </>
          )
        }
      >
        {needsConnect ? (
          <p className="text-sm text-fg-muted">Connect Gmail to send from your account. The app only gets permission to send, never to read your mail.</p>
        ) : (
          <>
            <label className="label" htmlFor="mail-to">To</label>
            <input id="mail-to" className="input" value={to} onChange={(e) => setTo(e.target.value)} placeholder="name@company.com, …" autoComplete="email" />
            <label className="label mt-3" htmlFor="mail-cc">Cc</label>
            <input id="mail-cc" className="input" value={cc} onChange={(e) => setCc(e.target.value)} placeholder="Optional" />
            <label className="label mt-3" htmlFor="mail-subject">Subject</label>
            <input id="mail-subject" className="input" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={300} />
            <label className="label mt-3" htmlFor="mail-message">Message</label>
            <textarea id="mail-message" className="input min-h-[80px]" value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Optional note above the page" maxLength={5000} />
          </>
        )}
      </Modal>
    </>
  );
}
