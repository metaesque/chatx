# ChelaX Friend Installation Guide (Windows and macOS)

This guide walks you through setting up the ChelaX browser assistant and its
local helper server on Windows or macOS. You only need three items in your
workspace folder: AGENTS.md, common, and gemx. You do not need the todo
project or any developer build tools.

## 1. What You Need

* **Google Chrome:** Any recent desktop version of Chrome on Windows or macOS.
* **Python 3.10 or newer:** Download from python.org if not already installed.
  On Windows, check the box labeled Add Python to PATH during installation.
* **Workspace Folder:** A folder containing AGENTS.md, common, and gemx side
  by side.

## 2. Start the Local ChelaX Server

The Chrome extension talks only to your own computer on address
http://127.0.0.1:8766 so it can read and save files inside your workspace.

### Windows

1. Open the gemx folder in File Explorer.
2. Double-click Start-ChelaX.bat.
3. The server starts quietly in the background using pythonw with no black
   terminal window left open.

### macOS

1. Open the gemx folder in Finder.
2. Double-click Start-ChelaX.command.
3. If macOS says the script cannot be opened from an unidentified developer,
   right-click Start-ChelaX.command, choose Open, and confirm Open.
4. The script prepares the chatx/data/server folder, starts the background
   server, and prints its running status.

## 3. Load the Extension in Chrome

1. Open Google Chrome and type chrome://extensions in the address bar.
2. Turn on the Developer mode switch in the top-right corner.
3. Click Load unpacked in the top-left corner.
4. Select the gemx folder (the folder that contains manifest.json) and click
   Select.
5. Open https://gemini.google.com and refresh the page. You will see the
   compact ChelaX bar near the top-right corner.

## 4. Note on the Optional Debugger Permission

ChelaX keeps the Chrome debugger permission optional. During normal interactive
chatting and file saving, Chrome will never show the yellow debugging banner at
the top of your tab. Background tab keep-awake is only used if you explicitly
grant the optional debugger permission later.

## 5. Checking Status, Auto-Start, and Stopping

You can run the built-in lifecycle helper from a terminal or PowerShell window
at any time:

```sh
python3 chatx/bin/chatx_ctl.py status
python3 chatx/bin/chatx_ctl.py doctor
python3 chatx/bin/chatx_ctl.py stop
```

To make ChelaX Server start automatically when you log in (LaunchAgent on
macOS, systemd user service on Linux, or Startup folder launcher on Windows):

```sh
python3 chatx/bin/chatx_ctl.py install-service
```

To remove automatic startup later:

```sh
python3 chatx/bin/chatx_ctl.py uninstall-service
```

## 6. Quick Troubleshooting

* **Red or orange dot in the ChelaX bar:** Double-click Start-ChelaX.bat
  (Windows) or Start-ChelaX.command (macOS), then open
  http://127.0.0.1:8766/ping in Chrome. You should see a short JSON reply with
  ok set to true.
* **Python not found on Windows:** Re-run the Python installer from python.org,
  choose Modify, and enable Add Python to environment variables.
* **Checking logs:** Runtime logs and PID files live under chatx/data/server/
  and are never uploaded anywhere.
