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
- Clicking a message or its notification jumps to the item itself. Ultimate Inbox uses macOS Automation to find the
  single existing Chrome window or tab for the project — a regular tab, a Chrome `--app` window or an installed Chrome
  app window — brings that window forward and navigates only that tab. This works with the same port on
  `ultimate.localhost`, `127.0.0.1` and `localhost`, and keeps the matching tab's current origin. A loopback name
  is refused if another service can answer on IPv6 for that port; the local supervisor listens on IPv4.
- On the first jump or pairing, allow **Ultimate Inbox** to control **Google Chrome**. If you previously denied it, use
  System Settings → Privacy & Security → Automation. If more than one tab matches, close the extras and try again.
  If no tab matches and you haven’t paired a window, the error names the project’s URL to open manually. The companion
  never creates a Chrome window or tab. If you’ve answered or dismissed the item, refresh the menu.

### Pair one window for projects that aren’t open

In your local Ultimate Chrome app window (without an address bar), run **Pair this window with native Inbox** from
⌘K. Leave the window on that project, choose **Pair Ultimate window** in the menu bar, then confirm the project and
port. If another window is waiting to pair, let its request expire or close it first. To pair a different window,
repeat these steps there. Canceling or a failed pairing leaves the previous pairing alone.

Menu items and notifications still prefer a unique tab already open for that project. With no match, they can reuse
only the paired tab, and only while it is active in its window on a registered, running local Ultimate project.
That jump goes directly to the destination's verified IPv4 address. Pairing ends when that tab, its window, Chrome or Ultimate Inbox closes. Nothing is saved between launches.

The companion reads project and supervisor metadata under `~/.ultimate/projects` and calls the Inbox over loopback;
it doesn't read databases, browser history or credentials. It doesn't discover tailnet projects, servers started with
`pnpm dev`, or supervisors with a state home outside the projects directory. Browser-only contributed Inbox rows aren't
part of the native count.

Run the Swift tests with `macos/inbox/build.sh --test`.

## Live regression check

Use a disposable Chrome profile and a test project with an unanswered Inbox item. Keep the installed companion's signing
identity when testing a new build; do not reset permissions. Install a temporary PWA only with the user's permission,
and uninstall it and remove the disposable profile afterwards.

1. With exactly one project tab open, leave a different tab active and a different Chrome instance in front. Click the
   item's menu entry. The existing project window comes forward, its tab becomes active and the selected item opens.
   Window and tab counts must stay unchanged; unrelated tabs must keep their URLs.
2. Repeat for a Chrome `--app` window and an installed PWA window, including a minimized window. Check focus after the
   page loads, not immediately after assigning its URL. Chrome's window ordering brings the window forward; do not set
   its AppleScript `minimized` property as part of the jump.
3. Open a second matching project tab or PWA window, including one in another Chrome instance. Clicking the item must
   report ambiguity without changing either URL. An installed PWA plus a regular tab is ambiguous too.
4. Close only the test project's windows and click again. The error must identify the project URL; no window or tab
   may be created.
5. With the companion running, create a new waiting item and click its delivered notification. Repeat the success,
   missing-window and ambiguity checks. Pre-existing items do not generate notifications when the companion starts.
6. Pair an active tab on one test project, then open an Inbox item for a second project that has no open tab. Check
   that the paired tab opens the item and no tab or window is created. Open a unique inactive tab for the second
   project instead and check it takes priority. Duplicate exact tabs or pairing markers must be refused. Check
   that an inactive paired tab, one on another origin, or a relaunched Chrome is not reused.
