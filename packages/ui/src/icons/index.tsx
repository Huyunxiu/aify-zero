/**
 * The interface icons, in the Kubai line style.
 *
 * Each export keeps the name that the interface imported from Lucide. The
 * wrapper reads the Icon Style from the ThemeProvider, so one setting changes
 * every icon. The map uses the closest Kubai line icon where Lucide has no
 * same-named glyph.
 */
import {
  Activity as KubaiActivity,
  Archive as KubaiArchive,
  ArrowDown as KubaiArrowDown,
  ArrowLeft as KubaiArrowLeft,
  ArrowLeftRight as KubaiArrowLeftRight,
  ArrowRight as KubaiArrowRight,
  ArrowUpRight as KubaiArrowUpRight,
  BookOpen as KubaiBookOpen,
  Bot as KubaiBot,
  Brain as KubaiBrain,
  CalendarClock as KubaiCalendarClock,
  Check as KubaiCheck,
  ChevronDown as KubaiChevronDown,
  ChevronLeft as KubaiChevronLeft,
  ChevronRight as KubaiChevronRight,
  ChevronUp as KubaiChevronUp,
  ChevronsUpDown as KubaiChevronsUpDown,
  CircleAlert as KubaiCircleAlert,
  CircleCheck as KubaiCircleCheck,
  CircleHelp as KubaiCircleHelp,
  CircleSlash as KubaiCircleSlash,
  CircleStop as KubaiCircleStop,
  CircleX as KubaiCircleX,
  Clock as KubaiClock,
  Coins as KubaiCoins,
  Copy as KubaiCopy,
  CornerDownLeft as KubaiCornerDownLeft,
  CornerRightDown as KubaiCornerRightDown,
  Download as KubaiDownload,
  ExternalLink as KubaiExternalLink,
  Eye as KubaiEye,
  EyeOff as KubaiEyeOff,
  Filter as KubaiFilter,
  FileDiff as KubaiFileDiff,
  FilePlus as KubaiFilePlus,
  FileSpreadsheet as KubaiFileSpreadsheet,
  FileText as KubaiFileText,
  Film as KubaiFilm,
  Folder as KubaiFolder,
  FolderOpen as KubaiFolderOpen,
  FolderPlus as KubaiFolderPlus,
  FolderSearch as KubaiFolderSearch,
  Gauge as KubaiGauge,
  Globe as KubaiGlobe,
  Image as KubaiImage,
  Images as KubaiImages,
  Info as KubaiInfo,
  KeyRound as KubaiKeyRound,
  Keyboard as KubaiKeyboard,
  Layers as KubaiLayers,
  LayoutGrid as KubaiLayoutGrid,
  List as KubaiList,
  ListChecks as KubaiListChecks,
  ListTree as KubaiListTree,
  LoaderCircle as KubaiLoaderCircle,
  Lock as KubaiLock,
  LogOut as KubaiLogOut,
  Maximize as KubaiMaximize,
  MessageSquare as KubaiMessageSquare,
  MessagesSquare as KubaiMessagesSquare,
  Minimize as KubaiMinimize,
  MoreHorizontal as KubaiMoreHorizontal,
  MoreVertical as KubaiMoreVertical,
  Music2 as KubaiMusic2,
  Package as KubaiPackage,
  Palette as KubaiPalette,
  PanelRight as KubaiPanelRight,
  Paperclip as KubaiPaperclip,
  Pause as KubaiPause,
  Pencil as KubaiPencil,
  PencilLine as KubaiPencilLine,
  Pin as KubaiPin,
  Play as KubaiPlay,
  Plug as KubaiPlug,
  PlugZap as KubaiPlugZap,
  PlusSmall as KubaiPlusSmall,
  Presentation as KubaiPresentation,
  Puzzle as KubaiPuzzle,
  RotateCcw as KubaiRotateCcw,
  RotateCw as KubaiRotateCw,
  Rows as KubaiRows,
  Search as KubaiSearch,
  Send as KubaiSend,
  Settings as KubaiSettings,
  ShieldCheck as KubaiShieldCheck,
  ShieldOff as KubaiShieldOff,
  ShieldQuestionMark as KubaiShieldQuestionMark,
  Sidebar as KubaiSidebar,
  Sliders as KubaiSliders,
  Sparkles as KubaiSparkles,
  Split as KubaiSplit,
  SquareActivity as KubaiSquareActivity,
  SquareTerminal as KubaiSquareTerminal,
  Table as KubaiTable,
  Trash as KubaiTrash,
  TriangleAlert as KubaiTriangleAlert,
  Type as KubaiType,
  UserCog as KubaiUserCog,
  Users as KubaiUsers,
  Video as KubaiVideo,
  WrapText as KubaiWrapText,
  Wrench as KubaiWrench,
  XSmall as KubaiXSmall,
  Zap as KubaiZap,
  ZoomIn as KubaiZoomIn,
  ZoomOut as KubaiZoomOut,
} from "kubai-icons-react/line";

import { createIcon } from "./icon";

export type { IconComponent, IconProps } from "./icon";

/**
 * Kubai draws the chevron glyphs larger than the other icons. These view boxes
 * scale the glyphs to the same optical size; the stroke keeps the interface
 * line weight at the rendered size.
 */
const CHEVRON_OPTIONS = {
  strokeWidth: 2,
  viewBox: "-4 -4 32 32",
} as const;

const CHEVRONS_UP_DOWN_OPTIONS = {
  strokeWidth: 1.75,
  viewBox: "-2 -2 28 28",
} as const;

export const ActivityIcon = createIcon("ActivityIcon", KubaiActivity);
export const AlertTriangleIcon = createIcon(
  "AlertTriangleIcon",
  KubaiTriangleAlert
);
export const ArchiveIcon = createIcon("ArchiveIcon", KubaiArchive);
export const ArchiveRestoreIcon = createIcon(
  "ArchiveRestoreIcon",
  KubaiArchive
);
export const ArrowDownIcon = createIcon("ArrowDownIcon", KubaiArrowDown);
export const ArrowLeftIcon = createIcon("ArrowLeftIcon", KubaiArrowLeft);
export const ArrowRightIcon = createIcon("ArrowRightIcon", KubaiArrowRight);
export const ArrowRightLeftIcon = createIcon(
  "ArrowRightLeftIcon",
  KubaiArrowLeftRight
);
export const ArrowUpRightIcon = createIcon(
  "ArrowUpRightIcon",
  KubaiArrowUpRight
);
export const Bolt = createIcon("Bolt", KubaiZap);
export const BookOpen = createIcon("BookOpen", KubaiBookOpen);
export const BookOpenIcon = createIcon("BookOpenIcon", KubaiBookOpen);
export const BotIcon = createIcon("BotIcon", KubaiBot);
export const BrainCircuitIcon = createIcon("BrainCircuitIcon", KubaiBrain);
export const BrainIcon = createIcon("BrainIcon", KubaiBrain);
export const CalendarClockIcon = createIcon(
  "CalendarClockIcon",
  KubaiCalendarClock
);
export const CheckIcon = createIcon("CheckIcon", KubaiCheck);
export const ChevronDown = createIcon(
  "ChevronDown",
  KubaiChevronDown,
  CHEVRON_OPTIONS
);
export const ChevronDownIcon = createIcon(
  "ChevronDownIcon",
  KubaiChevronDown,
  CHEVRON_OPTIONS
);
export const ChevronLeft = createIcon(
  "ChevronLeft",
  KubaiChevronLeft,
  CHEVRON_OPTIONS
);
export const ChevronLeftIcon = createIcon(
  "ChevronLeftIcon",
  KubaiChevronLeft,
  CHEVRON_OPTIONS
);
export const ChevronRight = createIcon(
  "ChevronRight",
  KubaiChevronRight,
  CHEVRON_OPTIONS
);
export const ChevronRightIcon = createIcon(
  "ChevronRightIcon",
  KubaiChevronRight,
  CHEVRON_OPTIONS
);
export const ChevronUpIcon = createIcon(
  "ChevronUpIcon",
  KubaiChevronUp,
  CHEVRON_OPTIONS
);
export const ChevronsUpDownIcon = createIcon(
  "ChevronsUpDownIcon",
  KubaiChevronsUpDown,
  CHEVRONS_UP_DOWN_OPTIONS
);
export const CircleAlertIcon = createIcon("CircleAlertIcon", KubaiCircleAlert);
export const CircleCheckIcon = createIcon("CircleCheckIcon", KubaiCircleCheck);
export const CircleHelpIcon = createIcon("CircleHelpIcon", KubaiCircleHelp);
export const CircleSlashIcon = createIcon("CircleSlashIcon", KubaiCircleSlash);
export const CircleStopIcon = createIcon("CircleStopIcon", KubaiCircleStop);
export const CircleXIcon = createIcon("CircleXIcon", KubaiCircleX);
export const ClockIcon = createIcon("ClockIcon", KubaiClock);
export const CoinsIcon = createIcon("CoinsIcon", KubaiCoins);
export const CopyIcon = createIcon("CopyIcon", KubaiCopy);
export const CornerDownLeftIcon = createIcon(
  "CornerDownLeftIcon",
  KubaiCornerDownLeft
);
export const CornerRightDownIcon = createIcon(
  "CornerRightDownIcon",
  KubaiCornerRightDown
);
export const DownloadIcon = createIcon("DownloadIcon", KubaiDownload);
export const EllipsisIcon = createIcon("EllipsisIcon", KubaiMoreHorizontal);
export const EllipsisVerticalIcon = createIcon(
  "EllipsisVerticalIcon",
  KubaiMoreVertical
);
export const ExternalLinkIcon = createIcon(
  "ExternalLinkIcon",
  KubaiExternalLink
);
export const Eye = createIcon("Eye", KubaiEye);
export const EyeIcon = createIcon("EyeIcon", KubaiEye);
export const EyeOff = createIcon("EyeOff", KubaiEyeOff);
export const FilterIcon = createIcon("FilterIcon", KubaiFilter);
export const FileDiffIcon = createIcon("FileDiffIcon", KubaiFileDiff);
export const FilePenIcon = createIcon("FilePenIcon", KubaiPencilLine);
export const FilePlusIcon = createIcon("FilePlusIcon", KubaiFilePlus);
export const FileSpreadsheetIcon = createIcon(
  "FileSpreadsheetIcon",
  KubaiFileSpreadsheet
);
export const FileTextIcon = createIcon("FileTextIcon", KubaiFileText);
export const FilmIcon = createIcon("FilmIcon", KubaiFilm);
export const FolderIcon = createIcon("FolderIcon", KubaiFolder);
export const FolderOpenIcon = createIcon("FolderOpenIcon", KubaiFolderOpen);
export const FolderPlusIcon = createIcon("FolderPlusIcon", KubaiFolderPlus);
export const FolderSearchIcon = createIcon(
  "FolderSearchIcon",
  KubaiFolderSearch
);
export const FolderTreeIcon = createIcon("FolderTreeIcon", KubaiListTree);
export const GaugeIcon = createIcon("GaugeIcon", KubaiGauge);
export const GlobeIcon = createIcon("GlobeIcon", KubaiGlobe);
export const ImageIcon = createIcon("ImageIcon", KubaiImage);
export const ImagesIcon = createIcon("ImagesIcon", KubaiImages);
export const InfoIcon = createIcon("InfoIcon", KubaiInfo);
export const KeyRound = createIcon("KeyRound", KubaiKeyRound);
export const Keyboard = createIcon("Keyboard", KubaiKeyboard);
export const LayersIcon = createIcon("LayersIcon", KubaiLayers);
export const LayoutGridIcon = createIcon("LayoutGridIcon", KubaiLayoutGrid);
export const ListChecksIcon = createIcon("ListChecksIcon", KubaiListChecks);
export const ListIcon = createIcon("ListIcon", KubaiList);
export const Loader2Icon = createIcon("Loader2Icon", KubaiLoaderCircle);
export const LoaderCircleIcon = createIcon(
  "LoaderCircleIcon",
  KubaiLoaderCircle
);
export const LockIcon = createIcon("LockIcon", KubaiLock);
export const LogOut = createIcon("LogOut", KubaiLogOut);
export const Maximize2Icon = createIcon("Maximize2Icon", KubaiMaximize);
export const MessageSquareIcon = createIcon(
  "MessageSquareIcon",
  KubaiMessageSquare
);
export const MessagesSquareIcon = createIcon(
  "MessagesSquareIcon",
  KubaiMessagesSquare
);
export const Minimize2Icon = createIcon("Minimize2Icon", KubaiMinimize);
export const MoreHorizontalIcon = createIcon(
  "MoreHorizontalIcon",
  KubaiMoreHorizontal
);
export const Music2Icon = createIcon("Music2Icon", KubaiMusic2);
export const Package = createIcon("Package", KubaiPackage);
export const PackageIcon = createIcon("PackageIcon", KubaiPackage);
export const Palette = createIcon("Palette", KubaiPalette);
export const PanelLeftIcon = createIcon("PanelLeftIcon", KubaiSidebar);
export const PanelRightIcon = createIcon("PanelRightIcon", KubaiPanelRight);
export const PaperclipIcon = createIcon("PaperclipIcon", KubaiPaperclip);
export const PauseIcon = createIcon("PauseIcon", KubaiPause);
export const Pencil = createIcon("Pencil", KubaiPencil);
export const PencilIcon = createIcon("PencilIcon", KubaiPencil);
export const PencilLineIcon = createIcon("PencilLineIcon", KubaiPencilLine);
export const PinIcon = createIcon("PinIcon", KubaiPin);
export const PlayIcon = createIcon("PlayIcon", KubaiPlay);
export const Plug = createIcon("Plug", KubaiPlug);
export const PlugIcon = createIcon("PlugIcon", KubaiPlug);
export const PlugZap = createIcon("PlugZap", KubaiPlugZap);
export const PlusIcon = createIcon("PlusIcon", KubaiPlusSmall);
export const PresentationIcon = createIcon(
  "PresentationIcon",
  KubaiPresentation
);
export const PuzzleIcon = createIcon("PuzzleIcon", KubaiPuzzle);
export const RefreshCw = createIcon("RefreshCw", KubaiRotateCw);
export const RefreshCwIcon = createIcon("RefreshCwIcon", KubaiRotateCw);
export const RotateCcwIcon = createIcon("RotateCcwIcon", KubaiRotateCcw);
export const RotateCwIcon = createIcon("RotateCwIcon", KubaiRotateCw);
export const Rows3Icon = createIcon("Rows3Icon", KubaiRows);
export const SearchIcon = createIcon("SearchIcon", KubaiSearch);
export const SendIcon = createIcon("SendIcon", KubaiSend);
export const Settings2Icon = createIcon("Settings2Icon", KubaiSliders);
export const SettingsIcon = createIcon("SettingsIcon", KubaiSettings);
export const ShieldCheckIcon = createIcon("ShieldCheckIcon", KubaiShieldCheck);
export const ShieldOffIcon = createIcon("ShieldOffIcon", KubaiShieldOff);
export const ShieldQuestionIcon = createIcon(
  "ShieldQuestionIcon",
  KubaiShieldQuestionMark
);
export const SparklesIcon = createIcon("SparklesIcon", KubaiSparkles);
export const SplitIcon = createIcon("SplitIcon", KubaiSplit);
export const SquareActivityIcon = createIcon(
  "SquareActivityIcon",
  KubaiSquareActivity
);
export const SquareTerminalIcon = createIcon(
  "SquareTerminalIcon",
  KubaiSquareTerminal
);
export const Table2Icon = createIcon("Table2Icon", KubaiTable);
export const TableIcon = createIcon("TableIcon", KubaiTable);
export const TextIcon = createIcon("TextIcon", KubaiType);
export const Trash = createIcon("Trash", KubaiTrash);
export const Trash2Icon = createIcon("Trash2Icon", KubaiTrash);
export const TrashIcon = createIcon("TrashIcon", KubaiTrash);
export const TriangleAlertIcon = createIcon(
  "TriangleAlertIcon",
  KubaiTriangleAlert
);
export const UserCog = createIcon("UserCog", KubaiUserCog);
export const UsersIcon = createIcon("UsersIcon", KubaiUsers);
export const VideoIcon = createIcon("VideoIcon", KubaiVideo);
export const WrapTextIcon = createIcon("WrapTextIcon", KubaiWrapText);
export const WrenchIcon = createIcon("WrenchIcon", KubaiWrench);
export const X = createIcon("X", KubaiXSmall);
export const XIcon = createIcon("XIcon", KubaiXSmall);
export const ZoomInIcon = createIcon("ZoomInIcon", KubaiZoomIn);
export const ZoomOutIcon = createIcon("ZoomOutIcon", KubaiZoomOut);
