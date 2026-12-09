import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import { mountTypeCase, TYPE_CASE_VALUE } from "./host";

/**
 * The hairline "type case" that fills the empty model picker.
 *
 * The box carries the name, the aspect ratio, and the plate colour of the
 * popover; the drawing and its listeners live only while the box is mounted.
 */
export function TypeCaseIllustration() {
  const { t } = useTranslation();
  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const stage = stageRef.current;
    if (stage === null) {
      return;
    }

    const figure = mountTypeCase(stage, TYPE_CASE_VALUE);
    return () => {
      figure.destroy();
    };
  }, []);

  return (
    <div
      aria-label={t("modelSelect.typeCaseMeans")}
      className="mx-auto aspect-[5/4] w-[280px] max-w-full [--hairline-plate:var(--popover)]"
      data-hairline="type-case"
      ref={stageRef}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- An <img> cannot hold the svg this box mounts.
      role="img"
    />
  );
}
