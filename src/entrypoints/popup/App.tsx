import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type SyntheticEvent,
} from "react";

import "./App.css";

import { useAsyncAction } from "@/hooks/use-async-action";
import {
  buildClipboardContent,
  buildUrlExport,
  COPY_FORMATS,
  DOWNLOAD_FORMATS,
} from "@tab-sorter/core/export";
import { MATCH_SAFETY_CAP, matchPattern, reasonToString } from "@tab-sorter/core/match";
import { requestMutation } from "@/lib/runtime";
import { shortcutText } from "@/lib/shortcut-keys";
import type {
  ClipboardFormat,
  DomainGroup,
  ExportFormat,
  ExtractMatcher,
  ExtractScope,
  GroupColor,
  SortMode,
} from "@tab-sorter/core/types";
import {
  getAllWindowsExtract,
  getPopupData,
  getSelectedTabs,
  type AllWindowsExtract,
  type PopupData,
} from "@/lib/window-queries";

// Esc, any other action, or this timeout disarms the two-step dedupe confirm
// (DESIGN-SPEC §4.3's armed state: a 4-second timer).
const DEDUPE_ARM_MS = 4000;
const SKELETON_ROW_WIDTHS = ["58%", "44%", "68%", "50%", "38%"];

const FORMAT_SHORT_LABELS: Record<ClipboardFormat, string> = {
  markdown: "MD",
  json: "JSON",
  url: "URL",
  html: "HTML",
};

const TIDY_KEYS = shortcutText(navigator.platform, "Space");
const SORT_TITLE_KEYS = shortcutText(navigator.platform, "T");
const UNDO_KEYS = shortcutText(navigator.platform, "Z");

const BUCKET_LABELS: Record<string, string> = {
  "(about)": "Blank pages",
  "(chrome)": "Chrome pages",
  "(edge)": "Edge pages",
  "(extension)": "Extension pages",
  "(file)": "Local files",
  "(unknown)": "Other pages",
};

function pluralize(count: number, word: string): string {
  return `${count} ${count === 1 ? word : `${word}s`}`;
}

function factsLine(data: PopupData): string {
  return [pluralize(data.totalTabs, "tab"), pluralize(data.domainGroups.length, "site")].join(
    " · ",
  );
}

function isBucket(domain: string): boolean {
  return domain.startsWith("(");
}

function siteLabel(domain: string): string {
  return BUCKET_LABELS[domain] ?? domain;
}

function faviconSrc(pageUrl: string): string {
  return `${location.origin}/_favicon/?pageUrl=${encodeURIComponent(pageUrl)}&size=32`;
}

function resolveGroupPageUrl(
  group: DomainGroup,
  tabUrls: ReadonlyMap<number, string>,
): string | undefined {
  if (isBucket(group.domain)) {
    return undefined;
  }

  for (const tabId of group.tabIds) {
    const url = tabUrls.get(tabId);
    if (url !== undefined && (url.startsWith("https://") || url.startsWith("http://"))) {
      return url;
    }
  }

  return `https://${group.domain}/`;
}

type FaviconState = "ready" | "dark-ink" | "light-ink" | "dark-tile" | "fallback";

let defaultFaviconSignaturePromise: Promise<string | null> | undefined;

function readImageSignature(img: HTMLImageElement): {
  signature: string;
  tone: "normal" | "dark-ink" | "light-ink" | "dark-tile";
} | null {
  const width = img.naturalWidth;
  const height = img.naturalHeight;
  if (width === 0 || height === 0) {
    return null;
  }

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (ctx === null) {
    return null;
  }

  try {
    ctx.drawImage(img, 0, 0);
    const { data } = ctx.getImageData(0, 0, width, height);
    const totalPixels = width * height;
    const inset = Math.max(2, Math.round(Math.min(width, height) * 0.12));
    let opaque = 0;
    let darkAchromatic = 0;
    let lightAchromatic = 0;
    let chromatic = 0;
    let ringOpaque = 0;
    let ringDark = 0;

    for (let index = 0; index < data.length; index += 4) {
      const r = data[index] ?? 0;
      const g = data[index + 1] ?? 0;
      const b = data[index + 2] ?? 0;
      const a = data[index + 3] ?? 0;
      if (a <= 40) {
        continue;
      }
      opaque += 1;
      const spread = Math.max(r, g, b) - Math.min(r, g, b);
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      if (spread > 28) {
        chromatic += 1;
      } else if (lum < 75) {
        darkAchromatic += 1;
      } else if (lum > 205) {
        lightAchromatic += 1;
      }

      const pixelIndex = index / 4;
      const px = pixelIndex % width;
      const py = Math.floor(pixelIndex / width);
      const onRing =
        (px >= inset && px < inset + 2) ||
        (px >= width - inset - 2 && px < width - inset) ||
        (py >= inset && py < inset + 2) ||
        (py >= height - inset - 2 && py < height - inset);
      if (onRing) {
        ringOpaque += 1;
        if (lum < 58) {
          ringDark += 1;
        }
      }
    }

    let tone: "normal" | "dark-ink" | "light-ink" | "dark-tile" = "normal";
    if (opaque > 0 && opaque / totalPixels < 0.72 && chromatic / opaque < 0.1) {
      if (darkAchromatic / opaque >= 0.78 && lightAchromatic / opaque <= 0.12) {
        tone = "dark-ink";
      } else if (lightAchromatic / opaque >= 0.78 && darkAchromatic / opaque <= 0.12) {
        tone = "light-ink";
      }
    } else if (opaque / totalPixels >= 0.68 && ringOpaque >= 12 && ringDark / ringOpaque >= 0.75) {
      tone = "dark-tile";
    }

    return { signature: canvas.toDataURL(), tone };
  } catch {
    return null;
  }
}

function getDefaultFaviconSignature(): Promise<string | null> {
  if (defaultFaviconSignaturePromise === undefined) {
    defaultFaviconSignaturePromise = new Promise((resolve) => {
      const probe = new Image();
      probe.addEventListener("load", () => resolve(readImageSignature(probe)?.signature ?? null), {
        once: true,
      });
      probe.addEventListener("error", () => resolve(null), { once: true });
      probe.src = faviconSrc("about:blank");
    });
  }

  return defaultFaviconSignaturePromise;
}

interface IconProps {
  className?: string;
}

function IconTidy({ className }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.85"
      viewBox="0 0 24 24"
    >
      <rect height="6" rx="1.6" width="8" x="3.5" y="4.5" />
      <rect height="6" rx="1.6" width="6.5" x="14" y="4.5" />
      <rect height="6.5" rx="1.6" width="17" x="3.5" y="13" />
    </svg>
  );
}

function IconGear({ className }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.8"
      viewBox="0 0 24 24"
    >
      <path d="M10.3 3.6a1.7 1.7 0 0 1 3.4 0l.1.6a1.7 1.7 0 0 0 2.5 1l.5-.3a1.7 1.7 0 0 1 2.4 2.4l-.3.5a1.7 1.7 0 0 0 1 2.5l.6.1a1.7 1.7 0 0 1 0 3.4l-.6.1a1.7 1.7 0 0 0-1 2.5l.3.5a1.7 1.7 0 0 1-2.4 2.4l-.5-.3a1.7 1.7 0 0 0-2.5 1l-.1.6a1.7 1.7 0 0 1-3.4 0l-.1-.6a1.7 1.7 0 0 0-2.5-1l-.5.3a1.7 1.7 0 0 1-2.4-2.4l.3-.5a1.7 1.7 0 0 0-1-2.5l-.6-.1a1.7 1.7 0 0 1 0-3.4l.6-.1a1.7 1.7 0 0 0 1-2.5l-.3-.5a1.7 1.7 0 0 1 2.4-2.4l.5.3a1.7 1.7 0 0 0 2.5-1z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function IconSortAz({ className }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.8"
      viewBox="0 0 24 24"
    >
      <path d="M4 6h9M4 12h7M4 18h5" />
      <path d="M18 5v14M15 16l3 3 3-3" />
    </svg>
  );
}

function IconSortSite({ className }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.8"
      viewBox="0 0 24 24"
    >
      <rect height="6" rx="1.5" width="16" x="4" y="4" />
      <rect height="6" rx="1.5" width="16" x="4" y="14" />
    </svg>
  );
}

function IconDuplicate({ className }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.8"
      viewBox="0 0 24 24"
    >
      <rect height="12" rx="2" width="11" x="5" y="8" />
      <path d="M9 8V5a1.5 1.5 0 0 1 1.5-1.5H18A1.5 1.5 0 0 1 19.5 5v8.5A1.5 1.5 0 0 1 18 15h-2" />
    </svg>
  );
}

function IconFilter({ className }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.8"
      viewBox="0 0 24 24"
    >
      <path d="M4 5h16l-6.2 7.4v5.3l-3.6 1.8v-7.1z" />
    </svg>
  );
}

function IconExport({ className }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.8"
      viewBox="0 0 24 24"
    >
      <path d="M12 4v11" />
      <polyline points="8 8 12 4 16 8" />
      <path d="M5 15v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3" />
    </svg>
  );
}

function IconGlobe({ className }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.8"
      viewBox="0 0 24 24"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18" />
      <path d="M12 3a14 14 0 0 1 0 18a14 14 0 0 1 0-18" />
    </svg>
  );
}

function IconPuzzle({ className }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeLinejoin="round"
      strokeWidth="1.8"
      viewBox="0 0 24 24"
    >
      <path d="M5 7h3.5a2 2 0 1 1 4 0H16v3.5a2 2 0 1 1 0 4V19h-3.5a2 2 0 1 0-4 0H5v-3.5a2 2 0 1 0 0-4z" />
    </svg>
  );
}

function IconFile({ className }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.8"
      viewBox="0 0 24 24"
    >
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5" />
    </svg>
  );
}

function IconChevron({ className }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="2"
      viewBox="0 0 24 24"
    >
      <polyline points="6 9 12 15 18 9" />
    </svg>
  );
}

function IconUndo({ className }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="2"
      viewBox="0 0 24 24"
    >
      <path d="M4.5 10.8a7.7 7.7 0 1 1 2 6.4" />
      <polyline points="4 4.5 4.5 10.8 10.7 10" />
    </svg>
  );
}

function IconClose({ className }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeWidth="2"
      viewBox="0 0 24 24"
    >
      <line x1="6" x2="18" y1="6" y2="18" />
      <line x1="18" x2="6" y1="6" y2="18" />
    </svg>
  );
}

function IconWarning({ className }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="2"
      viewBox="0 0 24 24"
    >
      <path d="M12 3.3 22 20H2z" />
      <line x1="12" x2="12" y1="9.5" y2="14.5" />
      <circle cx="12" cy="17.3" fill="currentColor" r=".9" stroke="none" />
    </svg>
  );
}

function IconCheckCircle({ className }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="2"
      viewBox="0 0 24 24"
    >
      <circle cx="12" cy="12" r="9" />
      <polyline points="7.5 12.5 10.5 15.5 16.5 9" />
    </svg>
  );
}

function IconCheck({ className }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="2.4"
      viewBox="0 0 24 24"
    >
      <polyline points="5 12.5 9.5 17 19 7" />
    </svg>
  );
}

function IconOpenNew({ className }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="2"
      viewBox="0 0 24 24"
    >
      <path d="M9 5h10v10" />
      <line x1="19" x2="9.5" y1="5" y2="14.5" />
      <path d="M15 19H5V9" />
    </svg>
  );
}

function IconCopy({ className }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeLinejoin="round"
      strokeWidth="2"
      viewBox="0 0 24 24"
    >
      <rect height="12" rx="2" width="11" x="3.5" y="8.5" />
      <path d="M7.5 8.5V4.5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-3" />
    </svg>
  );
}

function IconWindow({ className }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeLinejoin="round"
      strokeWidth="1.6"
      viewBox="0 0 24 24"
    >
      <rect height="14" rx="2" width="18" x="3" y="5" />
      <line x1="3" x2="21" y1="9.4" y2="9.4" />
      <rect fill="currentColor" height="2" rx="1" stroke="none" width="6" x="5.2" y="6.4" />
    </svg>
  );
}

function IconSpinner({ className }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeWidth="2.4"
      viewBox="0 0 24 24"
    >
      <circle cx="12" cy="12" r="9.5" strokeDasharray="38 60" />
    </svg>
  );
}

function SiteIcon({ domain, pageUrl }: { domain: string; pageUrl: string | undefined }) {
  const src = pageUrl === undefined || isBucket(domain) ? undefined : faviconSrc(pageUrl);
  const [iconState, setIconState] = useState<{ src: string; kind: FaviconState } | undefined>(
    undefined,
  );
  const currentKind: FaviconState =
    src !== undefined && iconState?.src === src ? iconState.kind : "ready";

  let glyph = <IconGlobe />;
  if (domain === "(extension)") {
    glyph = <IconPuzzle />;
  } else if (domain === "(file)") {
    glyph = <IconFile />;
  } else if (isBucket(domain)) {
    glyph = <IconWindow />;
  }

  function handleLoad(event: SyntheticEvent<HTMLImageElement>) {
    if (src === undefined) {
      return;
    }
    const inspected = readImageSignature(event.currentTarget);
    if (inspected === null) {
      return;
    }
    if (inspected.tone !== "normal") {
      setIconState({ src, kind: inspected.tone });
    }
    void getDefaultFaviconSignature().then((defaultSig) => {
      if (defaultSig !== null && inspected.signature === defaultSig) {
        setIconState({ src, kind: "fallback" });
      }
    });
  }

  return (
    <span aria-hidden="true" className="site-icon">
      {src !== undefined && currentKind !== "fallback" ? (
        <img
          alt=""
          data-ink={
            currentKind === "dark-ink"
              ? "dark"
              : currentKind === "light-ink"
                ? "light"
                : currentKind === "dark-tile"
                  ? "dark-tile"
                  : undefined
          }
          decoding="async"
          height={16}
          onError={() => setIconState({ src, kind: "fallback" })}
          onLoad={handleLoad}
          src={src}
          width={16}
        />
      ) : (
        glyph
      )}
    </span>
  );
}

type StatusTone = "idle" | "success" | "error";
type Panel = "none" | "pattern" | "export";

interface Status {
  message: string;
  tone: StatusTone;
  // The group-color dots echoed in a tidy success toast (DESIGN-SPEC §4.7's
  // Utility Dense graft) — absent for every other action's toast.
  dots?: GroupColor[];
}

interface State {
  data: PopupData | null;
  extractScope: ExtractScope;
  // Cross-window tabs + domain groups, fetched lazily the first time the user
  // flips to "All windows" so popup-open stays a single-window read.
  allWindows: AllWindowsExtract | null;
  regexSource: string;
  regexFlags: string;
  openPanel: Panel;
  dedupeArmed: boolean;
  copyFormat: ClipboardFormat;
  status: Status;
}

type Action =
  | { type: "dataLoaded"; data: PopupData }
  | { type: "scopeChanged"; scope: ExtractScope }
  | { type: "allWindowsLoaded"; data: AllWindowsExtract }
  | { type: "allWindowsInvalidated" }
  | { type: "regexSourceChanged"; source: string }
  | { type: "caseFlagToggled" }
  | { type: "presetApplied"; source: string; flags: string }
  | { type: "panelToggled"; panel: Exclude<Panel, "none"> }
  | { type: "dedupeArmed" }
  | { type: "dedupeDisarmed" }
  | { type: "copyFormatChanged"; format: ClipboardFormat }
  | { type: "statusSet"; status: Status };

const IDLE_STATUS: Status = { message: "", tone: "idle" };
const ACTION_FAILED_STATUS: Status = {
  message: "Couldn't complete that action. Try again.",
  tone: "error",
};
const RECOVERY_STATUS: Status = {
  message: "That change didn't finish. Press Recover to restore this window.",
  tone: "error",
};

function actionErrorStatus(error: unknown): Status {
  // A mutation blocked by a mid-recovery window arrives as a RECOVERY_REQUIRED
  // protocol error whose message already tells the user what to do.
  if (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "RECOVERY_REQUIRED"
  ) {
    const message = (error as { message?: unknown }).message;

    return {
      message: typeof message === "string" ? message : "A window needs recovery first.",
      tone: "error",
    };
  }

  return ACTION_FAILED_STATUS;
}

const initialState: State = {
  data: null,
  extractScope: "window",
  allWindows: null,
  regexSource: "",
  regexFlags: "i",
  openPanel: "none",
  dedupeArmed: false,
  copyFormat: "markdown",
  status: IDLE_STATUS,
};

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "dataLoaded": {
      // On the very first load, default to the wide scope when the current
      // window is trivial but other windows are open — the consolidation case.
      const autoAll =
        state.data === null && action.data.totalTabs <= 1 && action.data.windowCount > 1;

      return { ...state, data: action.data, extractScope: autoAll ? "all" : state.extractScope };
    }
    case "scopeChanged":
      return { ...state, extractScope: action.scope };
    case "allWindowsLoaded":
      return { ...state, allWindows: action.data };
    case "allWindowsInvalidated":
      return { ...state, allWindows: null };
    case "regexSourceChanged":
      return { ...state, regexSource: action.source };
    case "caseFlagToggled":
      // Add/remove only the `i` character so a preset's other flags (e.g. the
      // `m` in "im") survive the toggle instead of being clobbered.
      return {
        ...state,
        regexFlags: state.regexFlags.includes("i")
          ? state.regexFlags.replace("i", "")
          : `${state.regexFlags}i`,
      };
    case "presetApplied":
      return { ...state, regexSource: action.source, regexFlags: action.flags };
    case "panelToggled":
      return { ...state, openPanel: state.openPanel === action.panel ? "none" : action.panel };
    case "dedupeArmed":
      return { ...state, dedupeArmed: true };
    case "dedupeDisarmed":
      return { ...state, dedupeArmed: false };
    case "copyFormatChanged":
      return { ...state, copyFormat: action.format };
    case "statusSet":
      return { ...state, status: action.status };
  }
}

function App() {
  const [state, dispatch] = useReducer(reducer, initialState);
  const {
    data,
    extractScope,
    allWindows,
    regexSource,
    regexFlags,
    openPanel,
    dedupeArmed,
    copyFormat,
    status,
  } = state;
  const { pending, run } = useAsyncAction();
  const [tidyPending, setTidyPending] = useState(false);
  // The consolidated window from the last successful all-windows extract, so
  // the popup can offer a "Show new window" jump instead of auto-closing.
  const [newWindowId, setNewWindowId] = useState<number | undefined>(undefined);
  const [copyDone, setCopyDone] = useState(false);
  // Copy's own sr-only announcement (DESIGN-SPEC §4.6's #copyAnnounce) — kept
  // out of `status`/the shared toast slot so Copy never clobbers whatever
  // action's confirmation (or error) is currently showing there.
  const [copyAnnounce, setCopyAnnounce] = useState("");
  const dedupeTimerRef = useRef<number | undefined>(undefined);
  const regexInputRef = useRef<HTMLInputElement | null>(null);

  // Returns the freshly-fetched data (not just dispatching it) so a caller that
  // needs the post-mutation state — e.g. the tidy toast's group-dots — never
  // reads a stale closure over the pre-mutation render.
  const loadData = useCallback(async () => {
    const next = await getPopupData();
    dispatch({ type: "dataLoaded", data: next });
    return next;
  }, []);

  useEffect(() => {
    void loadData().catch(() => {
      dispatch({
        type: "statusSet",
        status: { message: "Couldn't load this window's tabs.", tone: "error" },
      });
    });
  }, [loadData]);

  const disarmDedupe = useCallback(() => {
    window.clearTimeout(dedupeTimerRef.current);
    dispatch({ type: "dedupeDisarmed" });
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        disarmDedupe();
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [disarmDedupe]);

  useEffect(() => () => window.clearTimeout(dedupeTimerRef.current), []);

  // Fetch the cross-window set the first time it's needed (and after an extract
  // invalidates it), never on popup open.
  useEffect(() => {
    if (extractScope !== "all" || allWindows !== null) {
      return;
    }

    let cancelled = false;
    void getAllWindowsExtract()
      .then((next) => {
        if (!cancelled) {
          dispatch({ type: "allWindowsLoaded", data: next });
        }
      })
      .catch(() => {
        if (!cancelled) {
          dispatch({
            type: "statusSet",
            status: { message: "Couldn't read your other windows.", tone: "error" },
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [extractScope, allWindows]);

  // Defer the heavy match computation off the keystroke so a slow pattern never
  // blocks typing; matchPattern owns the safety cap that bounds backtracking cost.
  const deferredSource = useDeferredValue(regexSource);

  const scopeTabs = useMemo(
    () => (extractScope === "all" ? (allWindows?.tabs ?? []) : (data?.tabs ?? [])),
    [extractScope, allWindows, data],
  );

  const tabUrls = useMemo(() => new Map(scopeTabs.map((tab) => [tab.id, tab.url])), [scopeTabs]);

  const regexPreview = useMemo(() => {
    if (data === null || deferredSource.trim().length === 0) {
      return { count: 0, error: "" };
    }

    const result = matchPattern(scopeTabs, deferredSource, regexFlags);

    return result.ok
      ? { count: result.ids.length, error: "" }
      : { count: 0, error: reasonToString(result.reason) };
  }, [data, scopeTabs, regexFlags, deferredSource]);

  function runWithStatus(action: () => Promise<void>): Promise<void> {
    disarmDedupe();
    dispatch({ type: "statusSet", status: IDLE_STATUS });

    return run(action, (error) => {
      dispatch({ type: "statusSet", status: actionErrorStatus(error) });
      // A failed change can leave a recovery journal; re-read it so Recover appears.
      void loadData()
        .then((next) => {
          if (next.recoveryRequired) {
            dispatch({ type: "statusSet", status: RECOVERY_STATUS });
          }
        })
        .catch(() => undefined);
    });
  }

  function handleTidy() {
    if (data === null) {
      return;
    }

    setTidyPending(true);
    void runWithStatus(async () => {
      const result = await requestMutation({ type: "tidy", windowId: data.windowId });
      await loadData();

      if (!result.changed) {
        dispatch({ type: "statusSet", status: { message: "Already tidy.", tone: "success" } });
        return;
      }

      dispatch({
        type: "statusSet",
        status: {
          message: `Grouped ${pluralize(result.grouped, "tab")} into ${pluralize(result.groupsCreated, "group")} · ${result.moved} moved`,
          tone: "success",
          dots: result.createdGroups.map((group) => group.color),
        },
      });
    }).finally(() => setTidyPending(false));
  }

  function handleSort(mode: SortMode) {
    if (data === null) {
      return;
    }

    void runWithStatus(async () => {
      const result = await requestMutation({ type: "sort", windowId: data.windowId, mode });
      await loadData();

      dispatch({
        type: "statusSet",
        status: {
          message:
            result.moved === 0 ? "Already sorted." : `Sorted ${pluralize(result.moved, "tab")}.`,
          tone: "success",
        },
      });
    });
  }

  function handleDedupeClick() {
    if (data === null) {
      return;
    }

    if (!dedupeArmed) {
      dispatch({ type: "dedupeArmed" });
      window.clearTimeout(dedupeTimerRef.current);
      dedupeTimerRef.current = window.setTimeout(disarmDedupe, DEDUPE_ARM_MS);
      return;
    }

    disarmDedupe();
    void runWithStatus(async () => {
      const result = await requestMutation({ type: "dedupe", windowId: data.windowId });
      await loadData();

      dispatch({
        type: "statusSet",
        status: {
          message:
            result.closed === 0
              ? "No duplicates closed."
              : `Closed ${pluralize(result.closed, "duplicate")}.`,
          tone: "success",
        },
      });
    });
  }

  function handleUndo() {
    if (data === null) {
      return;
    }

    void runWithStatus(async () => {
      const result = await requestMutation({ type: "undo", windowId: data.windowId });
      await loadData();

      if (!result.undone) {
        dispatch({ type: "statusSet", status: { message: "Nothing to undo.", tone: "error" } });
        return;
      }

      dispatch({
        type: "statusSet",
        status: {
          message:
            result.reopened > 0
              ? `Restored ${pluralize(result.restored, "tab")}, reopened ${result.reopened}.`
              : `Restored ${pluralize(result.restored, "tab")}.`,
          tone: "success",
        },
      });
    });
  }

  function runExtract(matcher: ExtractMatcher, emptyMessage: string) {
    if (data === null) {
      return;
    }

    const scope = extractScope;
    void runWithStatus(async () => {
      setNewWindowId(undefined);

      const result = await requestMutation({
        type: "extract",
        windowId: data.windowId,
        matcher,
        scope: scope === "all" ? "all" : undefined,
      }).catch((error: unknown) => {
        dispatch({ type: "statusSet", status: actionErrorStatus(error) });
        void loadData().catch(() => undefined);

        return null;
      });
      if (result === null) {
        return;
      }

      // Tabs moved, so any cached cross-window set is now stale.
      dispatch({ type: "allWindowsInvalidated" });
      await loadData();

      if (scope === "all") {
        if (result.moved === 0) {
          dispatch({
            type: "statusSet",
            status: { message: "No tabs match across your windows.", tone: "success" },
          });
          return;
        }

        // Keep the popup open with a jump to the (unfocused) new window.
        setNewWindowId(result.newWindowId);
        dispatch({
          type: "statusSet",
          status: {
            message: `Moved ${pluralize(result.moved, "tab")} from ${pluralize(
              result.windowsAffected ?? 0,
              "window",
            )} into a new window.`,
            tone: "success",
          },
        });
        return;
      }

      dispatch({
        type: "statusSet",
        status: {
          message:
            result.moved === 0
              ? emptyMessage
              : `Moved ${pluralize(result.moved, "tab")} to a new window.`,
          tone: "success",
        },
      });

      if (result.moved > 0) {
        window.setTimeout(() => window.close(), 300);
      }
    });
  }

  function handleDomainExtract(group: DomainGroup) {
    runExtract({ type: "domain", domain: group.domain }, "No tabs match that domain.");
  }

  function handleRegexExtract() {
    if (regexSource.trim().length === 0) {
      dispatch({
        type: "statusSet",
        status: { message: "Enter a pattern first.", tone: "error" },
      });
      return;
    }

    runExtract(
      { type: "regex", source: regexSource, flags: regexFlags },
      "No tabs match that pattern.",
    );
  }

  function handlePanelToggle(panel: Exclude<Panel, "none">) {
    const opening = openPanel !== panel;
    dispatch({ type: "panelToggled", panel });
    if (opening && panel === "pattern") {
      queueMicrotask(() => regexInputRef.current?.focus());
    }
  }

  function handleCopy() {
    disarmDedupe();

    void run(
      async () => {
        const tabs = await getSelectedTabs();
        await navigator.clipboard.writeText(buildClipboardContent(tabs, copyFormat));

        const label =
          COPY_FORMATS.find((option) => option.format === copyFormat)?.label ?? copyFormat;

        setCopyDone(true);
        window.setTimeout(() => setCopyDone(false), 1200);
        // Announced through the isolated sr-only channel, not `status` — the
        // shared toast slot is Tidy/Sort/Dedupe/Extract's, and a redundant
        // copy confirmation must never clobber whatever it's currently showing.
        setCopyAnnounce(`Copied ${pluralize(tabs.length, "tab")} as ${label}.`);
        window.setTimeout(() => setCopyAnnounce(""), 1200);
      },
      () => {
        dispatch({
          type: "statusSet",
          status: { message: "Couldn't copy to clipboard.", tone: "error" },
        });
      },
    );
  }

  function handleDownload(format: ExportFormat) {
    disarmDedupe();

    void run(
      async () => {
        const tabs = await getSelectedTabs();
        const { content, extension, mimeType } = buildUrlExport(tabs, format);

        const blob = new Blob([content], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = `tab-sorter-export.${extension}`;
        anchor.click();
        URL.revokeObjectURL(url);

        setCopyAnnounce(`Downloaded ${pluralize(tabs.length, "tab")}.`);
        window.setTimeout(() => setCopyAnnounce(""), 1200);
      },
      () => {
        dispatch({
          type: "statusSet",
          status: { message: "Couldn't download tabs.", tone: "error" },
        });
      },
    );
  }

  // A trivial current window still gets the full UI when other windows are open,
  // so the All-windows toggle (and auto-switch) can offer consolidation.
  const isEmpty = data !== null && data.totalTabs <= 1 && !data.canUndo && data.windowCount <= 1;
  const mutationDisabled = pending || data?.recoveryRequired === true;
  const isErrorTone = status.tone === "error";
  const showScopeToggle = data !== null && data.windowCount > 1;
  const scopeGroups =
    extractScope === "all" ? (allWindows?.domainGroups ?? []) : (data?.domainGroups ?? []);
  const scopeScanning = extractScope === "all" && allWindows === null;
  const moveLabel =
    regexPreview.error.length === 0 && regexPreview.count > 0
      ? extractScope === "all"
        ? `Move ${pluralize(regexPreview.count, "tab")} from all windows`
        : `Move ${pluralize(regexPreview.count, "tab")} to new window`
      : "Move to new window";

  const dismissToast = (
    <button
      aria-label="Dismiss"
      className="toast-close"
      onClick={() => dispatch({ type: "statusSet", status: IDLE_STATUS })}
      type="button"
    >
      <IconClose />
    </button>
  );

  return (
    <main className="popup-shell">
      <header className="header">
        <div className="brand">
          <h1 className="app-name">Tab Sorter</h1>
          <p className="facts-line num">
            {data === null
              ? isErrorTone
                ? "Couldn't read this window."
                : "Reading this window…"
              : factsLine(data)}
          </p>
        </div>
        <button
          aria-label="Open settings"
          className="icon-btn"
          onClick={() => void browser.runtime.openOptionsPage()}
          type="button"
        >
          <IconGear />
        </button>
      </header>

      {data === null ? (
        <div className="popup-state">
          {isErrorTone ? (
            <div aria-live="assertive" className="toast is-error" role="alert">
              <IconWarning />
              <span className="toast-body">{status.message}</span>
            </div>
          ) : (
            <div aria-hidden="true" className="skeleton-layout">
              <div className="skeleton skeleton-hero" />
              <div className="skeleton-actions">
                <div className="skeleton skeleton-action" />
                <div className="skeleton skeleton-action" />
              </div>
              <div>
                <div className="skeleton skeleton-label" />
                {SKELETON_ROW_WIDTHS.map((width) => (
                  <div className="skeleton-row" key={width}>
                    <span className="skeleton skeleton-dot" />
                    <span className="skeleton-name">
                      <span className="skeleton skeleton-bar" style={{ width }} />
                    </span>
                    <span className="skeleton skeleton-count" />
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : isEmpty ? (
        <div className="popup-state">
          <div className="empty-block">
            <IconWindow className="empty-icon" />
            <span className="empty-title">Nothing to tidy</span>
            <span className="empty-sub">
              This window has {pluralize(data.totalTabs, "tab")}. Open a few more and Tab Sorter
              will find a shape worth grouping.
            </span>
          </div>
        </div>
      ) : (
        <div className="popup-body">
          <div className="popup-top">
            <div className="toast-slot">
              <div aria-live="assertive" role="alert">
                {isErrorTone ? (
                  <div className="toast is-error">
                    <IconWarning />
                    <span className="toast-body">{status.message}</span>
                    {dismissToast}
                  </div>
                ) : status.message.length === 0 && data.recoveryRequired ? (
                  <div className="toast is-error">
                    <IconWarning />
                    <span className="toast-body">
                      An interrupted change needs recovery. Press Recover to finish it.
                    </span>
                  </div>
                ) : null}
              </div>
              <div aria-live="polite" role="status">
                {status.tone === "success" ? (
                  <div className="toast">
                    <IconCheckCircle />
                    <span className="toast-body">
                      {status.message}
                      {status.dots !== undefined && status.dots.length > 0 ? (
                        <span aria-hidden="true" className="group-dots">
                          {status.dots.map((color, index) => (
                            <span className={`dot dot-${color}`} key={`${color}-${index}`} />
                          ))}
                        </span>
                      ) : null}
                    </span>
                    {dismissToast}
                  </div>
                ) : null}
              </div>
              {data.canUndo ? (
                <button
                  aria-keyshortcuts="Alt+Shift+Z"
                  className="undo-pill"
                  disabled={pending}
                  onClick={handleUndo}
                  type="button"
                >
                  <IconUndo />
                  {data.recoveryRequired ? "Recover" : "Undo"}
                  <kbd aria-hidden="true">{UNDO_KEYS}</kbd>
                </button>
              ) : null}
              {newWindowId !== undefined ? (
                <button
                  className="undo-pill"
                  onClick={() => void browser.windows.update(newWindowId, { focused: true })}
                  type="button"
                >
                  <IconWindow />
                  Show new window
                </button>
              ) : null}
            </div>

            <button
              aria-keyshortcuts="Alt+Shift+Space"
              autoFocus
              className={`hero-tidy${tidyPending ? " is-busy" : ""}`}
              disabled={mutationDisabled}
              onClick={handleTidy}
              title="Sort and group tabs by site"
              type="button"
            >
              {tidyPending ? <IconSpinner className="spin" /> : <IconTidy />}
              <span className="hero-title">
                {tidyPending ? "Tidying window…" : "Tidy this window"}
              </span>
              <kbd aria-hidden="true" className="hero-kbd">
                {TIDY_KEYS}
              </kbd>
            </button>

            <fieldset aria-label="Sort tabs" className="sort-row">
              <button
                aria-keyshortcuts="Alt+Shift+T"
                className="action-btn"
                disabled={mutationDisabled}
                onClick={() => handleSort("title")}
                type="button"
              >
                <IconSortAz />
                <span>Sort A to Z</span>
                <kbd aria-hidden="true">{SORT_TITLE_KEYS}</kbd>
              </button>
              <button
                className="action-btn"
                disabled={mutationDisabled}
                onClick={() => handleSort("domain")}
                type="button"
              >
                <IconSortSite />
                <span>Sort by site</span>
              </button>
            </fieldset>

            {data.duplicateCount > 0 ? (
              <div className="dedupe-stack">
                <button
                  aria-describedby={dedupeArmed ? "armed-hint" : undefined}
                  className={`dedupe-btn num${dedupeArmed ? " is-armed" : ""}`}
                  disabled={mutationDisabled}
                  onClick={handleDedupeClick}
                  type="button"
                >
                  <IconDuplicate className="dedupe-icon" />
                  <span className="dedupe-text">
                    Close {pluralize(data.duplicateCount, "duplicate")}
                    {dedupeArmed ? "?" : ""}
                  </span>
                  <span aria-hidden="true" className="dedupe-meta">
                    {dedupeArmed ? "Click to confirm" : "Keeps oldest"}
                  </span>
                </button>
                {dedupeArmed ? (
                  <p className="sr-only" id="armed-hint">
                    Keeps the oldest copy. Press again to confirm, or Esc to cancel.
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>

          <section aria-labelledby="sites-heading" className="sites">
            <div className="section-head">
              <h2 className="section-label" id="sites-heading">
                Move a site to a new window
              </h2>
              {showScopeToggle ? (
                <fieldset aria-label="Extract scope" className="scope-toggle">
                  <button
                    aria-pressed={extractScope === "window"}
                    className={`scope-chip${extractScope === "window" ? " is-selected" : ""}`}
                    disabled={pending}
                    onClick={() => dispatch({ type: "scopeChanged", scope: "window" })}
                    type="button"
                  >
                    This window
                  </button>
                  <button
                    aria-pressed={extractScope === "all"}
                    className={`scope-chip${extractScope === "all" ? " is-selected" : ""}`}
                    disabled={pending}
                    onClick={() => dispatch({ type: "scopeChanged", scope: "all" })}
                    type="button"
                  >
                    All windows
                  </button>
                </fieldset>
              ) : null}
            </div>
            {scopeScanning ? (
              <p className="sites-empty">Scanning all windows…</p>
            ) : scopeGroups.length === 0 ? (
              <p className="sites-empty">No movable tabs found.</p>
            ) : (
              <ul className="domain-list">
                {scopeGroups.map((group) => (
                  <li key={group.domain}>
                    <button
                      aria-label={`Move ${pluralize(group.count, "tab")} from ${siteLabel(group.domain)} to a new window`}
                      className="domain-row"
                      disabled={mutationDisabled}
                      onClick={() => handleDomainExtract(group)}
                      title={group.domain}
                      type="button"
                    >
                      <SiteIcon
                        domain={group.domain}
                        pageUrl={resolveGroupPageUrl(group, tabUrls)}
                      />
                      <span className={`domain-name${isBucket(group.domain) ? " muted" : ""}`}>
                        {siteLabel(group.domain)}
                      </span>
                      <IconOpenNew className="row-go" />
                      <span className={`count num${group.count > 1 ? " is-multi" : ""}`}>
                        {group.count}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <div className="more">
            <div className="more-row">
              <button
                aria-controls="pattern-panel"
                aria-expanded={openPanel === "pattern"}
                className="more-btn"
                onClick={() => handlePanelToggle("pattern")}
                type="button"
              >
                <IconFilter className="more-icon" />
                <span>Extract by pattern</span>
                <IconChevron className="chevron" />
              </button>
              <button
                aria-controls="export-panel"
                aria-expanded={openPanel === "export"}
                className="more-btn"
                onClick={() => handlePanelToggle("export")}
                type="button"
              >
                <IconExport className="more-icon" />
                <span>Export selected tabs</span>
                <IconChevron className="chevron" />
              </button>
            </div>

            <div className="panel" hidden={openPanel !== "pattern"} id="pattern-panel">
              <label className="sr-only" htmlFor="regex-input">
                Pattern
              </label>
              <input
                aria-describedby="match-count"
                aria-invalid={regexPreview.error.length > 0 || undefined}
                autoComplete="off"
                className={`regex-input${regexPreview.error.length > 0 ? " is-invalid" : ""}`}
                disabled={pending}
                id="regex-input"
                maxLength={MATCH_SAFETY_CAP}
                onChange={(event) =>
                  dispatch({ type: "regexSourceChanged", source: event.target.value })
                }
                placeholder="github|docs"
                ref={regexInputRef}
                spellCheck={false}
                value={regexSource}
              />
              <div className="flags-row">
                <button
                  aria-pressed={regexFlags.includes("i")}
                  className={`flag-chip${regexFlags.includes("i") ? " on" : ""}`}
                  disabled={pending}
                  onClick={() => dispatch({ type: "caseFlagToggled" })}
                  type="button"
                >
                  Case-insensitive
                </button>
                {data.prefs.regexPresets.map((preset) => (
                  <button
                    className="preset-chip"
                    disabled={pending}
                    key={`${preset.label}:${preset.source}:${preset.flags}`}
                    onClick={() =>
                      dispatch({
                        type: "presetApplied",
                        source: preset.source,
                        flags: preset.flags,
                      })
                    }
                    type="button"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              <div className="match-row">
                <p
                  className={`match-count num${regexPreview.error.length > 0 ? " is-invalid" : ""}`}
                  id="match-count"
                >
                  {regexPreview.error.length > 0
                    ? regexPreview.error
                    : regexSource.trim().length === 0
                      ? "Enter a pattern to preview matches."
                      : `Matches ${regexPreview.count} of ${scopeTabs.length} tabs${
                          extractScope === "all"
                            ? ` across ${pluralize(data.windowCount, "window")}`
                            : ""
                        }`}
                </p>
                <button
                  className="move-btn"
                  disabled={
                    mutationDisabled || regexPreview.error.length > 0 || regexPreview.count === 0
                  }
                  onClick={handleRegexExtract}
                  type="button"
                >
                  {moveLabel}
                </button>
              </div>
            </div>

            <div className="panel" hidden={openPanel !== "export"} id="export-panel">
              <div className="export-row">
                <fieldset aria-label="Copy format" className="format-group">
                  {COPY_FORMATS.map((option) => (
                    <button
                      aria-label={option.label}
                      aria-pressed={copyFormat === option.format}
                      className={`format-chip${copyFormat === option.format ? " is-selected" : ""}`}
                      disabled={pending}
                      key={option.format}
                      onClick={() => dispatch({ type: "copyFormatChanged", format: option.format })}
                      type="button"
                    >
                      {FORMAT_SHORT_LABELS[option.format]}
                    </button>
                  ))}
                </fieldset>
                <button
                  aria-label="Copy selected tabs"
                  className={`secondary-btn copy-btn${copyDone ? " is-copied" : ""}`}
                  disabled={pending}
                  onClick={handleCopy}
                  type="button"
                >
                  {copyDone ? <IconCheck /> : <IconCopy />}
                  {copyDone ? "Copied" : "Copy"}
                </button>
              </div>
              <fieldset aria-label="Download selected tabs" className="download-group">
                {DOWNLOAD_FORMATS.map((option) => (
                  <button
                    className="secondary-btn download-btn"
                    disabled={pending}
                    key={option.format}
                    onClick={() => handleDownload(option.format)}
                    type="button"
                  >
                    Download {option.label}
                  </button>
                ))}
              </fieldset>
            </div>
          </div>
          <span aria-live="polite" className="sr-only">
            {copyAnnounce}
          </span>
        </div>
      )}
    </main>
  );
}

export default App;
