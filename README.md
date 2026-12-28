# 📈 Stock Tracker

Your own stock charts and watchlists, running on your own computer. Free, no account needed.

![Stock Tracker: a candle chart with drawn lines, volume and a watchlist](docs/screenshot.png)

- **Charts that are easy to move:** two fingers sideways to move, up/down or pinch to zoom.
- **Drawing tools:** support/resistance, trend lines, channels, rays, Fibonacci.
- **Everything is saved:** lines, notes, zoom and range, for each stock.
- **Watchlists** with filters, sorting and sectors.
- **Price alerts** by Telegram or email. An alert can follow a line you drew.
- **Scanner** for the US market, IPO watch, and a portfolio you can fill in by hand.
- **US, Tel Aviv (`TEVA.TA`)** and most other exchanges, plus crypto (`BTC-USD`).

## Install

You need two free programs. Install them once:

1. [Node.js](https://nodejs.org) 22.13 or newer
2. [Python](https://python.org) 3.9 or newer (on Windows, tick **Add python.exe to PATH**)

Then download this project (green **Code** button → **Download ZIP**, and unzip it) or use git:

```bash
git clone https://github.com/saharvahaba/stock-tracker.git
```

Open a terminal in the `stock-tracker` folder and run:

```bash
npm start
```

The first start takes a few minutes. It installs what is missing, only inside this folder, and
then opens **http://localhost:5173** in your browser. Next time it is ready in seconds.
Press `Ctrl+C` to stop.

**To update:** run `git pull` (or download the ZIP again), then `npm start`.

## Your data

- Everything is in one file: `server/data.sqlite`. Copy it to make a backup.
- Only this computer can open the site, and nothing you save is sent anywhere,
  except the alerts you turn on yourself.
- To show charts and logos, the site asks Yahoo Finance, Parqet and Google for the stocks you open.

## If something goes wrong

| What you see | What to do |
|---|---|
| `Port 5173 is already in use` | The site is already open in another window. Close that one first. |
| `Python 3.9 or newer is needed` | Install Python, open a **new** terminal, run `npm start` again. |
| `Yahoo HTTP 429`, or no prices | Yahoo is limiting requests. Wait a few minutes. |
| Anything else after an update | Delete the folders `node_modules`, `web/node_modules` and `.venv`, then `npm start`. |

## Optional: price alerts

Alerts are checked every 45 seconds while the site is running.

1. Copy the settings file: `cp server/.env.example server/.env`
2. **Telegram (free):** write to [@BotFather](https://t.me/BotFather) in Telegram, send `/newbot`,
   and put the token in `TELEGRAM_BOT_TOKEN`. In the site, open **Alerts → Connect Telegram**.
3. **Email:** make a free account at [resend.com](https://resend.com), then set `RESEND_API_KEY`
   and `ALERT_EMAIL_TO` (it must be the email of your Resend account).

On a Mac you can keep keys in the Keychain instead of the file:

```bash
security add-generic-password -a stock-tracker -s stock-tracker.TELEGRAM_BOT_TOKEN -U -w
```

## Optional: Interactive Brokers

Shows your real accounts and positions next to the charts. It is view only: it cannot send orders. TWS or IB Gateway must be running with the API turned on.

```bash
npm run setup:ibkr
```

## Optional: several users, or a server

- **Google login:** create an OAuth client in Google Cloud Console (type *Web application*,
  redirect URI `http://localhost:5173/auth/google/callback`). Set `GOOGLE_CLIENT_ID` and
  `GOOGLE_CLIENT_SECRET`. Each person gets separate data.
- **Docker:** a `Dockerfile` is included. Set `BASE_URL` (your https address), the Google settings,
  and mount a volume at `/data`.
- Without Google login the site only answers the same computer. `ALLOW_NO_LOGIN=1` turns that off
  for a private network. Never do that on the public internet: anyone could change your data.

## For developers

```bash
npm run dev
```

Live reload on http://localhost:5173. Run the tests with `npm test`, and a full
"new user" start with `npm run smoke`. Both run on macOS, Windows and Linux for every change.

- `server/` – Express API, SQLite, alerts, and two small Python helpers (Yahoo, Interactive Brokers)
- `web/src/` – React. The chart is `Chart.jsx`; its pure logic is in `chartMath.js`
- `scripts/start.js` – the one-command start

## Please note

- Prices come from Yahoo Finance's unofficial public pages. They can be late, wrong, or stop
  working one day. They are for personal use only.
- This is a hobby project. It is not investment advice and comes with no guarantee.
- License: [MIT](LICENSE)
