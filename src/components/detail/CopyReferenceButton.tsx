'use client';

import React, { useState } from 'react';
import { Copy, Check } from 'lucide-react';

interface CopyReferenceButtonProps {
  reference: string;
  label?: string;
}

export function CopyReferenceButton({
  reference,
  label = 'Copy Reference',
}: CopyReferenceButtonProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(reference);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API unavailable in restricted contexts; fail quietly
    }
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      aria-label={
        copied
          ? `Copied recorded instrument reference ${reference}`
          : `Copy recorded instrument reference ${reference}`
      }
      title={copied ? 'Copied!' : label}
      className="inline-flex items-center gap-1.5 font-mono text-xs bg-slate-100 hover:bg-slate-200/80 text-slate-900 px-2.5 py-1 rounded-md border border-slate-300 font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1"
    >
      <span>{reference}</span>
      {copied ? (
        <Check className="w-3.5 h-3.5 text-emerald-700 shrink-0" aria-hidden="true" />
      ) : (
        <Copy className="w-3 h-3 text-slate-500 shrink-0" aria-hidden="true" />
      )}
    </button>
  );
}
