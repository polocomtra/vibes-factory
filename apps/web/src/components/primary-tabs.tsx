"use client";

import { useRef, type ReactNode } from "react";

export type PrimaryTabItem = {
  value: string;
  label: ReactNode;
  ariaLabel?: string;
  className?: string;
  disabled?: boolean;
};

type PrimaryTabsProps = {
  id: string;
  label: string;
  value: string;
  items: PrimaryTabItem[];
  onChange: (value: string) => void;
  className?: string;
  orientation?: "horizontal" | "vertical";
};

/** Shared roving-focus tab list for compact, associated content panels. */
export function PrimaryTabs({
  id,
  label,
  value,
  items,
  onChange,
  className,
  orientation = "horizontal",
}: PrimaryTabsProps) {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  function handleKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    const forward = orientation === "horizontal" ? "ArrowRight" : "ArrowDown";
    const backward = orientation === "horizontal" ? "ArrowLeft" : "ArrowUp";
    let nextIndex: number | null = null;
    if (event.key === forward) nextIndex = (index + 1) % items.length;
    else if (event.key === backward) nextIndex = (index - 1 + items.length) % items.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = items.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const step = nextIndex > index ? 1 : -1;
    while (items[nextIndex]?.disabled && nextIndex !== index) {
      nextIndex = (nextIndex + step + items.length) % items.length;
    }
    const target = items[nextIndex];
    if (!target || target.disabled) return;
    onChange(target.value);
    tabRefs.current[nextIndex]?.focus();
  }

  return (
    <div
      className={className}
      role="tablist"
      aria-label={label}
      aria-orientation={orientation}
    >
      {items.map((item, index) => (
        <button
          ref={(element) => { tabRefs.current[index] = element; }}
          id={`${id}-tab-${item.value}`}
          key={item.value}
          type="button"
          className={item.className}
          role="tab"
          aria-label={item.ariaLabel}
          aria-selected={item.value === value}
          aria-controls={`${id}-panel-${item.value}`}
          tabIndex={item.value === value ? 0 : -1}
          disabled={item.disabled}
          onClick={() => onChange(item.value)}
          onKeyDown={(event) => handleKeyDown(event, index)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
