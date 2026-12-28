# Coach

A local dashboard for your Apple Health data. It keeps your full history in SQLite and writes an always-current Markdown digest plus CSVs you can hand to Claude to talk about your progress.

No dependencies to run it, no cloud: Node's built-in SQLite and a static frontend. Everything stays in `data/` on this machine (and that folder is git-ignored).

## Run it

Requires Node 22.13 or newer (you have 25).

```bash
npm start
```

Then open http://localhost:4242.

To try it on made-up data first, run `npm run demo` and open http://localhost:4343. It writes to `data-demo/` and never touches your own data.

## On your phone, without a computer

`docs/` is Coach as an app that runs entirely on the phone: the same code, with its database in the browser's private storage. The website only delivers the app. Your health data is never uploaded, and it works offline. If you connect Hevy, the phone talks to Hevy directly.

1. Once: on GitHub open **Settings → Pages**, choose the `main` branch and the `/docs` folder, and save.
2. On the iPhone open `https://<your-github-name>.github.io/Coach/` in Safari, tap **Share → Add to Home Screen**, and open Coach from there. It needs iOS 17.4 or newer.
3. In Health tap your profile picture → **Export All Health Data** → **Save to Files**, then import the zip in Coach.

- The data is only on that phone, and deleting the app deletes it. Save a copy now and then with **More → For Claude → Database backup**.
- To bring over what you have on a computer, import its database backup on the phone. The two don't sync afterwards.
- Garmin Connect sync, Health Auto Export and the MCP server need the computer version. Garmin's export zip works on both.

After changing code, rebuild with `npm install && npm run build:phone` and commit `docs/`. If the repository is renamed, set `APP_BASE` (default `/Coach`).

## On your phone, through your computer

Coach runs on your computer, and your phone opens it over your Wi-Fi.

1. In Coach on your computer, click the phone button at the top and choose **Turn on**. If macOS asks whether Node may accept incoming connections, allow it.
2. Point your phone's camera at the QR code and tap the link.
3. In Safari tap **Share → Add to Home Screen**. Coach then opens full screen, like an app.

You can also import on the phone: export from Apple Health, choose **Save to Files**, then in Coach tap **More → Import**.

- It works while the computer is awake, Coach is running and both are on the same network. Phone access stays on across restarts until you turn it off.
- Only phones paired with a code can see anything. A code works once and lasts 10 minutes. Remove a phone, or turn access off, in the same dialog.
- Traffic on your Wi-Fi is plain HTTP, so use it on a network you trust.
- Away from home, a private network such as [Tailscale](https://tailscale.com) works too: run `tailscale serve 4242` on the computer, open the address it prints on your phone, and type a pairing code.

## What's in it

- **Overview** with daily goal rings and streaks, readiness, highlights and insights. Use **Customise overview** to choose sections and cards.
- **Training load** on Workouts compares your last 7 days with your usual week, and **journal entries** are shaded on charts.
- **Explore**: compare any two metrics (same day or next day), see the strongest relationships, and view a year of one metric as a heatmap.
- **Records**: lifetime milestones, best days and weeks, workout records and goal streaks.
- **Ranges**: 7D, 30D, 90D, 6M, year to date, 1Y, all, or a custom range.
- **Appearance**: eight colour themes in light and dark, compact density, sharp corners, animations off, and a privacy blur for screen sharing.
- **⌘K** searches pages, metrics, themes and actions. Press **?** for all keyboard shortcuts.

## Getting data in

Click **Import** and pick where your data is. Hevy and Garmin connect directly: you paste a key once and Coach keeps up by itself. The others show the steps to a file. Files can also be dropped anywhere on the window.

Apple doesn't offer a web API for Health, so there are two ways to get its data in:

### 1. Full export (do this first)

1. On your iPhone open **Health**, tap your profile picture, then **Export All Health Data**.
2. AirDrop `export.zip` to your Mac.
3. In Coach click **Import** and drop the zip in.

For very large exports you can also import from the terminal:

```bash
npm run import -- ~/Downloads/export.zip
```

Re-importing is safe because each day+metric is replaced, never duplicated. Repeat the export whenever you want to catch up.

### Strength workouts from Hevy

Hevy only sends Apple Health a summary of each workout: its title, duration and calories. To see every exercise and set:

**Automatic (needs Hevy Pro).** Coach reads your workouts through [Hevy's API](https://api.hevyapp.com/docs/).

1. Create a key in [Hevy's API settings](https://hevy.com/settings?developer).
2. In Coach click **Import → Hevy**, paste it and click **Connect**.

The first import reads all your workouts. After that Coach picks up new, edited and deleted ones when it starts and every 3 hours while it runs; the phone app does so when you open it. The key is stored in `data/hevy-key` (on the phone, in the app's private storage), separately from the database, so backups don't contain it.

**From a file.** In Hevy go to **Profile → Settings → Export & Import Data → Export Workouts**, then drop the CSV on **Import**, or run `npm run import -- ~/Downloads/workouts.csv`. You can switch between the two: workouts aren't doubled.

Each Hevy session is matched to its Apple Health workout by start time, within 10 minutes. Click any workout to see its heart-rate trace, and, for strength sessions, its exercises, sets, RPE, volume and estimated 1RM.

### Garmin

**Automatic (recommended).** Coach reads your data through Garmin's official [Personal API](https://developer.garmin.com/gc-developer-program/personal/personal-api/), which is read-only.

1. On the Garmin Connect website, open [Personal API Key](https://connect.garmin.com/app/settings/personalApiToken) and create a key.
2. In Coach click **Import → Garmin**, paste it and click **Connect**.

The first sync goes back through your whole history and can take several minutes. After that Coach syncs when it starts and every 3 hours while it runs. Keys last 30 days to a year, depending on what you chose; use **Replace key** when yours runs out. The key is stored in `data/garmin-key`, separately from the database, so backups don't contain it.

**From a file.** Request your archive on Garmin's [Export Your Data](https://www.garmin.com/account/datamanagement/) page and drop the zip on **Import**. This covers everything below except overnight HRV, which Coach doesn't read from the zip.

You get steps, distance, energy, intensity minutes, floors, resting heart rate, sleep stages, stress, Body Battery, VO₂ max, weight and activities with heart rate and route.

If you also use Apple Health, the two are combined: totals such as steps use the larger number, Garmin fills in other values only on days that have none, and an activity recorded by both appears once. Garmin's HRV (RMSSD) is a different measure from Apple's (SDNN), so it's a separate metric. Readiness uses it when there's no Apple HRV to score.

### Other sources

Drop any of these on **Import** (or use `npm run import -- <file>`):

| Source | File |
|---|---|
| Google Fit (Android) | Google Takeout zip, or `Daily activity metrics.csv` |
| Strong | The app's workout CSV export. Weights are read as kg unless the file says lb. |
| Garmin, Strava, Komoot, Polar… | `.gpx`, `.tcx` or `.fit` activity files. One that matches an existing workout's start time adds its route and heart rate to it. |
| Anything else | A CSV whose first column is `date` (`YYYY-MM-DD`) and whose other columns are named after metrics, with optional units: `weight [lb]`, `steps`, `Resting heart rate`. Coach's own `daily.csv` works. |

### 2. Live sync (optional, automatic)

The [Health Auto Export](https://apps.apple.com/app/health-auto-export-json-csv/id1115567069) iOS app (paid tier) can POST your data to Coach on a schedule.

1. Start Coach so your phone can reach it, with a secret token:
   ```bash
   HOST=0.0.0.0 SYNC_TOKEN=pick-a-long-secret npm start
   ```
   With the token, other devices can only use the sync endpoint. To see the dashboard on a phone, pair it (see [On your phone, through your computer](#on-your-phone-through-your-computer)).
2. In Health Auto Export create a **REST API** automation:
   - URL: `http://<your-mac-local-ip>:4242/api/ingest`
   - Header: `Authorization: Bearer pick-a-long-secret`
   - Format: JSON, **Aggregate data: Day**, include Health Metrics and Workouts.
   - Choose the metrics you care about (steps, energy, heart rate, HRV, sleep, weight…).

Your phone and Mac have to be on the same Wi-Fi for this to work.

## Talking to Claude about it

Every import, sync, journal entry or goals edit regenerates these files:

| File | What's in it |
|---|---|
| `data/export/health_summary.md` | Definitions, your goals, an overview table (7/30/90/365-day averages and how they changed), the last 30 days day by day, weekly and monthly averages, workouts, and journal notes. Usually 10–20k tokens. |
| `data/export/daily.csv` | Full history, one row per day and one column per metric (units in the headers). |
| `data/export/workouts.csv` | Every workout. |
| `data/export/strength_sets.csv` | Every Hevy set: exercise, weight, reps, RPE. Written once you import a Hevy CSV. |

The Markdown digest also gets a **Strength training** section once Hevy data is in. It lists recent sessions set by set, and a per-exercise progress table with sessions, top set and best estimated 1RM for the last 30 days compared with 31–90 days ago.

The easiest way to use them is to click **For Claude → Copy with coach prompt** and paste into a chat. You can also attach the files directly, or add them to a Claude Project's knowledge so every conversation starts with your latest data. Use the CSVs when you want Claude to analyse older history in detail.

The **Goals & context** box and the **Journal** are there to tell Claude what the numbers can't, like training plans, injuries, illness, stress or travel.

### Let Claude query your data (MCP)

`scripts/mcp.js` is a [Model Context Protocol](https://modelcontextprotocol.io) server, so Claude can look things up itself instead of you pasting exports.

```bash
claude mcp add coach -- node --no-warnings /path/to/Coach/scripts/mcp.js
```

For the Claude desktop app, add it to `claude_desktop_config.json`:

```json
{ "mcpServers": { "coach": { "command": "node", "args": ["--no-warnings", "/path/to/Coach/scripts/mcp.js"] } } }
```

Its tools read your summary, daily values, workouts, exercise history, records and goals. The one tool that writes adds a journal entry. Whatever Claude reads through it is sent to Claude as part of your conversation.

### Calendar and backup

Under **For Claude** you can download your workouts as a calendar file (`.ics`) and a copy of the whole database. To restore, stop Coach, delete `data/health.db-wal` and `data/health.db-shm`, and replace `data/health.db` with the backup.

## Tests

```bash
npm test
```

They use throwaway databases in your temp folder, never `data/`.

## How values are computed

- **Totals** (steps, distance, energy, exercise, food): summed per source, and the biggest source for the day wins. That stops iPhone and Watch steps from being counted twice.
- **Rates** (heart rate, HRV, SpO₂, respiratory rate): the daily mean. Heart rate also gets a daily max.
- **Body** (weight, body fat): the last reading of the day.
- **Sleep**: counted on the day you wake up. The source with the most sleep that night (usually the Watch) wins. Stages need iOS 16 or newer.
- Units are normalised to kg, km, kcal, L, h and %.

## Layout

```
server.js            HTTP server + JSON API
lib/api.js           the JSON API, shared by the server and the phone app
lib/metrics.js       metric catalogue (add new Apple Health types here)
lib/importExport.js  streaming export.zip / export.xml importer
lib/ingest.js        Health Auto Export JSON receiver
lib/runImport.js     picks the importer for a file (also strong.js, csvImport.js, activityFile.js)
lib/garminSync.js    Garmin Connect sync (garmin.js reads its JSON and export zip, fit.js its recordings)
lib/hevySync.js      Hevy sync (hevy.js reads its CSV and stores the sets)
lib/phone.js         phone access: pairing, devices, addresses (qr.js draws the code)
lib/records.js       daily goals, streaks, records
lib/aggregate.js     samples → daily values
lib/exporter.js      Markdown / CSV generation
scripts/             command-line import, demo mode, MCP server
public/              dashboard (vanilla JS, SVG charts)
phone-app/           runs lib/ in the browser; build.js writes docs/
docs/                the built phone app (don't edit)
data/                your database and exports (git-ignored)
```

Environment variables: `PORT` (default 4242), `PHONE_PORT` (default `PORT` + 1), `HOST` (default 127.0.0.1), `SYNC_TOKEN`, `DATA_DIR`.
