import { useEffect } from "react";

/**
 * Show a dialog without an entrance when the input or the reader asks for it.
 *
 * The primitive animates the popup and the backdrop. The backdrop sits in the
 * portal, outside the popup, so a body attribute lets one stylesheet stop both.
 */
export const useInstantDialog = (open: boolean, instant: boolean): void => {
  useEffect(() => {
    if (!(open && instant)) {
      return;
    }

    document.body.dataset.noticeInstant = "";

    return () => {
      delete document.body.dataset.noticeInstant;
    };
  }, [instant, open]);
};
