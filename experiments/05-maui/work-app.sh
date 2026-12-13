#!/usr/bin/env bash
# Runs the experiment on a work MAUI app, printing only numbers, so no code, path or value from it leaves the machine:
# the app's Android build, Meteor's launch with a breakpoint on MauiProgram's `builder.Build()` line, then the app
# installed by `dotnet build -t:Install`, started with the deferred agent and attached to later, with a breakpoint on the first
# `base.OnResume()` line, hit by sending the app to the background and back.
#
#   ./work-app.sh <checkout> <emulator serial> <AVD name> [all|deferred] [which OnResume override, 1 by default]
set -euo pipefail
checkout=$1 serial=$2 avd=$3 part=${4:-all} which=${5:-1}
here=$(cd "$(dirname "$0")" && pwd)
work=/tmp/castro-exp05
meteor=$work/meteor-vsix/extension/extension/bin/Debugger/DotNet.Meteor.Debugger.dll
sdk=$HOME/Library/Android/sdk
adb=(adb -s "$serial")

cd "$checkout"
project=$(git ls-files '*.csproj' | xargs grep -l '<OutputType>Exe</OutputType>' | xargs grep -l 'net10.0-android' | head -1)
project=$checkout/$project
dir=$(dirname "$project")

meteor_launch() {
	local started
	started=$(date +%s)
	if ! dotnet build "$project" -f net10.0-android -c Debug -p:AndroidSdkDirectory="$sdk" -p:AdbTarget="-s $serial" \
		> "$work/work-build.log" 2>&1; then
		echo "build_errors $(grep -c ' error ' "$work/work-build.log" || true)"
		exit 1
	fi
	echo "build_s $(($(date +%s) - started))"
	echo "apk_mb $(du -m "$(find "$dir/bin/Debug/net10.0-android" -name '*-Signed.apk' | head -1)" | cut -f1)"

	local mauiprogram
	mauiprogram=$(find "$dir" -name MauiProgram.cs -not -path '*/obj/*' -not -path '*/bin/*' | head -1)
	node "$here/src/debug-android.ts" --quiet --uninstall --meteor "$meteor" --project "$project" --avd "$avd" \
		--file "$mauiprogram" --find 'builder\.Build\(\)' --hits 1 2>/dev/null || echo "meteor_exit $?"
	# Meteor leaves the property set, and every later start of a Debug app would wait 2 s for a debugger.
	"${adb[@]}" shell setprop debug.mono.connect "''"
}

clear_env() {
	"${adb[@]}" forward --remove-all
}

deferred_attach() {
	local resume line package started pid activity
	resume=$(grep -rl -E 'override void OnResume\(' "$dir" --include=*.cs | grep -v '/obj/' | sed -n "${which}p")
	echo "resume_override_in_android_activity $(grep -c -E ':\s*MauiAppCompatActivity\b' "$resume" || true)"
	line=$(awk '/override void OnResume\(/ { found = 1 } found && /base\.OnResume\(/ { print NR; exit }' "$resume")
	echo "resume_breakpoint_line $line"
	package=$(dotnet msbuild "$project" -p:TargetFramework=net10.0-android -getProperty:ApplicationId 2>/dev/null)

	trap clear_env EXIT
	# Installed by the build, then started by deferred-attach.ts with the deferred agent: `dotnet build -t:Run` clears
	# debug.mono.extra, and with AndroidAttachDebugger it starts the app with `am start -D`, which leaves a slow app
	# waiting for a Java debugger.
	started=$(date +%s)
	dotnet build "$project" -t:Install -f net10.0-android -c Debug -p:AndroidSdkDirectory="$sdk" -p:AdbTarget="-s $serial" \
		> "$work/work-run.log" 2>&1
	echo "install_target_s $(($(date +%s) - started))"
	"${adb[@]}" logcat -c
	node "$here/src/deferred-attach.ts" --serial "$serial" --package "$package" --wait 20 --start-only --quiet \
		--sdb-options "${SDB_OPTIONS:-}"
	pid=$("${adb[@]}" shell pidof "$package" || true)
	echo "running_after_20s $([ -n "$pid" ] && echo 1 || echo 0)"
	activity=$("${adb[@]}" shell cmd package resolve-activity --brief "$package" | tail -1 | tr -d '\r')
	# A single trip to the background does not always reach the app's OnResume; three do.
	(
		for _ in 1 2 3; do
			sleep 4
			"${adb[@]}" shell input keyevent KEYCODE_HOME
			sleep 3
			"${adb[@]}" shell am start -n "$activity" > /dev/null 2>&1
		done
	) &
	dotnet "$work/attach-client-patched/AttachClient.dll" 10000 "$resume" "$line" --hits 1 --quiet --diagnose 2>/dev/null ||
		echo "attach_exit $?"
	wait
	sleep 2
	# The agent's own log, with SDB_OPTIONS=loglevel=2: only the protocol's commands and events, by kind.
	if [ -n "${SDB_OPTIONS:-}" ]; then
		"${adb[@]}" logcat -d | { grep -oE '\[dbg\] Command [A-Z_]+\([A-Z_]+\)|Sent [0-9]+ events [A-Z_]+|Accepted connection|transport_recv \(\) returned 0' |
			sed -E "s/Sent [0-9]+ events/event/" | uniq -c | head -60; } || true
	fi
	echo "same_process_after_detach $([ "$("${adb[@]}" shell pidof "$package" || true)" = "$pid" ] && echo 1 || echo 0)"
}

if [ "$part" = all ]; then
	echo "== Meteor's launch, a breakpoint in MauiProgram"
	meteor_launch
fi
echo "== Started with the deferred agent, attached to later"
deferred_attach
