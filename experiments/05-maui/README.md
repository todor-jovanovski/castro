# Experiment 5: debugging a MAUI app on Android

Code for Phase 0's experiment 5, run within Phase 4; the findings are in [docs/SPEC.md](../../docs/SPEC.md#findings).
It stays until Phase 4's step 5 replaces it.

- `src/debug-android.ts`: debugs an app with .NET Meteor 6's debugger, through its Debug Adapter Protocol: Meteor installs and starts the app, then the script sets a breakpoint and, at each hit, reads the stack, the locals and an expression, and continues, as Castro's probes would.
- `src/deferred-attach.ts`: starts an installed Debug app with Mono's debugger agent in deferred mode, which takes a debugger at any time, through the system properties .NET for Android reads as an app starts; on its own it attaches twice at the protocol level, and with `--start-only` it leaves the app running for `attach-client`.
- `attach-client/`: attaches to such an app with Meteor's own debugger libraries, sets a breakpoint, reads the hits, and detaches, leaving the app running.
  It needs those libraries built with `mono-debugging-vm-start.patch`, at the commit of Meteor's `Mono.Debugger` submodule that Meteor 6.2.8 pins.
- `src/dap.ts`: a small Debug Adapter Protocol client.
- `work-app.sh`: runs both ways on a work app and prints only numbers, so no code, path or value from it leaves the machine.

With `--quiet`, every script prints only numbers.

## Run it

It needs the .NET SDK with the `maui` workload, the Android SDK at `~/Library/Android/sdk` and an emulator, and Meteor 6.2.8's debugger, from its release for the Mac's processor:

```sh
mkdir -p /tmp/castro-exp05 && cd /tmp/castro-exp05
curl -LO https://github.com/JaneySprings/DotNet.Meteor/releases/download/6.2.8/DotNet.Meteor.v6.2.8_darwin-arm64.vsix
unzip -q DotNet.Meteor.v6.2.8_darwin-arm64.vsix -d meteor-vsix
git clone https://github.com/JaneySprings/Mono.Debugger mono-debugger
git -C mono-debugger checkout e79fd149c1f1ac811983af261a105cb0d6b581f3
git -C mono-debugger apply "$OLDPWD/mono-debugging-vm-start.patch"
dotnet build mono-debugger/Mono.Debugging.Soft -c Release -f net6.0 -o mono-debugging-patched
dotnet build "$OLDPWD/attach-client" -o attach-client-patched -p:MonoDebugging=/tmp/castro-exp05/mono-debugging-patched
```

Then, with an app built for `net10.0-android` in Debug and an emulator running:

```sh
node src/debug-android.ts --meteor /tmp/castro-exp05/meteor-vsix/extension/extension/bin/Debugger/DotNet.Meteor.Debugger.dll \
  --project App/App.csproj --avd <AVD> --file App/MainPage.xaml.cs --line 20 --hits 10
node src/deferred-attach.ts --serial emulator-5554 --package com.example.app --start-only
dotnet /tmp/castro-exp05/attach-client-patched/AttachClient.dll 10000 App/MainPage.xaml.cs 20 --hits 10
./work-app.sh <checkout> emulator-5554 <AVD>
```

Afterwards, clear what Meteor leaves on the device: `adb shell setprop debug.mono.connect "''"` and `adb shell am clear-debug-app`.
