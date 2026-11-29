"use client";

import {
  useId,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type ReactNode,
} from "react";

import { Dialog } from "./dialog";

type ButtonVariant = "primary" | "secondary" | "tertiary" | "danger";

export function PrimaryButton({
  variant = "secondary",
  loading = false,
  className,
  disabled,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  loading?: boolean;
}) {
  return (
    <button
      {...props}
      className={`button ${variant}-button ${className ?? ""}`.trim()}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
    >
      {children}
    </button>
  );
}

export function PrimaryIconButton({
  label,
  variant,
  className,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string;
  variant?: "default" | "danger";
}) {
  return (
    <button
      {...props}
      className={`icon-button ${variant === "danger" ? "danger-icon" : ""} ${className ?? ""}`.trim()}
      aria-label={label}
      title={props.title ?? label}
    >
      {children}
    </button>
  );
}

export function Badge({
  tone = "neutral",
  className,
  children,
  ...props
}: HTMLAttributes<HTMLSpanElement> & { tone?: "neutral" | "brand" | "success" | "warning" | "error" | "info" }) {
  return <span {...props} className={`badge badge-${tone} ${className ?? ""}`.trim()}>{children}</span>;
}

export function StatusBadge({
  tone = "muted",
  className,
  children,
  ...props
}: HTMLAttributes<HTMLSpanElement> & { tone?: "success" | "warning" | "error" | "info" | "muted" }) {
  return <span {...props} className={`status-badge ${tone} ${className ?? ""}`.trim()}><span aria-hidden="true" />{children}</span>;
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  className,
}: {
  eyebrow?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <header className={`page-header ${className ?? ""}`.trim()}>
      <div>
        {eyebrow ? <p className="eyebrow">{eyebrow}</p> : null}
        <h1>{title}</h1>
        {description ? <p className="page-description">{description}</p> : null}
      </div>
      {actions ? <div className="page-header-actions">{actions}</div> : null}
    </header>
  );
}

export function ResourceCard({
  className,
  children,
  ...props
}: HTMLAttributes<HTMLElement>) {
  return (
    <article {...props} className={`resource-card ${className ?? ""}`.trim()}>
      {children}
    </article>
  );
}

export function EmptyState({
  icon,
  title,
  children,
  action,
  className,
}: {
  icon?: ReactNode;
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <section className={`panel empty-state ${className ?? ""}`.trim()}>
      {icon ? <span className="empty-state-icon" aria-hidden="true">{icon}</span> : null}
      <h2>{title}</h2>
      {children ? <p className="panel-copy">{children}</p> : null}
      {action ? <div className="empty-state-action">{action}</div> : null}
    </section>
  );
}

export function Skeleton({
  className,
  ...props
}: HTMLAttributes<HTMLSpanElement>) {
  return <span {...props} className={`ui-skeleton ${className ?? ""}`.trim()} aria-hidden="true" />;
}

export function CodeBlock({
  children,
  className,
  label = "Scrollable code or payload",
}: {
  children: ReactNode;
  className?: string;
  label?: string;
}) {
  return <pre className={className} tabIndex={0} aria-label={label}>{children}</pre>;
}

export function Tooltip({ content, children }: { content: string; children: ReactNode }) {
  const id = useId();
  return <span className="ui-tooltip"><span aria-describedby={id}>{children}</span><span id={id} className="ui-tooltip-content" role="tooltip">{content}</span></span>;
}

export function Drawer({
  open,
  onClose,
  labelledBy,
  children,
  dismissDisabled,
  className,
  closeOnBackdrop = false,
}: {
  open: boolean;
  onClose: () => void;
  labelledBy: string;
  children: ReactNode;
  dismissDisabled?: boolean;
  className?: string;
  closeOnBackdrop?: boolean;
}) {
  return <Dialog open={open} onClose={onClose} labelledBy={labelledBy} dismissDisabled={dismissDisabled} closeOnBackdrop={closeOnBackdrop} className={`vf-drawer ${className ?? ""}`.trim()}>{children}</Dialog>;
}
