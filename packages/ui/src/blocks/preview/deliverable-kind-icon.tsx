import type { DeliverableKind } from "@workspace/agent-client";
import {
  FileSpreadsheetIcon,
  FileTextIcon,
  FilmIcon,
  ImageIcon,
  Music2Icon,
  PackageIcon,
  PresentationIcon,
  SquareTerminalIcon,
} from "@workspace/ui/icons";

/** Semantic icon representing one of the 9 OS-aligned Deliverable categories. */
export function DeliverableKindIcon({
  kind,
  className = "size-4",
}: {
  readonly kind: DeliverableKind;
  readonly className?: string;
}) {
  switch (kind) {
    case "image": {
      return <ImageIcon className={className} />;
    }
    case "audio": {
      return <Music2Icon className={className} />;
    }
    case "video": {
      return <FilmIcon className={className} />;
    }
    case "document":
    case "file": {
      return <FileTextIcon className={className} />;
    }
    case "spreadsheet": {
      return <FileSpreadsheetIcon className={className} />;
    }
    case "presentation": {
      return <PresentationIcon className={className} />;
    }
    case "code": {
      return <SquareTerminalIcon className={className} />;
    }
    case "bundle": {
      return <PackageIcon className={className} />;
    }
    default: {
      const unhandled: never = kind;
      return unhandled;
    }
  }
}
