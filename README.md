# SocietyCollect v1.0.3 for iPhone & iPad

The same SocietyCollect app as the Android APK (same screens, Malayalam fonts, offline collection,
UPI QR, WhatsApp / SMS / Share receipts, sync with the office SocietyERP server), packaged as an iOS app.

iPhones can't be built on Windows, so a free Mac in the cloud (GitHub Actions) builds it, and
**Sideloadly** on your Windows laptop installs it with your free Apple ID.

---

## Part 1: Build the app file (.ipa), one time, about 10 minutes

1. Sign in at **github.com** (create a free account if needed).
2. Top-right **+** → **New repository** → name it `SocietyCollect-iOS` → choose **Public** → **Create repository**.
   (Public is free and unlimited for builds. The app holds no passwords or donor data; that stays on your server.)
3. On the new repository page click **uploading an existing file**.
4. Open the unzipped `SocietyCollect-iOS` folder on your laptop, select **everything inside it**
   (including the `.github` folder), drag it onto the GitHub page, then click **Commit changes**.
   - Can't see `.github`? In File Explorer: View → Show → Hidden items.
5. Click the **Actions** tab. The build "Build SocietyCollect iOS app" starts by itself
   (if it doesn't: click it → **Run workflow**). Wait for the green tick (about 5-8 minutes).
6. Open the finished run → under **Artifacts** download **SocietyCollect-v1.0.3-iOS-IPA**
   → unzip it to get **SocietyCollect-v1.0.3-iOS.ipa**.

## Part 2: Install on each iPhone / iPad (with Sideloadly)

1. On the Windows laptop install **iTunes** and **iCloud** from apple.com (the website versions,
   not the Microsoft Store ones), then install **Sideloadly** from sideloadly.io.
2. Connect the iPhone/iPad with a cable → unlock it → tap **Trust**.
3. In Sideloadly: drag in `SocietyCollect-v1.0.3-iOS.ipa`, type your **Apple ID** email, click **Start**,
   and enter the Apple ID password when asked (it goes to Apple only).
4. On the iPhone/iPad:
   - **Settings → General → VPN & Device Management** → tap your Apple ID → **Trust**.
   - iOS 16 or newer: **Settings → Privacy & Security → Developer Mode → On** (phone restarts, confirm **Turn On**).
5. Open **SocietyCollect**. When it asks to find devices on your local network, tap **Allow**
   (needed to reach the office server). Enter the Office Server URL (e.g. `http://192.168.29.190:8000`)
   exactly like on Android.

## Important: the 7-day limit (free Apple ID)

- With a free Apple ID the app **stops opening after 7 days**. Fix: connect the device and click
  **Start** in Sideloadly again (or turn on Sideloadly's *Automatic refresh* while the laptop and phone
  share Wi-Fi). Re-installing this way **keeps all data**.
- **Never delete the app** while it has unsynced collections. **Sync first** before each refresh.
- A free Apple ID allows 3 sideloaded apps per device and 10 new app installs per week.
- A paid Apple Developer account (US$99/year) removes the 7-day limit if you need it later.

## Updating the app later

Replace the files in `SocietyCollect/www` on GitHub with the new `www` files from the Android project
(`app/src/main/assets/www`), raise `MARKETING_VERSION` / `CURRENT_PROJECT_VERSION` in `project.yml`,
commit, download the new IPA, and install it over the old one with Sideloadly.

## What's inside

| File | Purpose |
|---|---|
| `SocietyCollect/www/` | The app itself: identical files to the Android APK |
| `SocietyCollect/WebViewController.swift` | iOS shell: loads the app, WhatsApp/SMS/Share, pop-up dialogs, office-server networking |
| `SocietyCollect/Info.plist` | Permissions: local-network access to the office server, WhatsApp, iPhone + iPad |
| `project.yml` | Project recipe (the cloud Mac turns it into an Xcode project) |
| `.github/workflows/build-ios.yml` | Cloud build instructions |
