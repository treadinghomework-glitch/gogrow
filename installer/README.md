# GoForGrow — Windows Installer & Update System

This folder contains the standalone Windows Installer & Updater attached to the **GoForGrow** software.

- **Public GitHub Repository**: `https://github.com/treadinghomework-glitch/GoForGrow.git`
- **Windows Install & Update Folder**: `D:\task goforgrow`

## How to Install & Update on Windows PC

1. Place `GoForGrow-Install-Update.bat` in `D:\task goforgrow` (or run it from anywhere on your PC).
2. Double-click **`GoForGrow-Install-Update.bat`**.
3. The script will automatically:
   - Clone the latest public GoForGrow software from `https://github.com/treadinghomework-glitch/GoForGrow.git` into `D:\task goforgrow` (or pull the newest updates if already installed, preserving your local `data\` database and `.env` file).
   - Install dependencies (`npm install`) and build the latest production app (`npm run build`).
   - Create **`Start-GoForGrow.bat`** and **`Update-GoForGrow.bat`** inside `D:\task goforgrow` plus **`GoForGrow`** and **`Update GoForGrow`** shortcuts on your Desktop.

## Mobile, Tablet & Cross-Platform App Install

Once GoForGrow is running, open it in Chrome, Edge, or Safari on Android (phone/tablet), iOS (iPhone/iPad), or PC and click **Install App** in the top bar or **Profile → App Installer & Updates** to install it as a standalone app and receive automatic updates.

For a local project checkout, `Start-Local-GoForGrow.bat` starts the production
server before opening the saved installed-app shortcut at
`%LOCALAPPDATA%\GoForGrow\GoForGrow-InstalledApp.lnk`. Keep the server window
open while using the app. If the build is missing, run `npm run build` first.

## PWA push notifications

Web Push requires an HTTPS deployment and an always-running server with outbound
HTTPS access to browser push services. Generate a stable VAPID key pair on the
server with `npx web-push generate-vapid-keys`, then set `WEB_PUSH_PUBLIC_KEY`,
`WEB_PUSH_PRIVATE_KEY`, and `WEB_PUSH_SUBJECT` (for example a `mailto:` contact)
in the server's private environment. Never commit or share the private key.
When using Docker, pass all three variables into the app container and keep them
unchanged across deployments. Changing the key requires devices to re-enable push.

Sign in on each device, open Alerts, choose **Enable**, and grant notification
permission. On iOS/iPadOS 16.4 or newer, first add the site to the Home Screen
and open the installed app. Push displays a generic alert without task details;
open the app to see the alert. Signing out, session expiry, or password recovery
stops push for the affected session; sign in and enable it again. Push delivery
depends on the browser, operating system, network and push service; a provider
accepting a message does not guarantee its display. Native APK FCM/APNs push is
not implemented by this PWA feature.
