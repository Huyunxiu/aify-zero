/**
 * The stroke every icon line draws, in the icon's own 24-unit grid.
 *
 * Lucide icons take it through `LucideProvider` in `ThemeProvider`; an icon that
 * passes its own `strokeWidth` keeps that value. A hand-drawn icon reads the
 * same constant, so the interface has one line weight.
 *
 * It scales with the rendered size: at 16px it appears at two thirds of this
 * number.
 */
export const ICON_STROKE_WIDTH = 1.5;
