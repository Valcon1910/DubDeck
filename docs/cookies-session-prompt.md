Goal: give the DubDeck downloader on Render (service "dubdeck-api") a YouTube cookies file so YouTube stops blocking it ("prove you aren't a bot"). The server already reads DUBDECK_COOKIES_FILE.

Step 0: this needs the Claude in Chrome extension tools. Until they're available, ask me to connect the Chrome extension and wait. Do nothing else until I say it's connected.

Then:
1. Open youtube.com in a new tab. It must be signed in to my SPARE Google account (not my main one). If it isn't, stop and let me sign in. Never type passwords.
2. Make sure the "Get cookies.txt LOCALLY" extension is installed (ask me to install it if not). Play a video for a few seconds, then export the youtube.com cookies in cookies.txt (Netscape) format.
3. On dashboard.render.com, open dubdeck-api, then Environment. Under Secret Files, add or replace a file named exactly cookies.txt with the exported contents. Make sure the env var DUBDECK_COOKIES_FILE = /etc/secrets/cookies.txt exists. Save and let it redeploy. If I'm signed out, let me sign in.
4. Treat the cookies like a password: never put them in chat, commits or repo files. Delete the downloaded cookies.txt afterwards.
5. Tell me when it's done. Ask before anything that costs money.
