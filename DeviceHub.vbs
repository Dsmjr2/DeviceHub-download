' DeviceHub launcher. Starts the background server (devices, auto-switch, tray icon) with no console window if it is
' not already running, then opens DeviceHub as its own app window in Chrome (falls back to Edge).
' With /background (used by "Start with Windows") it only starts the server and tray icon.
' With /serve (started by this launcher itself) it runs the server and keeps it running: if the server crashes it is
' started again after 3 s, at most 5 times in 10 minutes (19 Oct 2026). A normal Quit, or a server that finds
' DeviceHub already running, exits with code 0 and is not restarted.
' With /afterupdate (helpers/install.ps1, when a DeviceHub window was open before it quit DeviceHub to update it) it
' opens a window only if the one that was open does not come back by itself (23 Oct 2026).
Set sh = CreateObject("WScript.Shell")
Set fs = CreateObject("Scripting.FileSystemObject")
dir = fs.GetParentFolderName(WScript.ScriptFullName)
' in the app's folder (1 Nov 2026, a new-setup audit): started from the installer, this script and the browser it opens
' kept the download or IExpress temp folder open, so it could not be deleted
sh.CurrentDirectory = dir
background = False
serve = False
afterUpdate = False
For Each a In WScript.Arguments
  If LCase(a) = "/background" Then background = True
  If LCase(a) = "/serve" Then serve = True
  If LCase(a) = "/afterupdate" Then afterUpdate = True
Next
Set penv = sh.Environment("Process")
' the port (DEVICEHUB_PORT, as the server reads it), so a test can run this beside the real copy
port = "5577"
If penv("DEVICEHUB_PORT") <> "" Then port = penv("DEVICEHUB_PORT")
' how long after an update to wait for the open window to come back (seconds)
windowWait = 15
If penv("DEVICEHUB_WINDOW_WAIT") <> "" Then windowWait = CInt(penv("DEVICEHUB_WINDOW_WAIT"))
' a test (tests/update-window.mjs) sets DEVICEHUB_LAUNCH_LOG: what would be started is written there instead
launchLog = penv("DEVICEHUB_LAUNCH_LOG")
Sub Launch(cmd, style)
  If launchLog <> "" Then
    Set lf = fs.OpenTextFile(launchLog, 8, True)
    lf.WriteLine cmd
    lf.Close
  Else
    sh.Run cmd, style, False
  End If
End Sub
' One taskbar button (13 Nov 2026): once the window is up, helpers\taskbar-id.ps1 (hidden) copies the window's taskbar app ID
' onto DeviceHub's own shortcuts, so the window groups under the pinned icon instead of opening a button of its own
' A window is about to open (18 Nov 2026): DeviceHub then looks for it every 100 ms and gives it DeviceHub's own taskbar
' button at once, instead of it showing on Chrome's button until the 5-second check (server.js brandSoon)
Sub Opening()
  On Error Resume Next
  Dim x
  Set x = CreateObject("MSXML2.ServerXMLHTTP.6.0")
  x.setTimeouts 500, 500, 500, 500
  x.Open "GET", "http://127.0.0.1:" & port & "/api/windows?opening=1", False
  x.Send
  Err.Clear
End Sub
Sub TaskbarId()
  Launch "powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & dir & "\helpers\taskbar-id.ps1""", 0
End Sub
' brings the DeviceHub window to the front (a test only notes it, so it never moves the real window)
Function Activate()
  If launchLog <> "" Then
    Launch "activate DeviceHub", 0
    Activate = True
  Else
    Activate = sh.AppActivate("DeviceHub")
  End If
End Function

' Is DeviceHub already answering on its port? (then a second watchdog has nothing to do)
Function Running()
  On Error Resume Next
  Running = False
  Set x = CreateObject("MSXML2.ServerXMLHTTP.6.0")
  ' 3 s for the answer (26 Dec 2026): right after a PC restart a server that is up can take over a second to reply
  x.setTimeouts 1000, 1000, 1000, 3000
  x.Open "GET", "http://127.0.0.1:" & port & "/api/version", False
  x.Send
  If Err.Number = 0 Then
    ' DeviceHub itself answers (another program on the port would answer differently)
    If x.Status = 200 And InStr(x.responseText, """version""") > 0 Then Running = True
  End If
  Err.Clear
End Function

' How many DeviceHub windows are open (0 when DeviceHub is not running yet)
Function WindowsOpen()
  ' its own variables: without Dim it used the script's i, and ended the wait loop below that counts with i
  Dim x, p, n, i
  On Error Resume Next
  WindowsOpen = 0
  Set x = CreateObject("MSXML2.ServerXMLHTTP.6.0")
  x.setTimeouts 1000, 1000, 1000, 1000
  x.Open "GET", "http://127.0.0.1:" & port & "/api/windows", False
  x.Send
  If Err.Number = 0 Then
    If x.Status = 200 Then
      p = InStr(x.responseText, """open"":")
      If p > 0 Then
        n = 0: i = p + 7
        Do While i <= Len(x.responseText) And IsNumeric(Mid(x.responseText, i, 1))
          n = n * 10 + CInt(Mid(x.responseText, i, 1)): i = i + 1
        Loop
        WindowsOpen = n
      End If
    End If
  End If
  Err.Clear
End Function

' logs\server.log (27 Oct 2026); beside the app on a version from before that; "" when there is none
Function LogPath()
  Dim f
  f = dir & "\logs\server.log"
  If Not fs.FileExists(f) Then f = dir & "\server.log"
  If Not fs.FileExists(f) Then f = ""
  LogPath = f
End Function
' What this start has written to the log: logStart is the log's size before it, so older lines do not count
Function StartLines()
  Dim f, t, base
  On Error Resume Next
  StartLines = ""
  f = LogPath()
  If f = "" Then Exit Function
  base = logStart
  ' moved to server.old.log by the launcher loop: all of it is this start's
  If fs.GetFile(f).Size < base Then base = 0
  Set t = fs.OpenTextFile(f, 1)
  If base > 0 Then t.Skip base
  If Not t.AtEndOfStream Then StartLines = vbLf & t.ReadAll
  t.Close
  Err.Clear
End Function
' How long to wait for this start, in seconds. A quiet log is not a failure (26 Dec 2026: after a PC restart, with
' everything else starting too, the server took over a minute; the launcher gave up at 45 s because the log had been
' quiet for 10 s, and DeviceHub came up by itself moments later). Only what the log says shortens the wait: a
' "[start]" line (the reason it stopped), or a second crash (after one, the keep-running loop's new start may be fine).
Function WaitLimit()
  Dim s
  s = StartLines()
  WaitLimit = 180
  If InStr(s, "restart 2 of 5") > 0 Then WaitLimit = 60
  If InStr(s, vbLf & "[start]") > 0 Then WaitLimit = 20
End Function

' Node.js: the copy shipped in runtime\ when there is one (the hand-off installer), else the one installed on the PC
nodeExe = "node"
If fs.FileExists(dir & "\runtime\node.exe") Then nodeExe = """" & dir & "\runtime\node.exe"""

' The keep-running loop is helpers\keep-running.bat in a hidden cmd (20 Oct 2026: ~4 MB instead of this script host's
' ~25 MB). /serve, from older shortcuts, starts it the same way.
keep = "cmd /c """"" & dir & "\helpers\keep-running.bat"""""
If serve Then
  Launch keep, 0
  WScript.Quit
End If

' One launcher at a time (26 Dec 2026: three clicks during a slow start showed three messages). The one already waiting
' opens the window, so a second just leaves. Windows lets go of the file when its launcher ends, however it ends.
Function TakeLock(name)
  On Error Resume Next
  Set TakeLock = Nothing
  Set TakeLock = fs.OpenTextFile(sh.ExpandEnvironmentStrings("%TEMP%") & "\devicehub-" & name & "-" & port & ".lock", 2, True)
  If Err.Number = 70 Then WScript.Quit
  Err.Clear
End Function
If Not background Then Set onlyOne = TakeLock("opening")

' when this start began, and the log's size then (StartLines above)
startedAt = Now
logStart = 0
If LogPath() <> "" Then logStart = fs.GetFile(LogPath()).Size
Launch keep, 0
If background Then WScript.Quit

' A DeviceHub window already open (it keeps a live-update stream to the server): bring it to the front instead of
' opening a second one (20 Oct 2026: six restarts had left six windows, ~440 MB)
If WindowsOpen() > 0 Then
  If Activate() Then WScript.Quit
End If

' Wait for DeviceHub to answer, up to WaitLimit above. If it does not, say why in plain words instead of opening a
' window onto nothing (20 Oct 2026); the reason is this start's last "[start]" line in server.log when the server wrote
' one (e.g. its port taken by another program).
' Already answering (the tray icon reopening a window it closed after 5 minutes minimized, 26 Oct 2026): no wait.
' Looked for every 200 ms (18 Nov 2026, Shawn: "it should load faster"), every second after the first 20 s
up = Running()
Do While Not up
  waited = DateDiff("s", startedAt, Now)
  If waited >= 20 Then
    If waited >= WaitLimit() Then Exit Do
    WScript.Sleep 1000
  Else
    WScript.Sleep 200
  End If
  up = Running()
Loop
If Not up Then
  reason = "It did not start within " & DateDiff("s", startedAt, Now) & " seconds."
  For Each ln In Split(Replace(StartLines(), vbCr, ""), vbLf)
    If InStr(ln, "[start]") = 1 Then reason = Mid(ln, 9)
  Next
  ' one message at a time, but the shortcut works again while it shows (DeviceHub may have come up since)
  Set oneMessage = TakeLock("message")
  Set onlyOne = Nothing
  If launchLog <> "" Then
    Launch "could not start", 0
    ' a test can keep the "message" open this long
    If penv("DEVICEHUB_TEST_MESSAGE_MS") <> "" Then WScript.Sleep CLng(penv("DEVICEHUB_TEST_MESSAGE_MS"))
    WScript.Quit
  End If
  MsgBox "DeviceHub could not start." & vbCrLf & vbCrLf & reason & vbCrLf & vbCrLf & "Details: " & dir & "\logs\server.log", vbExclamation + vbSystemModal, "DeviceHub"
  WScript.Quit
End If
' Just updated: the window that was open reloads itself once DeviceHub answers again, and its live stream (counted by
' /api/windows) comes back within a few seconds. Wait for it instead of opening a second window (23 Oct 2026, a
' friend's PC: two windows after every update, because the check above ran while DeviceHub was still starting).
If afterUpdate Then
  For w = 1 To windowWait
    If WindowsOpen() > 0 Then
      Activate
      WScript.Quit
    End If
    WScript.Sleep 1000
  Next
End If
' a window that came back while DeviceHub started
If WindowsOpen() > 0 Then
  If Activate() Then WScript.Quit
End If
' 32-bit Chrome under Program Files (x86) and Edge under Program Files too (1 Nov 2026, a new-setup audit); Chrome first
pf = sh.ExpandEnvironmentStrings("%ProgramFiles%")
pf86 = sh.ExpandEnvironmentStrings("%ProgramFiles(x86)%")
chrome = pf & "\Google\Chrome\Application\chrome.exe"
If Not fs.FileExists(chrome) Then chrome = pf86 & "\Google\Chrome\Application\chrome.exe"
If Not fs.FileExists(chrome) Then chrome = sh.ExpandEnvironmentStrings("%LocalAppData%") & "\Google\Chrome\Application\chrome.exe"
' a test (tests/update-window.mjs, with DEVICEHUB_LAUNCH_LOG) can pretend Chrome is not installed, to check the Edge fallback
If launchLog <> "" And penv("DEVICEHUB_TEST_NO_CHROME") = "1" Then chrome = ""
If Not fs.FileExists(chrome) Then chrome = pf86 & "\Microsoft\Edge\Application\msedge.exe"
If Not fs.FileExists(chrome) Then chrome = pf & "\Microsoft\Edge\Application\msedge.exe"
' ... or that neither is
If launchLog <> "" And penv("DEVICEHUB_TEST_NO_BROWSER") = "1" Then chrome = ""
' neither: plain words instead of a script error (1 Nov 2026, a new-setup audit)
If Not fs.FileExists(chrome) Then
  If launchLog <> "" Then
    Launch "no browser", 0
  Else
    MsgBox "DeviceHub needs Google Chrome or Microsoft Edge to show its window. Install one, then open DeviceHub again.", vbExclamation, "DeviceHub"
  End If
  WScript.Quit
End If
' Opens maximized (Shawn, 19 Oct 2026: "opens full screen").
' Its own small Chrome profile (window-profile\): an app window in the main profile takes the title bar colour from
' Shawn's Chrome theme (blue). Installed as an app there (one click, 19 Oct 2026), the window uses the app's exact
' colour; until then it opens as a plain app window. Nothing from the main profile is used.
' No extensions and no Chrome component downloads in this window (19 Oct 2026): Adobe's and others were loading
' into it, and Chrome's AI models and lists had grown the profile to 221 MB; DeviceHub needs none of them.
' Light window (20 Oct 2026, for the laptop): DeviceHub opens as an app window in the Chrome already running, which
' shares Chrome's own processes (measured: +182 MB instead of ~550 MB for a Chrome of its own; same engine, same
' speed). Its title bar then follows the Chrome theme. settings.json "lightWindow" true / false (Settings > Startup,
' per PC, never synced). On by default (26 Oct 2026, Shawn): when it is not set, every PC uses it (before, only a PC
' with a battery did); a saved false keeps DeviceHub's own window. Measured 26 Oct 2026: its own window ~620 MB.
' Without Chrome, chrome above is Edge's msedge.exe and the same happens there: an app window in the person's own Edge.
light = True
' data\settings.json (27 Oct 2026, helpers/data-migrate.js); beside the app until the server has moved it there
settingsFile = dir & "\data\settings.json"
If Not fs.FileExists(settingsFile) Then settingsFile = dir & "\settings.json"
If fs.FileExists(settingsFile) Then
  txt = fs.OpenTextFile(settingsFile, 1).ReadAll
  If InStr(txt, """lightWindow"": false") > 0 Or InStr(txt, """lightWindow"":false") > 0 Then light = False
End If
' a browser never opened on this PC (a new PC, 1 Nov 2026, a new-setup audit): in the person's own profile its welcome and
' sign-in screens would come before DeviceHub, so this start uses DeviceHub's own window (no first-run screens there)
userData = sh.ExpandEnvironmentStrings("%LocalAppData%") & "\Google\Chrome\User Data"
If InStr(LCase(chrome), "msedge") > 0 Then userData = sh.ExpandEnvironmentStrings("%LocalAppData%") & "\Microsoft\Edge\User Data"
If light And Not fs.FileExists(userData & "\Local State") Then light = False
' (30 Nov 2026, Shawn's Task Manager: "Google Chrome (13)" at 690 MB with only DeviceHub open) the low-memory window
' saves memory only when the browser is already running: then DeviceHub's window shares its processes (+~180 MB). With
' no browser running, joining it started the whole browser for DeviceHub (the person's profile, every extension and its
' page processes: ~740 MB measured). Then DeviceHub's own window opens instead (no extensions: ~360 MB measured).
' A browser running counts only as its main process in the person's own profile (no --type, no --user-data-dir):
' DeviceHub's own window and test or headless browsers do not count. The test sets DEVICEHUB_BROWSER_RUNNING instead.
Function BrowserRunning()
  Dim exe, procs, p, cl
  BrowserRunning = False
  If launchLog <> "" Then
    BrowserRunning = (penv("DEVICEHUB_BROWSER_RUNNING") = "1")
    Exit Function
  End If
  On Error Resume Next
  exe = LCase(fs.GetFileName(chrome))
  Set procs = GetObject("winmgmts:").ExecQuery("SELECT CommandLine FROM Win32_Process WHERE Name = '" & exe & "'")
  For Each p In procs
    cl = LCase(p.CommandLine & "")
    If InStr(cl, "--type=") = 0 And InStr(cl, "--user-data-dir") = 0 And InStr(cl, "--headless") = 0 Then
      BrowserRunning = True
      Exit For
    End If
  Next
  Err.Clear
End Function
' (30 Nov 2026, Shawn: "still grey") and only when DeviceHub is installed as an app in that browser: a plain app
' window there takes the browser theme's title bar (his Chrome theme's teal); the installed app takes DeviceHub's.
' Otherwise DeviceHub's own window, whose title bar has the backdrop's colour (themeArg below). Checked after AppProfile.
If light Then light = BrowserRunning()
Opening
' DeviceHub installed as a Chrome (or Edge) app in the person's own browser (18 Nov 2026, Shawn: "can we not make the
' top bar the same theme as the theme in device hub"; Settings > Install as an app): that app opens instead. Chrome
' gives an installed app DeviceHub's colours in its title bar (the page's theme colour, which follows Settings >
' Appearance) and its own taskbar button from the first moment; a plain app window takes the browser theme's colours
' and Chrome's button. The profile the browser used last is tried first, then any profile that has it.
appId = "gbcckkpijkfkcllfaiefimkinkmpohlk"
Function AppProfile()
  Dim txt, p, q, last, f
  AppProfile = ""
  If launchLog <> "" Then
    AppProfile = penv("DEVICEHUB_TEST_APP_PROFILE")   ' the test says where the app is installed
    Exit Function
  End If
  If port <> "5577" Then Exit Function   ' the app is DeviceHub at localhost:5577 (a test copy on another port is not it)
  On Error Resume Next
  txt = fs.OpenTextFile(userData & "\Local State", 1).ReadAll
  p = InStr(txt, """last_used"":""")
  If p > 0 Then
    q = InStr(p + 13, txt, """")
    If q > p + 13 Then last = Mid(txt, p + 13, q - p - 13)
  End If
  If last <> "" And InStr(last, "\") = 0 And InStr(last, "..") = 0 Then
    If fs.FolderExists(userData & "\" & last & "\Web Applications\Manifest Resources\" & appId) Then
      AppProfile = last
      Exit Function
    End If
  End If
  For Each f In fs.GetFolder(userData).SubFolders
    If fs.FolderExists(f.Path & "\Web Applications\Manifest Resources\" & appId) Then
      AppProfile = f.Name
      Exit Function
    End If
  Next
  Err.Clear
End Function
If light Then light = (AppProfile() <> "")
If light Then
  appProf = AppProfile()
  If appProf <> "" Then
    Launch """" & chrome & """" & " --profile-directory=""" & appProf & """ --app-id=" & appId, 1
  Else
    Launch """" & chrome & """" & " --app=http://localhost:" & port & "/ --start-maximized", 1
  End If
  TaskbarId
  WScript.Quit
End If
' its page cache kept to 8 MB, and none of Chrome's downloaded models: a page served from this PC needs neither
' (27 Oct 2026: the folder had grown to 181 MB, 47 MB of it cache and about 80 MB models)
' No spare renderer (27 Oct 2026, measured headless with these flags): Chrome keeps one empty page process ready for
' the next tab; this window has one page, so it saved about 12 MB and a process. Nothing else tried saved memory
' without a cost: site isolation off saved nothing more (and links open in this profile), low-end mode trades
' picture quality, the rest (sync, pings, crash, V8, GPU memory caps, one renderer) measured within the noise.
' Drawn by the CPU, --disable-gpu (3 Dec 2026, Shawn: "mainly less memory"; measured headless at 2560x1440 on the RTX
' 4070): Chrome's graphics process held 140-270 MB at rest and 544-603 MB while switching pages and scrolling, with
' ~5x the CPU; drawn by the CPU it stays at ~33 MB, the page process ~40 MB more, and the CPU time is lower. The page
' uses no WebGL, so nothing it draws needs the graphics card. The blur effects made no measurable difference either way.
profile = dir & "\window-profile"
' Its title bar in the backdrop's colour (30 Nov 2026, Shawn: "fix the title bar colour on the own window"): a plain app
' window takes the profile's Chrome theme (grey), so this profile gets a theme made from that one colour, from the
' server (/api/window-color, "r,g,b"). Chrome keeps it in the profile; nothing if the server does not answer.
Function WindowColor()
  On Error Resume Next
  Dim x, t
  WindowColor = ""
  Set x = CreateObject("MSXML2.ServerXMLHTTP.6.0")
  x.setTimeouts 500, 500, 500, 500
  x.Open "GET", "http://127.0.0.1:" & port & "/api/window-color", False
  x.Send
  If Err.Number = 0 Then
    If x.Status = 200 Then
      t = Trim(x.responseText)
      Set re = New RegExp
      re.Pattern = "^\d{1,3},\d{1,3},\d{1,3}$"
      If re.Test(t) Then WindowColor = " --install-autogenerated-theme=" & t
    End If
  End If
  Err.Clear
End Function
themeArg = WindowColor()
If fs.FolderExists(profile & "\Default\Web Applications\Manifest Resources\" & appId) Then
  Launch """" & chrome & """" & " --user-data-dir=""" & profile & """ --no-first-run --no-default-browser-check --hide-crash-restore-bubble --disable-extensions --disable-component-update --disk-cache-size=8388608 --disable-gpu --disable-features=OptimizationGuideModelDownloading,OptimizationHints,OptimizationTargetPrediction,SpareRendererForSitePerProcess --start-maximized" & themeArg & " --app-id=" & appId, 1
Else
  Launch """" & chrome & """" & " --user-data-dir=""" & profile & """ --no-first-run --no-default-browser-check --hide-crash-restore-bubble --disable-extensions --disable-component-update --disk-cache-size=8388608 --disable-gpu --disable-features=OptimizationGuideModelDownloading,OptimizationHints,OptimizationTargetPrediction,SpareRendererForSitePerProcess --app=http://localhost:" & port & "/ --start-maximized" & themeArg, 1
End If
TaskbarId
