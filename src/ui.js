import {
  createIcons,
  Music2,
  BookOpen,
  SlidersHorizontal,
  Upload,
  Sparkles,
  Play,
  Pause,
  RotateCcw,
  SkipBack,
  Volume2,
  ChevronDown,
  ArrowUpRight,
  Plus,
  X,
  Check,
  Search,
  Download,
  Repeat2,
  LoaderCircle,
  Headphones,
  Piano,
  Guitar,
  ArrowLeft,
  ExternalLink,
  Trash2,
  FileMusic,
  CheckCircle2,
  CircleHelp,
  PanelLeftClose,
  PanelTop,
  PanelLeft,
  Maximize2,
  Minimize2,
  AudioLines,
  FileAudio,
  Printer,
  Gauge,
  Hand,
  ListMusic,
  Pencil,
  Heart,
  MessageCircle,
  ScanLine,
  UserRound,
  ChevronRight,
  CirclePlay,
  Library,
  Flag,
  Ban,
  ShieldCheck,
  Music,
  ArrowRight,
  RefreshCw,
  CloudOff,
  MicVocal,
  CirclePause,
  Square,
  FilePlus2,
  Disc3,
} from "lucide";
const icons = {
  Music2,
  BookOpen,
  SlidersHorizontal,
  Upload,
  Sparkles,
  Play,
  Pause,
  RotateCcw,
  SkipBack,
  Volume2,
  ChevronDown,
  ArrowUpRight,
  Plus,
  X,
  Check,
  Search,
  Download,
  Repeat2,
  LoaderCircle,
  Headphones,
  Piano,
  Guitar,
  ArrowLeft,
  ExternalLink,
  Trash2,
  FileMusic,
  CheckCircle2,
  CircleHelp,
  PanelLeftClose,
  PanelTop,
  PanelLeft,
  Maximize2,
  Minimize2,
  AudioLines,
  FileAudio,
  Printer,
  Gauge,
  Hand,
  ListMusic,
  Pencil,
  Heart,
  MessageCircle,
  ScanLine,
  UserRound,
  ChevronRight,
  CirclePlay,
  Library,
  Flag,
  Ban,
  ShieldCheck,
  Music,
  ArrowRight,
  RefreshCw,
  CloudOff,
  MicVocal,
  CirclePause,
  Square,
  FilePlus2,
  Disc3,
};
export const $ = (selector, root = document) => root.querySelector(selector);
// Playback follow-scrolling jumps instead of gliding when the viewer asks for less motion.
export const scrollBehavior = () =>
  globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ? "auto"
    : "smooth";
export const $$ = (selector, root = document) => [
  ...root.querySelectorAll(selector),
];
import { escapeHTML as esc } from "./html.js";
export { esc };
export const icon = (name, cls = "") =>
  '<i data-lucide="' + name + '" class="' + cls + '"></i>';
export const refreshIcons = () => {
  if (!document.querySelector("i[data-lucide]")) return;
  createIcons({ icons, attrs: { "stroke-width": 1.7 } });
  // Lucide keeps its input marker on the output SVG. Leave previously
  // rendered controls alone when one transport icon or dialog changes.
  for (const svg of document.querySelectorAll("svg[data-lucide]"))
    svg.removeAttribute("data-lucide");
};
export const read = (key, fallback) => {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
};
export function savePreference(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Browsing, transcription and practice still work without storage.
  }
}
