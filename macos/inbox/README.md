# Ultimate Inbox for macOS

Ultimate Inbox is a separate menu bar app for macOS 14.4 and later. It counts the items that wait on you across local
Ultimate projects: questions, your to-dos, notices and failures. The tray shows the count; its menu groups the items by
project and shows each item's kind and age. Projects that are running but unreachable are marked unavailable and don't
stop the other projects from updating.

## Build and launch

Use Xcode or the Xcode Command Line Tools with Swift 6. Start the projects you want to follow with Ultimate's supervisor
(`ultimate` or `pnpm start`). Each project must be running a version with the Inbox companion actions.

```sh
build_dir=$(mktemp -d)
macos/inbox/build.sh "$build_dir"
open "$build_dir/Ultimate Inbox.app"
```

The script builds for this Mac's architecture and signs the bundle locally. For regular use, quit the preview from its
menu, then move `Ultimate Inbox.app` from the build directory into Applications or `~/Applications` and open it there.
When replacing it, quit the old copy first. To keep macOS permissions associated with successive builds, build with the
same named Apple Development or Developer ID certificate when available:

```sh
ULTIMATE_INBOX_SIGNING_IDENTITY='Apple Development: Your Name (…)' macos/inbox/build.sh "$(mktemp -d)"
```

Use the exact identity listed by `security find-identity -v -p codesigning`, and a fresh build directory. The default
ad-hoc signature is enough for a local build, but macOS can forget Automation or notification permissions after rebuilding
or moving it. Nothing configures a login item; use System Settings → General → Login Items & Extensions if you want it to
run at login.

## Notifications and opening items

- Allow notifications when macOS asks on first launch. The app doesn't notify for what's already waiting at launch. New
  items notify while the companion is running; a title edit or reconnect doesn't notify again for the same item. System
  Settings → Notifications → Ultimate Inbox controls banners, sounds and whether Inbox titles appear in previews. For a
  notification-free launch, use `open -n -a "$build_dir/Ultimate Inbox.app" --args --no-notifications`.
- Clicking a message or its notification jumps to the item itself. If its installed Chrome app is running, Ultimate Inbox
  activates that project's app and hands the link to its focused window. Otherwise it uses macOS Automation to find the
  single existing Chrome window or tab for the project — a regular tab or a Chrome `--app` window — brings that window
  forward and navigates only that tab. This works with the same port on `ultimate.localhost`, `127.0.0.1`, `localhost`
  and `[::1]`, and keeps the matching tab's current origin.
- On the first jump that needs Chrome Automation, allow **Ultimate Inbox** to control **Google Chrome**. If you previously
  denied it, use System Settings → Privacy & Security → Automation. A denied or unsuccessful attempt shows an error rather
  than opening a duplicate window. If no Chrome window or installed app is open for the project, or more than one window,
  tab or installed app matches it, the companion shows an error naming the project's URL to open instead of starting a new
  window or tab. If the item was answered or dismissed in the meantime, refresh the menu rather than reopening it.

The companion reads project and supervisor metadata under `~/.ultimate/projects` and calls the Inbox over loopback;
it doesn't read databases, browser history or credentials. It doesn't discover tailnet projects, servers started with
`pnpm dev`, or supervisors with a state home outside the projects directory. Browser-only contributed Inbox rows aren't
part of the native count.

Run the Swift tests with `macos/inbox/build.sh --test`.
