import { invoke } from "@tauri-apps/api/core";

/** The system clipboard through the app (no WebView permission prompt). */
export const clip = {
  read: () => invoke<string>("clipboard_read").catch(() => ""),
  write: (text: string) => invoke<void>("clipboard_write", { text }).catch((e) => console.warn("copy", e)),
  /** What a terminal paste inserts: text, or files on this PC (Explorer copies, a picture saved as PNG). */
  paste: () => invoke<{ text?: string; files?: string[]; image?: boolean }>("clipboard_paste").catch(() => ({}) as { text?: string }),
};
