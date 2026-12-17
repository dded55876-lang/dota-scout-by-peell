# Dota Scout

Windows desktop app for Dota 2 match review and local live statistics.

## Features

- Load completed matches by Match ID from the public OpenDota API.
- Import a saved OpenDota match JSON file (up to 20 MB).
- View match result, duration, team kills, player K/D/A, last hits/denies, GPM, XPM, net worth and hero damage.
- View the Radiant gold-advantage chart when OpenDota has timeline data.
- Receive your own live statistics through the official Dota 2 Game State Integration (GSI).
- Open a compact always-on-top live overlay.
- Install the GSI config into the selected Dota 2 installation folder.
- Optional Windows startup setting.

The app only displays information that Dota 2 sends through GSI. It does not read game memory, inject code into Dota 2, reveal hidden information, or automate gameplay. Dota Scout is not the official Dota Plus subscription.

## Download

Every push to `main` builds a Windows x64 portable executable. Open the repository's **Actions** tab, select the latest **Build Dota Scout** run, and download the `DotaScout-Windows-x64` artifact.

Pushing a tag such as `v1.0.0` also creates a GitHub Release with `DotaScout.exe`.

## First run

1. Download and extract `DotaScout.exe` from the Actions artifact.
2. Run the executable. Windows SmartScreen may show a warning because the app is not code-signed.
3. In Dota Scout, open **Подключение Dota 2** and click **Установить GSI в Dota 2**.
4. Select the root Dota 2 folder (the folder containing `game`). The app creates the GSI folder and saves its config. If a config with the same name already exists, it makes a `.bak` backup.
5. In Steam, open Dota 2 → Properties → General and add `-gamestateintegration` to Launch Options.
6. Restart Dota 2 and enter a match. The live panel shows only local player data delivered by GSI.

The overlay is a separate always-on-top window. For best visibility over Dota 2, use Borderless Window mode; exclusive fullscreen can cover desktop windows.

## Build locally

Requires Node.js 24 and npm:

```powershell
npm install
npm run check
npm run build
```

The portable executable is written to `dist/DotaScout.exe`.

## Network and privacy

- Match lookup and hero-name lookup use `https://api.opendota.com`.
- GSI traffic is accepted only on `127.0.0.1:32123`.
- A random local GSI token is stored in the application's user-data folder.
- No account login or cloud sync is required.
