import type { ArtifactKind } from "@workspace/agent-client";
import {
  FileSpreadsheetIcon,
  FileTextIcon,
  FilmIcon,
  GlobeIcon,
  ImageIcon,
  ImagesIcon,
  PackageIcon,
  PresentationIcon,
} from "@workspace/ui/icons";

/** Semantic icon representing one Artifact presentation kind. */
export function ArtifactKindIcon({
  kind,
  className = "size-4",
}: {
  readonly kind: ArtifactKind;
  readonly className?: string;
}) {
  switch (kind) {
    case "image": {
      return <ImageIcon className={className} />;
    }
    case "gallery": {
      return <ImagesIcon className={className} />;
    }
    case "html": {
      return <GlobeIcon className={className} />;
    }
    case "video": {
      return <FilmIcon className={className} />;
    }
    case "markdown":
    case "pdf":
    case "file": {
      return <FileTextIcon className={className} />;
    }
    case "csv": {
      return <FileSpreadsheetIcon className={className} />;
    }
    case "office": {
      return <PresentationIcon className={className} />;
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
