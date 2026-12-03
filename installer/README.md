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
