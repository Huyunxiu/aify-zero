import type { ReactNode } from "react";
import { createContext, useContext } from "react";

/** The icon drawing that the prototype shows. */
export type IconStyle =
  | "line"
  | "line-duo"
  | "solid"
  | "solid-tint"
  | "current";

type IconEnvironment = {
  /** The selected drawing. */
  readonly style: IconStyle;
  /** Play every icon's hover motion, so a person can see it without hovering. */
  readonly playAll: boolean;
};

const IconEnvironmentContext = createContext<IconEnvironment>({
  playAll: false,
  style: "line",
});

export function IconEnvironmentProvider({
  children,
  playAll,
  style,
}: IconEnvironment & { readonly children: ReactNode }) {
  return (
    <IconEnvironmentContext.Provider value={{ playAll, style }}>
      {children}
    </IconEnvironmentContext.Provider>
  );
}

export const useIconEnvironment = (): IconEnvironment =>
  useContext(IconEnvironmentContext);
