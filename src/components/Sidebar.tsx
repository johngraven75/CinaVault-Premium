// Build 140 Futuristic Sidebar Navigation compatibility retained by the current manifest-driven shell.
import type { JSX } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { BUILD_INFO } from "../buildInfo";
import { useAppStore, type TabId } from "../store/appStore";
import {
  BrainCircuit,
  Cast,
  ChevronLeft,
  ChevronRight,
  Cloud,
  Download,
  Film,
  FolderOpen,
  Home,
  Puzzle,
  Router,
  Server,
  Settings,
  Shield,
  Sliders,
  Sparkles,
  Tv,
  type LucideIcon,
} from "lucide-react";

interface NavItem {
  id: TabId;
  label: string;
  icon: LucideIcon;
  zone: "Browse" | "System";
  detail: string;
}

const NAV_ITEMS: NavItem[] = [
  {
    id: "home",
    label: "Home",
    icon: Home,
    zone: "Browse",
    detail: "Watch and browse",
  },
  {
    id: "livetv",
    label: "Live TV",
    icon: Tv,
    zone: "Browse",
    detail: "Channels and guide",
  },
  {
    id: "downloads",
    label: "Downloads",
    icon: Download,
    zone: "Browse",
    detail: "Downloads and imports",
  },
  {
    id: "casting",
    label: "Casting Center",
    icon: Cast,
    zone: "Browse",
    detail: "Play on another screen",
  },
  {
    id: "sources",
    label: "Media Sources",
    icon: FolderOpen,
    zone: "Browse",
    detail: "Folders, drives and shares",
  },
  {
    id: "server",
    label: "Server",
    icon: Server,
    zone: "System",
    detail: "Sharing and status",
  },
  {
    id: "remote",
    label: "Remote Access",
    icon: Router,
    zone: "System",
    detail: "Watch away from home",
  },
  {
    id: "security",
    label: "Security",
    icon: Shield,
    zone: "System",
    detail: "Privacy and protection",
  },
  {
    id: "ai",
    label: "AI Autopilot",
    icon: BrainCircuit,
    zone: "Browse",
    detail: "Identification and posters",
  },
  {
    id: "hf-models",
    label: "HF Models",
    icon: Sparkles,
    zone: "Browse",
    detail: "Free model catalog",
  },
  {
    id: "plugins",
    label: "Extensions",
    icon: Puzzle,
    zone: "System",
    detail: "Providers and tools",
  },
  {
    id: "cloud",
    label: "Cloud & NAS",
    icon: Cloud,
    zone: "System",
    detail: "Cloud and network storage",
  },
  {
    id: "advanced",
    label: "Advanced",
    icon: Sliders,
    zone: "System",
    detail: "Diagnostics and repair",
  },
  {
    id: "settings",
    label: "Settings",
    icon: Settings,
    zone: "Browse",
    detail: "Appearance and preferences",
  },
];

const ZONES: NavItem["zone"][] = ["Browse", "System"];

function NavItemButton({
  item,
  collapsed,
}: {
  item: NavItem;
  collapsed: boolean;
}): JSX.Element {
  const { activeTab, setActiveTab } = useAppStore();
  const active = activeTab === item.id;
  const Icon = item.icon;

  return (
    <motion.button
      type="button"
      onClick={() => setActiveTab(item.id)}
      title={collapsed ? item.label : undefined}
      aria-label={collapsed ? item.label : undefined}
      aria-current={active ? "page" : undefined}
      whileHover={{ x: collapsed ? 0 : 5, scale: collapsed ? 1.035 : 1 }}
      whileTap={{ scale: 0.975 }}
      className={`group relative flex w-full items-center gap-3 overflow-hidden rounded-[18px] border px-2.5 py-2.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[var(--cv-accent)] ${
        active
          ? "border-[var(--cv-panel-3)] text-cv-text"
          : "border-transparent text-cv-subtext hover:border-[var(--cv-panel-3)] hover:text-cv-text"
      }`}
    >
      {active && (
        <motion.div
          layoutId="cv-orbital-nav-active"
          className="sidebar-active-panel absolute inset-0 rounded-[18px]"
          style={{
            background:
              "linear-gradient(90deg, color-mix(in srgb, var(--cv-accent) 24%, transparent), color-mix(in srgb, var(--cv-accent) 5%, transparent))",
            boxShadow:
              "inset 0 1px 0 rgba(255,255,255,0.12), 0 0 30px color-mix(in srgb, var(--cv-accent) 18%, transparent)",
          }}
          transition={{ type: "spring", stiffness: 420, damping: 34 }}
        />
      )}
      {active && (
        <motion.div
          layoutId="cv-orbital-nav-rail"
          className="sidebar-active-rail absolute left-0 top-1/2 h-8 w-[3px] -translate-y-1/2 rounded-r-full"
          style={{ background: "var(--cv-accent)", boxShadow: "0 0 14px var(--cv-accent)" }}
        />
      )}

      <span className="relative z-10 grid h-10 w-10 shrink-0 place-items-center rounded-[14px] border border-[var(--cv-panel-3)] bg-[var(--cv-panel-2)] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] transition group-hover:border-[var(--cv-accent)]">
        <Icon size={18} />
      </span>

      <AnimatePresence initial={false}>
        {!collapsed && (
          <motion.span
            initial={{ opacity: 0, x: -8 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -8 }}
            className="relative z-10 min-w-0 flex-1"
          >
            <span className="block truncate text-[13px] font-extrabold tracking-tight">
              {item.label}
            </span>
            <span className="block truncate text-[11px] font-semibold text-cv-subtext">
              {item.detail}
            </span>
          </motion.span>
        )}
      </AnimatePresence>
    </motion.button>
  );
}

export default function Sidebar(): JSX.Element {
  const {
    sidebarCollapsed,
    toggleSidebar,
    statusMessages,
    settings,
  } = useAppStore();
  const autopilotEnabled = settings.ai_media_autopilot_enabled !== "false";

  return (
    <motion.aside
      animate={{ width: sidebarCollapsed ? 78 : 258 }}
      transition={{ duration: 0.34, ease: [0.16, 1, 0.3, 1] }}
      className="relative z-20 h-full shrink-0 overflow-hidden rounded-[28px] border border-[var(--cv-panel-3)] bg-[var(--cv-panel)] shadow-[0_28px_90px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,255,255,0.10)]"
    >
      <div className="pointer-events-none absolute inset-0" style={{ background: "radial-gradient(circle at 24% 0%, color-mix(in srgb, var(--cv-accent) 16%, transparent), transparent 28%)" }} />
      <div className="pointer-events-none absolute inset-y-10 right-0 w-px" style={{ background: "linear-gradient(180deg, transparent, color-mix(in srgb, var(--cv-accent) 35%, transparent), transparent)" }} />

      <div className="relative z-10 flex h-full flex-col">
        <div className="flex h-[92px] shrink-0 items-center gap-3 border-b border-white/[0.08] px-3">
          <motion.div
            className="relative grid h-13 w-13 shrink-0 place-items-center rounded-[18px] border border-[var(--cv-accent)] bg-[var(--cv-panel-2)]"
            style={{ boxShadow: "0 0 28px color-mix(in srgb, var(--cv-accent) 22%, transparent)" }}
          >
            <img
              src="/branding/cinavault-logo.png"
              alt="CinaVault Premium"
              className="h-10 w-10 rounded-[14px] object-cover"
            />
            <span className="absolute -right-1 -top-1 h-3 w-3 rounded-full border-2 border-[var(--cv-bg)] bg-emerald-300 shadow-[0_0_12px_rgba(98,255,194,0.9)]" />
          </motion.div>

          {!sidebarCollapsed && (
            <motion.div
              initial={{ opacity: 0, x: -8 }}
              animate={{ opacity: 1, x: 0 }}
              className="min-w-0"
            >
              <div className="flex items-center gap-1.5 text-[11px] font-bold text-cv-accent">
                <Film size={11} /> Spatial Media OS
              </div>
              <div className="truncate text-xl font-black tracking-[-0.03em] text-cv-text">
                CinaVault
              </div>
              <div className="text-[11px] font-semibold text-cv-subtext">
                Premium Media Server · {BUILD_INFO.displayName} · Online
              </div>
            </motion.div>
          )}
        </div>

        <nav className="min-h-0 flex-1 overflow-y-auto px-2 py-3">
          {ZONES.map((zone) => (
            <div key={zone} className="mb-3 last:mb-0">
              {!sidebarCollapsed && (
                <div className="mb-1 px-2 text-[11px] font-bold text-cv-subtext">
                  {zone}
                </div>
              )}
              <div className="space-y-0.5">
                {NAV_ITEMS.filter((item) => item.zone === zone).map((item) => (
                  <NavItemButton
                    key={item.id}
                    item={item}
                    collapsed={sidebarCollapsed}
                  />
                ))}
              </div>
            </div>
          ))}
        </nav>

        <div className="border-t border-white/[0.08] p-2">
          <div className="mb-2 rounded-[18px] border border-white/[0.08] bg-white/[0.035] p-2.5">
            <div className="flex items-center gap-2">
              <span className="cv-status-orb shrink-0" />
              {!sidebarCollapsed && (
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1 text-xs font-extrabold text-cv-text">
                    <Sparkles size={11} className="text-cv-accent" /> AI
                  </div>
                  <div className="truncate text-[11px] text-cv-subtext">
                    {autopilotEnabled
                      ? "Checking and improving your library"
                      : "Manual mode"}
                  </div>
                </div>
              )}
              {!sidebarCollapsed && statusMessages.length > 0 && (
                <span className="rounded-full bg-[var(--cv-panel-2)] px-2 py-0.5 text-[11px] font-bold text-cv-accent">
                  {statusMessages.length}
                </span>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={toggleSidebar}
            className="flex h-11 w-full items-center justify-center rounded-[16px] border border-white/[0.08] bg-white/[0.035] text-cv-subtext outline-none transition hover:border-[var(--cv-accent)] hover:text-cv-text focus-visible:ring-2 focus-visible:ring-[var(--cv-accent)]"
            title={sidebarCollapsed ? "Expand navigation" : "Collapse navigation"}
            aria-label={sidebarCollapsed ? "Expand navigation" : "Collapse navigation"}
            aria-expanded={!sidebarCollapsed}
          >
            {sidebarCollapsed ? (
              <ChevronRight size={16} />
            ) : (
              <ChevronLeft size={16} />
            )}
          </button>
        </div>
      </div>
    </motion.aside>
  );
}
