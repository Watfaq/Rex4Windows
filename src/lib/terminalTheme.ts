// xterm.js color themes matching the app's light/dark tokens (--bg-term in ui/tokens.css).
import type { ITheme } from "@xterm/xterm";

export const darkTerminal: ITheme = {
  background: "#181818",
  foreground: "#d6d6d6",
  cursor: "#e8e8e8",
  cursorAccent: "#181818",
  selectionBackground: "rgba(96, 205, 255, 0.30)",
  selectionInactiveBackground: "rgba(255, 255, 255, 0.14)",
  scrollbarSliderBackground: "rgba(255, 255, 255, 0.16)",
  scrollbarSliderHoverBackground: "rgba(255, 255, 255, 0.28)",
  scrollbarSliderActiveBackground: "rgba(255, 255, 255, 0.36)",
  black: "#0c0c0c",
  red: "#e5534b",
  green: "#57ab5a",
  yellow: "#c69026",
  blue: "#539bf5",
  magenta: "#b083f0",
  cyan: "#39c5cf",
  white: "#cccccc",
  brightBlack: "#767676",
  brightRed: "#ff7b72",
  brightGreen: "#7ee787",
  brightYellow: "#e3b341",
  brightBlue: "#79c0ff",
  brightMagenta: "#d2a8ff",
  brightCyan: "#56d4dd",
  brightWhite: "#f2f2f2",
};

export const lightTerminal: ITheme = {
  background: "#fcfcfc",
  foreground: "#1f1f1f",
  cursor: "#1f1f1f",
  cursorAccent: "#fcfcfc",
  selectionBackground: "rgba(0, 95, 184, 0.20)",
  selectionInactiveBackground: "rgba(0, 0, 0, 0.08)",
  scrollbarSliderBackground: "rgba(0, 0, 0, 0.18)",
  scrollbarSliderHoverBackground: "rgba(0, 0, 0, 0.30)",
  scrollbarSliderActiveBackground: "rgba(0, 0, 0, 0.40)",
  black: "#1f2328",
  red: "#c42b1c",
  green: "#0f7b0f",
  yellow: "#9d5d00",
  blue: "#005fb8",
  magenta: "#8a3ec7",
  cyan: "#0e7a8a",
  white: "#57606a",
  brightBlack: "#57606a",
  brightRed: "#d13438",
  brightGreen: "#13a10e",
  brightYellow: "#8a6100",
  brightBlue: "#0078d4",
  brightMagenta: "#a259d9",
  brightCyan: "#0b8fa3",
  brightWhite: "#6e7781",
};

export const terminalTheme = (t: "light" | "dark") => (t === "light" ? lightTerminal : darkTerminal);

/** Programs pick colors for dark backgrounds; on light ones xterm nudges them to stay readable. */
export const minimumContrast = (t: "light" | "dark") => (t === "light" ? 4.5 : 1);
