#!/usr/bin/env bash
# FREED on the emulator (runs inside the emulator job). Never exits non-zero itself: summary.txt has one
# PASS / FAIL / INFO line per check, everything else in OUT (screenshots, logcat, probe JSON) is sealed.
#   bash ci/device.sh <apk> <out dir>
set -u
APK=$1; OUT=$2
PKG=app.freed.com
ACT=$PKG/com.mulhimfy.freed.MainActivity
HERE=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$OUT/shots" "$OUT/probe"
: > "$OUT/summary.txt"
log() { echo "$(date +%T) $*" >> "$OUT/steps.txt"; }
res() { echo "$1 $2${3:+  ($3)}" | tee -a "$OUT/summary.txt"; }
shot() { adb exec-out screencap -p > "$OUT/shots/$1.png" 2>/dev/null; }
alive() { adb shell pidof $PKG >/dev/null 2>&1; }
# am start -W: TotalTime = launch to the first frame drawn (what Play calls time to initial display)
start_ms() { adb shell am start -W -n $ACT 2>&1 | tee -a "$OUT/am.txt" | awk '/TotalTime/{print $2}' | tr -d '\r'; }
devtools() {
  local pid
  pid=$(adb shell pidof $PKG 2>/dev/null | tr -d '\r')
  [ -n "$pid" ] || return 1
  adb forward --remove-all >/dev/null 2>&1
  adb forward tcp:9333 "localabstract:webview_devtools_remote_$pid" >/dev/null 2>&1
}
probe() { # probe name [file tag] -> prints the JSON (kept in OUT/probe)
  local r
  r=$(node "$HERE/cdp.mjs" "$1" 90000 2>/dev/null)
  echo "$r" > "$OUT/probe/${2:-$1}.json"
  echo "$r"
}
wait_ready() { # seconds -> 0 when window.__ready
  local end=$((SECONDS + $1))
  while [ $SECONDS -lt $end ]; do
    devtools && [ "$(node "$HERE/cdp.mjs" ready 5000 2>/dev/null)" = true ] && return 0
    sleep 2
  done
  return 1
}
jget() { python3 -c 'import json,sys; d=json.loads(sys.argv[1] or "null"); print(d.get(sys.argv[2]) if isinstance(d, dict) else "")' "$1" "$2" 2>/dev/null; }

adb wait-for-device
until [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]; do sleep 2; done
SDK=$(adb shell getprop ro.build.version.sdk | tr -d '\r')
res INFO "Android API $SDK"
if adb install -r "$APK" > "$OUT/install.txt" 2>&1; then res PASS "installs"; else res FAIL "installs"; exit 0; fi
adb logcat -c
adb logcat -v threadtime > "$OUT/logcat.txt" 2>&1 &
LOGCAT=$!

# 1. First launch
t=$(start_ms); res INFO "cold start 1 (first launch): ${t:-?} ms to first frame"
if wait_ready 180; then res PASS "boots to the title (window.__ready)"; else res FAIL "boots to the title (window.__ready)"; fi
sleep 3
s=$(probe state state-1)
res INFO "WebView $(jget "$s" webview), viewport $(jget "$s" w)x$(jget "$s" h) @$(jget "$s" dpr), safe area env top $(jget "$s" envTop) bottom $(jget "$s" envBottom), Capacitor vars top $(jget "$s" capTop) bottom $(jget "$s" capBottom)"
res INFO "first-launch story on screen: $(jget "$s" story), fps $(jget "$s" fps)"
shot 1-story

# 2. Every native plugin through the bridge (R8 must keep them all)
p=$(probe plugins)
for k in Preferences.set Preferences.get Preferences.remove App.getInfo App.getState Haptics.impact Haptics.vibrate DailyNotify.status PlayGames.status SystemBars.setStyle InAppReview.requestReview; do
  v=$(jget "$p" "$k")
  case "$v" in
    ok*) res PASS "plugin $k" ;;
    # No Play Store on the emulator: the review flow failing inside the plugin still proves it is there.
    "ERR Request review"*) res PASS "plugin $k" "reached native: ${v:4:40}" ;;
    *) res FAIL "plugin $k" "${v:-no answer}" ;;
  esac
done

# 3. Tap through the story to the title, then start the first level
W=$(adb shell wm size | awk -F'[ x]' '/Physical/{print $3}' | tr -d '\r'); H=$(adb shell wm size | awk -F'[ x]' '/Physical/{print $4}' | tr -d '\r')
adb shell input tap $((W / 2)) $((H / 2)); sleep 4
shot 2-title
b=$(probe startButton)
bx=$(jget "$b" x); by=$(jget "$b" y)
if [ -n "$bx" ] && [ "$bx" != None ]; then
  adb shell input tap "$bx" "$by"
  m=""; for i in $(seq 1 15); do sleep 2; m=$(jget "$(probe state state-3)" mode); [ "$m" = play ] && break; done
  [ "$m" = play ] && res PASS "Start digging opens a level" || res FAIL "Start digging opens a level" "mode $m"
else
  res FAIL "title shows the Start button"
fi
shot 3-level

# 4. Home and back (pause / resume through the App plugin), then the back key opens the pause menu
adb shell input keyevent KEYCODE_HOME; sleep 4
t=$(start_ms); res INFO "back from Home (hot start): ${t:-?} ms"
sleep 4
f0=$(jget "$(probe state state-4a)" frames); sleep 3; f1=$(jget "$(probe state state-4b)" frames)
if alive && [ -n "$f0" ] && [ -n "$f1" ] && [ "$f1" != None ] && [ "$f1" -gt "$f0" ] 2>/dev/null; then res PASS "resumes and keeps drawing" "frames $f0 -> $f1"; else res FAIL "resumes and keeps drawing" "frames $f0 -> $f1"; fi
adb shell input keyevent KEYCODE_BACK; sleep 3
s=$(probe state state-5)
[ "$(jget "$s" mode)" = paused ] && res PASS "back key pauses the level" || res FAIL "back key pauses the level" "mode $(jget "$s" mode)"
shot 4-paused

# 5. Cold starts after the first (dex already verified): progress kept, story not shown again
for i in 2 3 4; do
  adb shell am force-stop $PKG; sleep 3
  t=$(start_ms); res INFO "cold start $i: ${t:-?} ms to first frame"
  if [ "$i" = 2 ]; then
    wait_ready 120 || res FAIL "boots again after a restart"
    sleep 2
    s=$(probe state state-6)
    [ "$(jget "$s" story)" = False ] && res PASS "save survives a restart (no story the second time)" || res FAIL "save survives a restart (no story the second time)"
    shot 5-restart
  else
    sleep 15
  fi
done
# 6. Settings → Send feedback (Android): sheet, Send off under 2 characters, keyboard, Worker reachable, back closes it.
#    No note is sent: the reach check posts an empty note, which the Worker refuses with 400.
devtools
f=$(probe feedbackOpen)
if [ "$(jget "$f" sheet)" = True ]; then
  res PASS "Settings → Send feedback opens its sheet" "title $(jget "$f" title), autofocus $(jget "$f" focused)"
  [ "$(jget "$f" offWhenEmpty)" = True ] && [ "$(jget "$f" offAtOne)" = True ] && [ "$(jget "$f" onAtTwo)" = True ] \
    && res PASS "Send needs 2 characters" || res FAIL "Send needs 2 characters" "$f"
  shot 6-feedback
  h0=$(jget "$f" h)
  adb shell input tap "$(jget "$f" x)" "$(jget "$f" y)"; sleep 3
  adb shell input text "fromkeys"; sleep 2
  k=$(probe feedbackKb)
  shot 7-feedback-keyboard
  h1=$(jget "$k" h); b1=$(jget "$k" bottom)
  ime=$(adb shell dumpsys input_method 2>/dev/null | grep -c "mInputShown=true")
  if [ "$ime" = 0 ]; then
    res INFO "keyboard lifts the sheet: no soft keyboard shown on this emulator" "viewport $h0 -> $h1"
  elif [ -n "$h1" ] && [ "$h1" != None ] && [ "$h1" -lt "$h0" ] 2>/dev/null && [ "$b1" -le "$h1" ] 2>/dev/null; then
    res PASS "keyboard lifts the sheet" "viewport $h0 -> $h1, sheet bottom $b1, top $(jget "$k" top)"
  else
    res FAIL "keyboard lifts the sheet" "viewport $h0 -> $h1, sheet bottom $b1"
  fi
  case "$(jget "$k" value)" in *fromkeys*) res PASS "typed keys land in the note" ;; *) res FAIL "typed keys land in the note" "$(jget "$k" value)" ;; esac
  w=$(probe feedbackReach)
  case "$w" in *'"app-feedback":"400'*'"feedback":"400'*) res PASS "feedback Worker reachable from the WebView (both hosts)" "$w" ;; *) res FAIL "feedback Worker reachable from the WebView (both hosts)" "$w" ;; esac
  # The first back may only hide the keyboard; a back on the bare title would close the app.
  adb shell input keyevent KEYCODE_BACK; sleep 2
  [ "$(probe sheetOpen)" = true ] && { adb shell input keyevent KEYCODE_BACK; sleep 2; }
  [ "$(probe sheetOpen)" = false ] && res PASS "back closes the feedback sheet" || res FAIL "back closes the feedback sheet"
else
  res FAIL "Settings → Send feedback opens its sheet" "$f"
fi

alive && res PASS "still running at the end" || res FAIL "still running at the end"

# 6. Logcat: crashes, ANRs, missing classes, page errors
sleep 2
kill $LOGCAT 2>/dev/null
L="$OUT/logcat.txt"
n=$(grep -c "FATAL EXCEPTION" "$L"); [ "$n" = 0 ] && res PASS "no crash in logcat" || res FAIL "no crash in logcat" "$n"
n=$(grep -c "ANR in $PKG" "$L"); [ "$n" = 0 ] && res PASS "no ANR in logcat" || res FAIL "no ANR in logcat" "$n"
# only the game's own processes (logcat -v threadtime: the pid is the third column)
PIDS=$(grep -oE "Start proc [0-9]+:$PKG" "$L" | awk '{print $3}' | cut -d: -f1 | sort -u | tr '\n' ' ')
echo "app pids: $PIDS" >> "$OUT/steps.txt"
n=$(awk -v pids=" $PIDS " 'index(pids, " " $3 " ")' "$L" | grep -E "ClassNotFoundException|NoSuchMethodException|NoSuchFieldException|NoClassDefFoundError" | grep -c -v "webview\|chromium"); [ "$n" = 0 ] && res PASS "no missing classes or methods" || res FAIL "no missing classes or methods" "$n"
n=$(grep -cE "Capacitor/Console.*(E/|Error|error)|E Capacitor" "$L"); res INFO "Capacitor error lines: $n"
n=$(grep -c "Skipped [0-9]* frames" "$L"); res INFO "Choreographer skipped-frames lines: $n"
exit 0
