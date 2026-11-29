"use client";

import { LoaderCircle, MoreHorizontal, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { PrimaryButton } from "./primary-ui";

type DeleteActionProps = {
    label: string;
    confirming: boolean;
    busy: boolean;
    onRequest: () => void;
    onCancel: () => void;
    onConfirm: () => void;
};

export function DeleteAction({
    label,
    confirming,
    busy,
    onRequest,
    onCancel,
    onConfirm,
}: DeleteActionProps) {
    const [menuOpen, setMenuOpen] = useState(false);
    const rootRef = useRef<HTMLDivElement>(null);
    const triggerRef = useRef<HTMLButtonElement>(null);
    const deleteRef = useRef<HTMLButtonElement>(null);

    useEffect(() => {
        if (!menuOpen) return;
        const closeOnOutsidePress = (event: PointerEvent) => {
            if (!rootRef.current?.contains(event.target as Node)) setMenuOpen(false);
        };
        const closeOnEscape = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            setMenuOpen(false);
            triggerRef.current?.focus();
        };
        document.addEventListener("pointerdown", closeOnOutsidePress);
        document.addEventListener("keydown", closeOnEscape);
        requestAnimationFrame(() => deleteRef.current?.focus());
        return () => {
            document.removeEventListener("pointerdown", closeOnOutsidePress);
            document.removeEventListener("keydown", closeOnEscape);
        };
    }, [menuOpen]);

    if (confirming) {
        return (
            <div className="resource-delete-confirm" role="group" aria-label={`Confirm delete ${label}`}>
                <span className="resource-delete-prompt">Delete?</span>
                <button className="text-button" type="button" onClick={onCancel} disabled={busy}>
                    Cancel
                </button>
                <PrimaryButton variant="danger" type="button" onClick={onConfirm} disabled={busy}>
                    {busy ? <LoaderCircle className="spin" size={13} aria-hidden="true" /> : null}
                    {busy ? "Deleting…" : "Delete"}
                </PrimaryButton>
            </div>
        );
    }

    return (
        <div className="resource-overflow-menu" ref={rootRef}>
            <button
                ref={triggerRef}
                className="icon-button resource-overflow-trigger"
                type="button"
                aria-label={`More actions for ${label}`}
                title={`More actions for ${label}`}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((open) => !open)}
            >
                <MoreHorizontal size={16} aria-hidden="true" />
            </button>
            {menuOpen ? (
                <div className="resource-overflow-popover" role="menu" aria-label={`${label} actions`}>
                    <button
                        ref={deleteRef}
                        className="resource-overflow-danger"
                        type="button"
                        role="menuitem"
                        onClick={() => {
                            setMenuOpen(false);
                            onRequest();
                        }}
                    >
                        <Trash2 size={14} aria-hidden="true" /> Delete
                    </button>
                </div>
            ) : null}
        </div>
    );
}
