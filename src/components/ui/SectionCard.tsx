import React from 'react';

interface SectionCardProps {
  children: React.ReactNode;
  className?: string;
  id?: string;
}

/**
 * Standard light-theme surface container shared across Dashboard widgets,
 * Property Discovery panels, and future comprehensive Property Profile sections.
 */
export function SectionCard({ children, className = '', id }: SectionCardProps) {
  return (
    <section
      id={id}
      className={`bg-white border border-slate-200 rounded-xl shadow-[0_1px_2px_rgba(15,23,42,0.04)] overflow-hidden ${className}`}
    >
      {children}
    </section>
  );
}

interface SectionCardHeaderProps {
  title: string;
  subtitle?: string;
  badge?: React.ReactNode;
  action?: React.ReactNode;
  icon?: React.ReactNode;
  headingAs?: 'h2' | 'h3';
}

export function SectionCardHeader({
  title,
  subtitle,
  badge,
  action,
  icon,
  headingAs = 'h2',
}: SectionCardHeaderProps) {
  const HeadingTag = headingAs;
  return (
    <div className="px-5 py-4 border-b border-slate-200/90 flex flex-wrap items-start sm:items-center justify-between gap-3">
      <div className="space-y-0.5 min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          {icon && (
            <span className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-slate-100 text-brand-navy shrink-0">
              {icon}
            </span>
          )}
          <HeadingTag className="text-base font-semibold text-slate-900 tracking-tight">
            {title}
          </HeadingTag>
          {badge}
        </div>
        {subtitle && (
          <p className="text-xs text-slate-600 leading-relaxed">{subtitle}</p>
        )}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}
