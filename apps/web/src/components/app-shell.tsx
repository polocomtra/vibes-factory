"use client";

import Image from "next/image";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { LucideIcon } from "lucide-react";
import {
    Activity,
    Bot,
    Boxes,
    BrainCircuit,
    Cloud,
    ShieldCheck,
    ChevronDown,
    CircleHelp,
    Code2,
    GitBranch,
    FlaskConical,
    LayoutDashboard,
    KeyRound,
    LogOut,
    Menu,
    Moon,
    Network,
    PanelLeftClose,
    PanelLeftOpen,
    Radio,
    Settings,
    Sun,
    X,
    Zap,
} from "lucide-react";

import { apiFetch } from "../lib/api";
import { supabase } from "../lib/supabase";
import { Drawer } from "./primary-ui";
import { RouteFeatureHelp } from "./feature-help";

export type ThemePreference = "system" | "dark" | "light";

const ShellMountedContext = createContext(false);
const MonitoringWorkspaceContext = createContext<string | null>(null);
const WorkspaceRoleContext = createContext<WorkspaceSummary["role"] | null>(null);
export type WorkspaceLoadStatus = "loading" | "ready" | "error";
const WorkspaceStatusContext = createContext<WorkspaceLoadStatus>("loading");
const SelectedWorkspaceContext = createContext<WorkspaceSummary | null>(null);

export function useSelectedWorkspaceId() {
    return useContext(MonitoringWorkspaceContext);
}

export function useSelectedWorkspaceRole() {
    return useContext(WorkspaceRoleContext);
}

export function useWorkspaceLoadStatus() {
    return useContext(WorkspaceStatusContext);
}

export function useSelectedWorkspace() {
    return useContext(SelectedWorkspaceContext);
}

type WorkspaceSummary = {
    id: string;
    name: string;
    slug: string;
    role: "OWNER" | "MEMBER";
};

type NavItem = {
    label: string;
    icon: LucideIcon;
    group?: string;
    href: string;
};

const navItems: NavItem[] = [
    { label: "Dashboard", icon: LayoutDashboard, href: "/" },
    { label: "Agents", icon: Bot, group: "Build", href: "/agents" },
    { label: "Playground", icon: Code2, group: "Build", href: "/playground" },
    { label: "Workflows", icon: GitBranch, group: "Build", href: "/workflows" },
    { label: "Tools", icon: Zap, group: "Build", href: "/tools" },
    { label: "Knowledge", icon: Boxes, group: "Build", href: "/knowledge" },
    { label: "Memory", icon: BrainCircuit, group: "Build", href: "/memory" },
    { label: "MCP Servers", icon: Network, group: "Platform", href: "/mcp-servers" },
    { label: "Guardrails", icon: ShieldCheck, group: "Platform", href: "/guardrails" },
    { label: "Deployments", icon: Cloud, group: "Operate", href: "/deployments" },
    { label: "Approvals", icon: ShieldCheck, group: "Operate", href: "/approvals" },
    { label: "Traces", icon: Radio, group: "Operate", href: "/traces" },
    { label: "Monitoring", icon: Activity, group: "Operate", href: "/monitoring" },
    { label: "Evaluations", icon: FlaskConical, group: "Evaluate", href: "/evaluations" },
    { label: "Model connections", icon: KeyRound, group: "System", href: "/settings/model-connections" },
    { label: "Settings", icon: Settings, group: "System", href: "/settings" },
];

export function useTheme() {
    const [preference, setPreference] = useState<ThemePreference>("dark");
    const [resolvedTheme, setResolvedTheme] = useState<"dark" | "light">(
        "dark",
    );

    useEffect(() => {
        const stored = window.localStorage.getItem("vf-theme") as ThemePreference | null;
        const initialPreference = stored === "light" || stored === "system" ? stored : "dark";
        setPreference(initialPreference);
        const media = window.matchMedia("(prefers-color-scheme: light)");
        const syncTheme = () => {
            const saved = window.localStorage.getItem("vf-theme") as ThemePreference | null;
            const nextPreference = saved === "light" || saved === "system" ? saved : "dark";
            const nextTheme =
                nextPreference === "system"
                    ? media.matches
                        ? "light"
                        : "dark"
                    : nextPreference;
            setResolvedTheme(nextTheme);
            document.documentElement.dataset.theme = nextTheme;
        };

        syncTheme();
        media.addEventListener("change", syncTheme);
        return () => media.removeEventListener("change", syncTheme);
    }, []);

    const updatePreference = (nextPreference: ThemePreference) => {
        setPreference(nextPreference);
        window.localStorage.setItem("vf-theme", nextPreference);
        const nextTheme =
            nextPreference === "system"
                ? window.matchMedia("(prefers-color-scheme: light)").matches
                    ? "light"
                    : "dark"
                : nextPreference;
        setResolvedTheme(nextTheme);
        document.documentElement.dataset.theme = nextTheme;
    };

    return { preference, resolvedTheme, updatePreference };
}

function BrandLockup({ collapsed = false }: { collapsed?: boolean }) {
    return (
        <div
            className={
                collapsed
                    ? "brand-lockup brand-lockup-collapsed"
                    : "brand-lockup"
            }
        >
            <div className="brand-image-frame">
                <Image
                    src="/assets/images/VibesFactory-logo.png"
                    alt="VibesFactory"
                    fill
                    priority
                    sizes="190px"
                    className="brand-logo"
                />
            </div>
        </div>
    );
}

function ThemeMenu({
    preference,
    resolvedTheme,
    onChange,
}: {
    preference: ThemePreference;
    resolvedTheme: "dark" | "light";
    onChange: (theme: ThemePreference) => void;
}) {
    const [open, setOpen] = useState(false);
    const themeIcon = resolvedTheme === "dark" ? Moon : Sun;
    const ThemeIcon = themeIcon;

    return (
        <div className="theme-menu">
            <button
                className="icon-button"
                type="button"
                aria-label="Change appearance"
                aria-expanded={open}
                onClick={() => setOpen((current) => !current)}
            >
                <ThemeIcon aria-hidden="true" size={17} />
            </button>
            {open ? (
                <div
                    className="theme-popover"
                    role="menu"
                    aria-label="Appearance"
                >
                    <div className="popover-heading">Appearance</div>
                    {(["system", "dark", "light"] as ThemePreference[]).map(
                        (theme) => (
                            <button
                                className={
                                    preference === theme
                                        ? "theme-option selected"
                                        : "theme-option"
                                }
                                key={theme}
                                type="button"
                                role="menuitemradio"
                                aria-checked={preference === theme}
                                onClick={() => {
                                    onChange(theme);
                                    setOpen(false);
                                }}
                            >
                                {theme === "system" ? (
                                    <CircleHelp size={15} aria-hidden="true" />
                                ) : null}
                                {theme === "dark" ? (
                                    <Moon size={15} aria-hidden="true" />
                                ) : null}
                                {theme === "light" ? (
                                    <Sun size={15} aria-hidden="true" />
                                ) : null}
                                <span>
                                    {theme[0].toUpperCase() + theme.slice(1)}
                                </span>
                                {preference === theme ? (
                                    <span
                                        className="theme-check"
                                        aria-hidden="true"
                                    >
                                        ✓
                                    </span>
                                ) : null}
                            </button>
                        ),
                    )}
                </div>
            ) : null}
        </div>
    );
}

function WorkspaceSwitcher({
    workspaces,
    selectedWorkspaceId,
    onChange,
}: {
    workspaces: WorkspaceSummary[];
    selectedWorkspaceId: string | null;
    onChange: (workspaceId: string) => void;
}) {
    const [open, setOpen] = useState(false);
    const rootRef = useRef<HTMLDivElement>(null);
    const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
    const selectedWorkspace = workspaces.find(
        (workspace) => workspace.id === selectedWorkspaceId,
    );
    const selectedIndex = selectedWorkspace
        ? workspaces.indexOf(selectedWorkspace)
        : 0;

    useEffect(() => {
        if (!open) return;
        const handlePointerDown = (event: MouseEvent) => {
            if (!rootRef.current?.contains(event.target as Node))
                setOpen(false);
        };
        const handleEscape = (event: KeyboardEvent) => {
            if (event.key === "Escape") setOpen(false);
        };
        document.addEventListener("mousedown", handlePointerDown);
        document.addEventListener("keydown", handleEscape);
        requestAnimationFrame(() => optionRefs.current[selectedIndex]?.focus());
        return () => {
            document.removeEventListener("mousedown", handlePointerDown);
            document.removeEventListener("keydown", handleEscape);
        };
    }, [open, selectedIndex]);

    function focusOption(index: number) {
        if (workspaces.length === 0) return;
        const nextIndex = (index + workspaces.length) % workspaces.length;
        optionRefs.current[nextIndex]?.focus();
    }

    return (
        <div className="workspace-switcher" ref={rootRef}>
            <button
                className="workspace-trigger"
                type="button"
                aria-haspopup="listbox"
                aria-expanded={open}
                onClick={() => setOpen((current) => !current)}
                onKeyDown={(event) => {
                    if (
                        event.key === "ArrowDown" ||
                        event.key === "Enter" ||
                        event.key === " "
                    ) {
                        event.preventDefault();
                        setOpen(true);
                    }
                }}
            >
                <span className="workspace-avatar" aria-hidden="true">
                    {selectedWorkspace?.name.slice(0, 1).toUpperCase() || "A"}
                </span>
                <span className="workspace-trigger-copy">
                    <strong>
                        {selectedWorkspace?.name || "Select workspace"}
                    </strong>
                    <span>
                        {selectedWorkspace
                            ? `${selectedWorkspace.role === "OWNER" ? "Owner" : "Member"} workspace`
                            : "No workspace yet"}
                    </span>
                </span>
                <ChevronDown
                    className="workspace-chevron"
                    size={16}
                    aria-hidden="true"
                />
            </button>
            {open ? (
                <div
                    className="workspace-menu"
                    role="listbox"
                    aria-label="Workspaces"
                >
                    {workspaces.length === 0 ? (
                        <div className="workspace-empty">
                            No workspaces yet. Open Settings to create one.
                        </div>
                    ) : null}
                    {workspaces.map((workspace, index) => (
                        <button
                            className={
                                workspace.id === selectedWorkspaceId
                                    ? "workspace-option selected"
                                    : "workspace-option"
                            }
                            key={workspace.id}
                            type="button"
                            role="option"
                            aria-selected={workspace.id === selectedWorkspaceId}
                            ref={(element) => {
                                optionRefs.current[index] = element;
                            }}
                            onClick={() => {
                                onChange(workspace.id);
                                setOpen(false);
                            }}
                            onKeyDown={(event) => {
                                if (event.key === "ArrowDown") {
                                    event.preventDefault();
                                    focusOption(index + 1);
                                }
                                if (event.key === "ArrowUp") {
                                    event.preventDefault();
                                    focusOption(index - 1);
                                }
                                if (event.key === "Home") {
                                    event.preventDefault();
                                    focusOption(0);
                                }
                                if (event.key === "End") {
                                    event.preventDefault();
                                    focusOption(workspaces.length - 1);
                                }
                                if (event.key === "Escape") setOpen(false);
                            }}
                        >
                            <span
                                className="workspace-option-avatar"
                                aria-hidden="true"
                            >
                                {workspace.name.slice(0, 1).toUpperCase()}
                            </span>
                            <span className="workspace-option-copy">
                                <strong>{workspace.name}</strong>
                                <small>
                                    {workspace.role === "OWNER"
                                        ? "Owner"
                                        : "Member"}
                                </small>
                            </span>
                            {workspace.id === selectedWorkspaceId ? (
                                <span
                                    className="workspace-option-check"
                                    aria-hidden="true"
                                >
                                    ✓
                                </span>
                            ) : null}
                        </button>
                    ))}
                </div>
            ) : null}
        </div>
    );
}

function SidebarPanel({
    collapsed,
    mobileOpen,
    activeItem,
    className = "",
    inert = false,
    workspaces,
    selectedWorkspaceId,
    onWorkspaceChange,
    onNavigate,
    onCollapse,
    onClose,
    onLogout,
}: {
    collapsed: boolean;
    mobileOpen: boolean;
    activeItem: string;
    className?: string;
    inert?: boolean;
    workspaces: WorkspaceSummary[];
    selectedWorkspaceId: string | null;
    onWorkspaceChange: (workspaceId: string) => void;
    onNavigate: (href: string) => void;
    onCollapse: () => void;
    onClose: () => void;
    onLogout: () => void;
}) {
    const pathname = usePathname();
    const groups = ["Build", "Platform", "Operate", "Evaluate", "System"];
    const activeGroup = navItems.find((item) => item.href === pathname || pathname.startsWith(`${item.href}/`))?.group;
    const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(
        () => Object.fromEntries(groups.map((group) => [group, group === activeGroup])),
    );
    useEffect(() => {
        if (activeGroup) setExpandedGroups((current) => ({ ...current, [activeGroup]: true }));
    }, [activeGroup]);
    const renderItem = (item: NavItem) => {
        const Icon = item.icon;
        return <a href={item.href} className={activeItem === item.label ? "nav-item active" : "nav-item"} aria-current={activeItem === item.label ? "page" : undefined} title={collapsed ? item.label : undefined} onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            onNavigate(item.href);
        }}><Icon size={17} strokeWidth={1.8} aria-hidden="true" /><span>{item.label}</span></a>;
    };
    return (
        <aside className={`sidebar ${collapsed ? "collapsed" : ""} ${className}`.trim()} data-mobile-open={mobileOpen ? "true" : undefined} inert={inert ? true : undefined}>
            <div className="sidebar-topline">
                <BrandLockup collapsed={collapsed} />
                <button className="sidebar-close mobile-only icon-button" type="button" aria-label="Close navigation" onClick={onClose}>
                    <X size={18} aria-hidden="true" />
                </button>
            </div>
            <WorkspaceSwitcher workspaces={workspaces} selectedWorkspaceId={selectedWorkspaceId} onChange={onWorkspaceChange} />
            <nav className="sidebar-nav" aria-label="Primary navigation">
                <div className="nav-entry">{renderItem(navItems[0])}</div>
                {groups.filter((group) => group !== "System").map((group) => {
                    const items = navItems.filter((item) => item.group === group);
                    const expanded = collapsed || expandedGroups[group];
                    return <section className="nav-group" key={group} aria-label={`${group} navigation`}>
                        <button className="nav-group-toggle" type="button" aria-label={`${group} navigation group`} title={collapsed ? group : undefined} disabled={collapsed} aria-expanded={expanded} onClick={() => setExpandedGroups((current) => ({ ...current, [group]: !current[group] }))}>
                            <span>{collapsed ? group.slice(0, 1) : group}</span>{!collapsed ? <ChevronDown size={14} aria-hidden="true" /> : null}
                        </button>
                        {expanded ? items.map((item) => <div className="nav-entry" key={item.label}>{renderItem(item)}</div>) : null}
                    </section>;
                })}
            </nav>
            <div className="sidebar-footer">
                <div className="sidebar-footer-links">{navItems.filter((item) => item.group === "System").map((item) => <div className="nav-entry" key={item.label}>{renderItem(item)}</div>)}</div>
                <button className="nav-item sidebar-logout" type="button" aria-label="Log out" title={collapsed ? "Log out" : undefined} onClick={onLogout}>
                    <LogOut size={17} strokeWidth={1.8} aria-hidden="true" />
                    <span>Log out</span>
                </button>
                <button className="collapse-button" type="button" aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} onClick={onCollapse}>
                    {collapsed ? <PanelLeftOpen size={16} aria-hidden="true" /> : <PanelLeftClose size={16} aria-hidden="true" />}
                </button>
            </div>
        </aside>
    );
}

export function AppShell({ children }: { children: React.ReactNode }) {
    if (useContext(ShellMountedContext)) return <>{children}</>;
    return <ConsoleShell>{children}</ConsoleShell>;
}

function ConsoleShell({ children }: { children: React.ReactNode }) {
    const { preference, resolvedTheme, updatePreference } = useTheme();
    const pathname = usePathname();
    const router = useRouter();
    const getActiveItem = (path: string) => {
        if (path === "/playground" || path.includes("/playground"))
            return "Playground";
        if (path === "/traces" || path.includes("/traces")) return "Traces";
        if (path === "/monitoring") return "Monitoring";
        if (path === "/evaluations" || path.startsWith("/evaluations/"))
            return "Evaluations";
        if (path.startsWith("/agents")) return "Agents";
        if (path === "/workflows" || path.startsWith("/workflows/")) return "Workflows";
        if (path === "/tools" || path.startsWith("/tools/")) return "Tools";
        if (path === "/knowledge" || path.startsWith("/knowledge/")) return "Knowledge";
        if (path === "/memory" || path.startsWith("/memory/")) return "Memory";
        if (path === "/guardrails" || path.startsWith("/guardrails/")) return "Guardrails";
        if (path === "/approvals" || path.startsWith("/approvals/")) return "Approvals";
        if (path === "/deployments" || path.startsWith("/deployments/"))
            return "Deployments";
        if (path === "/mcp-servers" || path.startsWith("/mcp-servers/"))
            return "MCP Servers";
        if (
            path === "/settings/model-connections" ||
            path.startsWith("/settings/model-connections/")
        )
            return "Model connections";
        if (path === "/settings") return "Settings";
        return "Dashboard";
    };
    const [activeItem, setActiveItem] = useState(getActiveItem(pathname));
    const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
    const [mobileOpen, setMobileOpen] = useState(false);
    const [email, setEmail] = useState("");
    const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
    const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<
        string | null
    >(null);
    const [workspaceLoadStatus, setWorkspaceLoadStatus] = useState<WorkspaceLoadStatus>("loading");
    const [workspaceIdentityRetry, setWorkspaceIdentityRetry] = useState(0);
    const [viewportMode, setViewportMode] = useState<"desktop" | "rail" | "mobile">("desktop");
    const [logoutError, setLogoutError] = useState<string | null>(null);
    const mobileTriggerRef = useRef<HTMLButtonElement>(null);

    useEffect(() => {
        const sync = () => {
            const width = window.innerWidth;
            const mode = width <= 640 ? "mobile" : width <= 1023 ? "rail" : "desktop";
            setViewportMode(mode);
            setSidebarCollapsed(mode === "rail" || (mode === "desktop" && window.localStorage.getItem("vf-sidebar-collapsed") === "true"));
        };
        sync();
        window.addEventListener("resize", sync);
        return () => window.removeEventListener("resize", sync);
    }, []);

    useEffect(() => {
        setActiveItem(getActiveItem(pathname));
    }, [pathname]);

    useEffect(() => {
        let cancelled = false;
        setWorkspaceLoadStatus("loading");
        async function loadIdentity() {
            if (!supabase) {
                router.replace("/login");
                return;
            }
            try {
                const meResponse = await apiFetch("/v1/me");
                if (meResponse.status === 401) { router.replace("/login"); return; }
                if (!meResponse.ok) throw new Error("Your account could not be loaded.");
                const me = (await meResponse.json()) as { email: string };
                const workspaceResponse = await apiFetch("/v1/workspaces");
                if (!workspaceResponse.ok) throw new Error("Workspaces could not be loaded.");
                const body = (await workspaceResponse.json()) as { data: WorkspaceSummary[] };
                if (cancelled) return;
                const saved = window.localStorage.getItem("vf-workspace-id");
                const selected = body.data.some((workspace) => workspace.id === saved) ? saved : (body.data[0]?.id ?? null);
                setEmail(me.email);
                setWorkspaces(body.data);
                setSelectedWorkspaceId(selected);
                setWorkspaceLoadStatus("ready");
                if (selected) window.localStorage.setItem("vf-workspace-id", selected);
            } catch {
                if (!cancelled) setWorkspaceLoadStatus("error");
            }
        }
        void loadIdentity();
        return () => {
            cancelled = true;
        };
    }, [router, workspaceIdentityRetry]);

    const navigate = (href: string) => {
        setMobileOpen(false);
        router.push(href);
    };

    async function logOut() {
        setLogoutError(null);
        if (supabase) {
            const { error } = await supabase.auth.signOut();
            if (error) {
                setLogoutError("Unable to log out. Please try again.");
                return;
            }
        }
        window.localStorage.removeItem("vf-workspace-id");
        router.replace("/login");
    }

    const runtimeLayout = pathname.includes("/playground");
    const selectedWorkspaceRole = workspaces.find((workspace) => workspace.id === selectedWorkspaceId)?.role ?? null;
    const workflowLayout = pathname.startsWith("/workflows/") || pathname.startsWith("/workflow-runs/");
    const shellClass = [
        "app-shell",
        sidebarCollapsed ? "sidebar-collapsed" : "",
        runtimeLayout ? "runtime-shell" : "",
    ]
        .filter(Boolean)
        .join(" ");

    function selectWorkspace(workspaceId: string) {
        if (workspaceId === selectedWorkspaceId) return;
        setSelectedWorkspaceId(workspaceId);
        window.localStorage.setItem("vf-workspace-id", workspaceId);
        window.dispatchEvent(
            new CustomEvent("vf-workspace-change", { detail: { workspaceId } }),
        );
    }

    return (
        <ShellMountedContext.Provider value={true}>
        <SelectedWorkspaceContext.Provider value={workspaces.find((workspace) => workspace.id === selectedWorkspaceId) ?? null}>
        <WorkspaceStatusContext.Provider value={workspaceLoadStatus}>
        <MonitoringWorkspaceContext.Provider value={selectedWorkspaceId}>
        <WorkspaceRoleContext.Provider value={selectedWorkspaceRole}>
        <div className={shellClass}>
            <a className="skip-to-content" href="#main-content">Skip to content</a>
            <SidebarPanel
                collapsed={sidebarCollapsed}
                mobileOpen={false}
                activeItem={activeItem}
                className="desktop-sidebar"
                inert={viewportMode !== "desktop"}
                workspaces={workspaces}
                selectedWorkspaceId={selectedWorkspaceId}
                onWorkspaceChange={selectWorkspace}
                onNavigate={navigate}
                onCollapse={() => setSidebarCollapsed((current) => {
                    const next = !current;
                    window.localStorage.setItem("vf-sidebar-collapsed", String(next));
                    return next;
                })}
                onClose={() => setMobileOpen(false)}
                onLogout={() => void logOut()}
            />
            <Drawer
                open={viewportMode !== "desktop" && mobileOpen}
                onClose={() => setMobileOpen(false)}
                labelledBy="mobile-navigation-heading"
                className="vf-drawer-nav"
                closeOnBackdrop
            >
                <h2 className="sr-only" id="mobile-navigation-heading">Primary navigation</h2>
                <div className="vf-drawer-body">
                    <SidebarPanel
                        collapsed={false}
                        mobileOpen
                        activeItem={activeItem}
                        className="mobile-drawer-sidebar"
                        workspaces={workspaces}
                        selectedWorkspaceId={selectedWorkspaceId}
                        onWorkspaceChange={selectWorkspace}
                        onNavigate={navigate}
                        onCollapse={() => setSidebarCollapsed(false)}
                        onClose={() => setMobileOpen(false)}
                        onLogout={() => void logOut()}
                    />
                </div>
            </Drawer>
            <main className="main-content" id="main-content" tabIndex={-1}>
                <header className="topbar">
                    <button
                        className="mobile-only icon-button"
                        type="button"
                        aria-label="Open navigation"
                        ref={mobileTriggerRef}
                        onClick={() => setMobileOpen(true)}
                    >
                        <Menu size={19} aria-hidden="true" />
                    </button>
                    <div className="breadcrumb">
                        <span>{workspaces.find((workspace) => workspace.id === selectedWorkspaceId)?.name ?? "Workspace"}</span>
                        <span className="breadcrumb-separator">/</span>
                        <strong>{activeItem}</strong>
                    </div>
                    <div className="topbar-actions">
                        <ThemeMenu
                            preference={preference}
                            resolvedTheme={resolvedTheme}
                            onChange={updatePreference}
                        />
                        <button
                            className="avatar-button"
                            type="button"
                            aria-label={`Signed in as ${email || "user"}`}
                        >
                            {email ? email.slice(0, 2).toUpperCase() : "VF"}
                        </button>
                    </div>
                </header>
                {workspaceLoadStatus === "error" ? <div className="shell-load-notice" role="alert"><span>Workspace information could not be refreshed.</span><button type="button" className="text-button" onClick={() => setWorkspaceIdentityRetry((retry) => retry + 1)}>Retry</button></div> : null}
                {logoutError ? <div className="shell-load-notice" role="alert">{logoutError}</div> : null}

                <div
                    key={selectedWorkspaceId ?? "no-workspace"}
                    className={
                        runtimeLayout
                            ? "content-frame runtime-content-frame"
                            : workflowLayout
                                ? "content-frame workflow-content-frame"
                                : "content-frame"
                    }
                >
                    <RouteFeatureHelp />
                    {children}
                </div>
        </main>
        </div>
        </WorkspaceRoleContext.Provider>
        </MonitoringWorkspaceContext.Provider>
        </WorkspaceStatusContext.Provider>
        </SelectedWorkspaceContext.Provider>
        </ShellMountedContext.Provider>
    );
}

export function ConsoleLayout({ children }: { children: React.ReactNode }) {
    const pathname = usePathname();
    if (pathname === "/login" || pathname.startsWith("/auth/")) return <>{children}</>;
    return <AppShell>{children}</AppShell>;
}
