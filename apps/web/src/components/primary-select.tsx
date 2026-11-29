"use client";

import { Check, ChevronDown, Search } from "lucide-react";
import { Children, isValidElement, useEffect, useId, useRef, useState } from "react";

export type PrimarySelectOption = {
  value: string;
  label: string;
  secondary?: string;
};

type PrimarySelectProps = {
  id?: string;
  value: string;
  options: PrimarySelectOption[];
  placeholder: string;
  ariaLabel?: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  searchable?: boolean;
  searchPlaceholder?: string;
  emptyMessage?: string;
  required?: boolean;
  className?: string;
};

type PrimarySelectCompatProps = {
  id?: string;
  value: string;
  onChange: (event: { target: { value: string } }) => void;
  children: React.ReactNode;
  disabled?: boolean;
  required?: boolean;
  className?: string;
  "aria-label"?: string;
};

/** Migration adapter for legacy option markup; the rendered control stays custom. */
export function PrimarySelectCompat({
  id,
  value,
  onChange,
  children,
  disabled,
  required,
  className,
  "aria-label": ariaLabel,
}: PrimarySelectCompatProps) {
  const options = Children.toArray(children).flatMap((child) => {
    if (!isValidElement<{ value?: string; children?: React.ReactNode }>(child)) return [];
    const optionValue = String(child.props.value ?? "");
    const label = Children.toArray(child.props.children).join("");
    return [{ value: optionValue, label }];
  });
  const placeholder = options.find((option) => option.value === "")?.label ?? "Choose an option";
  return (
      <PrimarySelect
        className={className}
        required={required}
        id={id}
        value={value}
        options={options}
        placeholder={placeholder}
        ariaLabel={ariaLabel}
        disabled={disabled}
        onChange={(nextValue) => onChange({ target: { value: nextValue } })}
      />
  );
}

/** Shared themed combobox for app-owned selects. Never fall back to a native select. */
export function PrimarySelect({
  id,
  value,
  options,
  placeholder,
  ariaLabel,
  onChange,
  disabled = false,
  searchable = false,
  searchPlaceholder,
  emptyMessage = "No options found.",
  required,
  className,
}: PrimarySelectProps) {
  const searchableLabel = ariaLabel ?? "options";
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const listboxId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const selectedIndex = options.findIndex((option) => option.value === value);
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : null;
  const visibleOptions = searchable && query.trim()
    ? options.filter((option) =>
        `${option.label} ${option.secondary ?? ""}`
          .toLowerCase()
          .includes(query.trim().toLowerCase()),
      )
    : options;
  const selectedVisibleIndex = visibleOptions.findIndex(
    (option) => option.value === value,
  );
  const [highlightedIndex, setHighlightedIndex] = useState(
    Math.max(selectedVisibleIndex, 0),
  );

  useEffect(() => {
    setHighlightedIndex(Math.max(selectedVisibleIndex, 0));
  }, [selectedVisibleIndex]);

  useEffect(() => {
    setHighlightedIndex((index) => Math.min(index, Math.max(visibleOptions.length - 1, 0)));
  }, [visibleOptions.length]);

  useEffect(() => {
    if (!open) return;
    const activeOption = optionRefs.current[highlightedIndex];
    activeOption?.scrollIntoView({ block: "nearest" });
  }, [open, highlightedIndex]);

  useEffect(() => {
    if (!open) return;
    const search = rootRef.current?.querySelector<HTMLInputElement>(".model-select-search input");
    if (searchable) search?.focus();
  }, [open, searchable]);

  useEffect(() => {
    if (!open) return;
    function closeOnOutsideClick(event: MouseEvent) {
      if (
        rootRef.current &&
        !rootRef.current.contains(event.target as globalThis.Node)
      ) {
        setOpen(false);
        setQuery("");
      }
    }
    document.addEventListener("mousedown", closeOnOutsideClick);
    return () => document.removeEventListener("mousedown", closeOnOutsideClick);
  }, [open]);

  function closeAndRestoreFocus() {
    setOpen(false);
    setQuery("");
    requestAnimationFrame(() => triggerRef.current?.focus());
  }

  function chooseOption(option?: PrimarySelectOption) {
    if (!option) return;
    onChange(option.value);
    closeAndRestoreFocus();
  }

  function moveHighlight(direction: 1 | -1) {
    if (visibleOptions.length === 0) return;
    setHighlightedIndex(
      (index) => (index + direction + visibleOptions.length) % visibleOptions.length,
    );
  }

  function setHighlightToEdge(edge: "first" | "last") {
    if (!visibleOptions.length) return;
    setHighlightedIndex(edge === "first" ? 0 : visibleOptions.length - 1);
  }

  function handleTriggerKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
    if (disabled || options.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        setHighlightedIndex(Math.max(selectedVisibleIndex, 0));
        setOpen(true);
        return;
      }
      moveHighlight(event.key === "ArrowDown" ? 1 : -1);
    } else if ((event.key === "Enter" || event.key === " ") && open) {
      event.preventDefault();
      chooseOption(visibleOptions[highlightedIndex]);
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      closeAndRestoreFocus();
    } else if (open && event.key === "Home") {
      event.preventDefault();
      setHighlightToEdge("first");
    } else if (open && event.key === "End") {
      event.preventDefault();
      setHighlightToEdge("last");
    }
  }

  function handleSearchKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveHighlight(1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      moveHighlight(-1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      chooseOption(visibleOptions[highlightedIndex]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      closeAndRestoreFocus();
    } else if (event.key === "Home") {
      event.preventDefault();
      setHighlightToEdge("first");
    } else if (event.key === "End") {
      event.preventDefault();
      setHighlightToEdge("last");
    }
  }

  return (
    <div
      className={`model-select primary-select ${className ?? ""}`}
      ref={rootRef}
      onBlur={(event) => {
        if (!rootRef.current?.contains(event.relatedTarget as Node | null)) {
          setOpen(false);
          setQuery("");
        }
      }}
    >
      <button
        ref={triggerRef}
        id={id}
        className="model-select-trigger"
        type="button"
        role="combobox"
        aria-label={ariaLabel || undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-activedescendant={
          open && !searchable && visibleOptions[highlightedIndex]
            ? `${listboxId}-option-${visibleOptions[highlightedIndex].value}`
            : undefined
        }
        disabled={disabled || options.length === 0}
        aria-required={required || undefined}
        onClick={() => {
          setOpen((current) => !current);
          if (open) setQuery("");
        }}
        onKeyDown={handleTriggerKeyDown}
      >
        <span
          className={
            selectedOption ? "model-select-value" : "model-select-placeholder"
          }
        >
          {selectedOption?.label || placeholder}
        </span>
        <ChevronDown
          className={open ? "model-select-chevron open" : "model-select-chevron"}
          size={17}
          aria-hidden="true"
        />
      </button>
      {open ? (
        <div
          className="model-select-menu"
          id={listboxId}
          role="listbox"
          aria-label={searchableLabel}
        >
          {searchable ? (
            <label className="model-select-search">
              <Search size={15} aria-hidden="true" />
              <span className="sr-only">Search {searchableLabel.toLowerCase()}</span>
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={handleSearchKeyDown}
                placeholder={searchPlaceholder ?? `Search ${searchableLabel.toLowerCase()}…`}
                autoComplete="off"
                aria-activedescendant={
                  visibleOptions[highlightedIndex]
                    ? `${listboxId}-option-${visibleOptions[highlightedIndex].value}`
                    : undefined
                }
              />
            </label>
          ) : null}
          {visibleOptions.length > 0 ? (
            visibleOptions.map((option, index) => (
              <button
                className={
                  index === highlightedIndex
                    ? "model-select-option highlighted"
                    : "model-select-option"
                }
                key={option.value}
                type="button"
                role="option"
                id={`${listboxId}-option-${option.value}`}
                aria-selected={option.value === value}
                tabIndex={-1}
                ref={(element) => { optionRefs.current[index] = element; }}
                onMouseEnter={() => setHighlightedIndex(index)}
                onClick={() => chooseOption(option)}
              >
                <span>
                  <strong>{option.label}</strong>
                  {option.secondary ? <small>{option.secondary}</small> : null}
                </span>
                {option.value === value ? (
                  <Check size={16} aria-hidden="true" />
                ) : null}
              </button>
            ))
          ) : (
            <div className="model-select-empty">{emptyMessage}</div>
          )}
        </div>
      ) : null}
    </div>
  );
}
