// Turn a DOM KeyboardEvent into the key object `client.key` takes.
// See "client.key" in the server's API docs (/llms.txt).

export type RexKey = {
  key: string;
  mods: string;
  consumed_mods: string;
  text: string;
  unshifted_codepoint: number;
  composing: boolean;
  action: "press" | "release" | "repeat";
};

const KNOWN = new Set(
  (
    "backquote backslash bracket_left bracket_right comma digit_0 digit_1 digit_2 digit_3 digit_4 digit_5 " +
    "digit_6 digit_7 digit_8 digit_9 equal intl_backslash intl_ro intl_yen minus period quote semicolon slash " +
    "alt_left alt_right backspace caps_lock context_menu control_left control_right enter meta_left meta_right " +
    "shift_left shift_right space tab convert kana_mode non_convert delete end help home insert page_down page_up " +
    "arrow_down arrow_left arrow_right arrow_up num_lock numpad_0 numpad_1 numpad_2 numpad_3 numpad_4 numpad_5 " +
    "numpad_6 numpad_7 numpad_8 numpad_9 numpad_add numpad_backspace numpad_clear numpad_clear_entry numpad_comma " +
    "numpad_decimal numpad_divide numpad_enter numpad_equal numpad_multiply numpad_paren_left numpad_paren_right " +
    "numpad_subtract numpad_separator escape f1 f2 f3 f4 f5 f6 f7 f8 f9 f10 f11 f12 f13 f14 f15 f16 f17 f18 f19 " +
    "f20 f21 f22 f23 f24 fn fn_lock print_screen scroll_lock pause browser_back browser_favorites browser_forward " +
    "browser_home browser_refresh browser_search browser_stop eject launch_app_1 launch_app_2 launch_mail " +
    "media_play_pause media_select media_stop media_track_next media_track_previous power sleep audio_volume_down " +
    "audio_volume_mute audio_volume_up wake_up copy cut paste"
  )
    .split(" ")
    .concat("abcdefghijklmnopqrstuvwxyz".split("").map((c) => `key_${c}`)),
);

/** W3C `code` ("KeyA", "ArrowUp", "Numpad1", "F12", "LaunchApp1") -> snake_case name. */
export function codeName(code: string): string {
  if (/^F\d+$/.test(code)) return code.toLowerCase();
  const name = code
    .replace(/([a-z])([A-Z0-9])/g, "$1_$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1_$2")
    .toLowerCase();
  return KNOWN.has(name) ? name : "unidentified";
}

// What each physical key types without shift on a US layout.
const UNSHIFTED: Record<string, string> = {
  backquote: "`", minus: "-", equal: "=", bracket_left: "[", bracket_right: "]", backslash: "\\",
  semicolon: ";", quote: "'", comma: ",", period: ".", slash: "/", space: " ", intl_backslash: "\\",
};

function unshifted(name: string, e: KeyboardEvent): number {
  if (name.startsWith("key_")) return name.charCodeAt(4);
  if (name.startsWith("digit_")) return name.charCodeAt(6);
  if (UNSHIFTED[name]) return UNSHIFTED[name].codePointAt(0)!;
  // Other layouts: the key's own lowercase character when it types one.
  if ([...e.key].length === 1 && !e.shiftKey) return e.key.toLowerCase().codePointAt(0) ?? 0;
  return 0;
}

function join(parts: (string | false)[]) {
  return parts.filter(Boolean).join("+");
}

export function toRexKey(e: KeyboardEvent): RexKey {
  const name = codeName(e.code);
  const altGr = e.getModifierState("AltGraph");
  const ctrl = e.ctrlKey && !altGr;
  const alt = e.altKey && !altGr;
  const printable = [...e.key].length === 1;
  // Text only for keys that type a character; ctrl/alt combos are encoded by
  // the terminal from key + mods instead.
  const text = printable && !ctrl && !alt ? e.key : "";
  const mods = join([
    e.shiftKey && "shift",
    (e.ctrlKey || altGr) && "ctrl",
    (e.altKey || altGr) && "alt",
    e.metaKey && "super",
    e.getModifierState("CapsLock") && "caps_lock",
    e.getModifierState("NumLock") && "num_lock",
  ]);
  const consumed = text
    ? join([e.shiftKey && "shift", altGr && "ctrl", altGr && "alt"])
    : "";
  return {
    key: name,
    mods,
    consumed_mods: consumed,
    text,
    unshifted_codepoint: unshifted(name, e),
    composing: false,
    action: e.type === "keyup" ? "release" : e.repeat ? "repeat" : "press",
  };
}

/** Composed text (IME, emoji picker) sent as one key that types it. */
export function textKey(text: string): RexKey {
  return {
    key: "unidentified",
    mods: "",
    consumed_mods: "",
    text,
    unshifted_codepoint: 0,
    composing: false,
    action: "press",
  };
}
