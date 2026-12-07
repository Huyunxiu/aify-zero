import { useReducedMotion as useMotionReducedMotion } from "motion/react";

/** Tells whether the operating system asks for less motion. */
export const useReducedMotion = (): boolean =>
  useMotionReducedMotion() ?? false;
