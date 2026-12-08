// App-wide keyboard shortcuts. They're caught on the window in the capture
// phase, so a focused terminal never sees (or sends) them.
//
//   const off = shortcut("Ctrl+,", openSettings);
//   shortcut("Ctrl+Shift+P", openPalette);
//
// Keys: modifiers in the order Ctrl+Alt+Shift+Win, then the key as printed
// without Shift ("A", "1", ",", "F5", "Tab", "PageUp"...).

const map = new Map<string, () => void>();

const CODE: Record<string, string> = {
  Comma: ",", Period: ".", Slash: "/", Backslash: "\\", Semicolon: ";", Quote: "'",
  BracketLeft: "[", BracketRight: "]", Minus: "-", Equal: "=", Backquote: "`", Space: "Space",
};

export function keyOf(e: KeyboardEvent): string {
  let k: string;
  if (/^Key[A-Z]$/.test(e.code)) k = e.code.slice(3);
  else if (/^Digit\d$/.test(e.code)) k = e.code.slice(5);
  else k = CODE[e.code] ?? (e.key.length === 1 ? e.key.toUpperCase() : e.key);
  const mods = [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Win"].filter(Boolean);
  return [...mods, k].join("+");
}

function normalize(keys: string) {
  const parts = keys.split(/\+(?!$)/).map((p) => p.trim());
  const key = parts.pop()!;
  const has = (m: string) => parts.some((p) => p.toLowerCase() === m.toLowerCase());
  const mods = ["Ctrl", "Alt", "Shift", "Win"].filter(has);
  return [...mods, key.length === 1 ? key.toUpperCase() : key].join("+");
}

let installed = false;
function install() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.isComposing) return;
      const run = map.get(keyOf(e));
      if (run) {
        e.preventDefault();
        e.stopPropagation();
        run();
      }
    },
    true,
  );
}

/** Register a shortcut; returns a function that removes it. */
export function shortcut(keys: string, run: () => void): () => void {
  install();
  const k = normalize(keys);
  map.set(k, run);
  return () => {
    if (map.get(k) === run) map.delete(k);
  };
}
