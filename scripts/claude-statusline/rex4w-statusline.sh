#!/bin/sh
# Claude Code's statusLine command, for Rex4Windows' usage meter (installed and removed in its
# Settings, Claude usage). Claude Code gives it JSON on stdin; the account's official 5-hour and
# weekly use (rate_limits) is kept in rex4w-usage.json beside this script, and nothing else. Then
# the status line the user had before, if any (its command is in rex4w-statusline.orig), gets the
# same input and its output is shown. No credentials are read and nothing is sent anywhere.
case $0 in */*) D=${0%/*} ;; *) D=. ;; esac
J=$(cat)
O="$D/rex4w-usage.json"
case $J in
*'"rate_limits"'*)
  # A window only fills up, so in the same window the higher number is the newer one: a session
  # left idle still has old numbers, and they don't replace newer ones.
  printf '%s\n' "$J" | awk -v now="$(date +%s)" -v host="$(uname -n)" '
    function win(s, k) { return match(s, "\"" k "\"[ \t]*:[ \t]*[{][^{}]*[}]") ? substr(s, RSTART, RLENGTH) : "" }
    function num(s, k,  t) {
      if (!match(s, "\"" k "\"[ \t]*:[ \t]*[0-9][0-9.]*")) return ""
      t = substr(s, RSTART, RLENGTH); sub(/^.*:[ \t]*/, "", t); return t
    }
    function pick(k,  n, o, np, nr, op, or, at) {
      n = win(new, k); o = win(old, k); at = now
      np = num(n, "used_percentage"); nr = num(n, "resets_at"); sub(/[.].*/, "", nr)
      op = num(o, "used_percentage"); or = num(o, "resets_at")
      if (op != "" && or != "" && (np == "" || nr == "" || nr + 0 < or - 120 || (nr + 0 <= or + 120 && np + 0 < op + 0))) {
        np = op; nr = or; at = num(o, "at")
      }
      if (np == "" || nr == "") return ""
      return ",\"" k "\":{\"used_percentage\":" np ",\"resets_at\":" nr ",\"at\":" (at == "" ? 0 : at) "}"
    }
    { new = new " " $0 }
    END {
      while ((getline l < ARGV2) > 0) old = old " " l
      new = substr(new, index(new, "\"rate_limits\""))
      r = pick("five_hour") pick("seven_day")
      gsub(/[^A-Za-z0-9._-]/, "", host)
      if (r != "") print "{\"host\":\"" host "\"" r "}"
    }' ARGV2="$O" - >"$O.$$" 2>/dev/null
  if [ -s "$O.$$" ]; then mv -f "$O.$$" "$O"; else rm -f "$O.$$"; fi 2>/dev/null
  ;;
esac
[ -s "$D/rex4w-statusline.orig" ] && printf '%s' "$J" | sh -c "$(cat "$D/rex4w-statusline.orig")"
exit 0
