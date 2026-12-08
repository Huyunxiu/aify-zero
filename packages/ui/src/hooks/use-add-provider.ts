import { useNavigate } from "@tanstack/react-router";
import * as React from "react";

/**
 * The action that sends the reader to a new provider.
 *
 * The empty model picker calls it after it closes its popup. The provider
 * settings screen reads `add` from the address and opens its create dialog, so
 * the picker does not need to know that screen.
 */
export function useAddProvider(): () => void {
  const navigate = useNavigate();

  return React.useCallback(() => {
    void navigate({ search: { add: 1 }, to: "/settings/provider" });
  }, [navigate]);
}
