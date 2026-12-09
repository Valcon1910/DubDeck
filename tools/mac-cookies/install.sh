#!/bin/bash
# Installs the Vortex cookie helper on this Mac (runs at login, listens on 127.0.0.1 only).
# Usage: bash tools/mac-cookies/install.sh
set -euo pipefail
DIR="$HOME/.vortex-cookies"; mkdir -p "$DIR"; chmod 700 "$DIR"
cp "$(dirname "$0")/vortex_cookies.py" "$DIR/"
python3 -m venv "$DIR/venv"
"$DIR/venv/bin/pip" install -q -U yt-dlp
if [ ! -f "$DIR/config.json" ]; then
  echo "Browser profile signed in to YouTube with the Vortex account."
  echo "  Examples: chrome:Profile 2   firefox   safari"
  read -r -p "Browser: " BROWSER
  read -r -p "Render service ID (srv-..., from the service's Settings page): " SRV
  read -r -s -p "Render API key (hidden; Render → Account settings → API keys): " KEY; echo
  BROWSER="$BROWSER" SRV="$SRV" KEY="$KEY" python3 -c 'import json,os; print(json.dumps({"browser":os.environ["BROWSER"],"render_service_id":os.environ["SRV"],"render_api_key":os.environ["KEY"]}))' > "$DIR/config.json"
  chmod 600 "$DIR/config.json"
fi
PL="$HOME/Library/LaunchAgents/team.vortex.cookies.plist"
cat > "$PL" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>team.vortex.cookies</string>
  <key>ProgramArguments</key><array><string>$DIR/venv/bin/python</string><string>$DIR/vortex_cookies.py</string></array>
  <key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
  <key>StandardErrorPath</key><string>$DIR/helper.log</string>
</dict></plist>
PLIST
launchctl unload "$PL" 2>/dev/null || true
launchctl load "$PL"
echo "Installed. Open Vortex → Admin → Maintenance on this Mac to see 'YouTube cookies'."
