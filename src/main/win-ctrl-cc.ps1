param(
  [int]$ThresholdMs = 450,
  [int]$Enabled = 1
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$csharpSource = @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class DeedleCtrlCCHook
{
    private const int WH_KEYBOARD_LL = 13;
    private const int WM_KEYDOWN = 0x0100;
    private const int WM_KEYUP = 0x0101;
    private const int WM_SYSKEYDOWN = 0x0104;
    private const int WM_SYSKEYUP = 0x0105;
    private const int WM_QUIT = 0x0012;

    private const int VK_SHIFT = 0x10;
    private const int VK_CONTROL = 0x11;
    private const int VK_MENU = 0x12;
    private const int VK_LCONTROL = 0xA2;
    private const int VK_RCONTROL = 0xA3;
    private const int VK_LWIN = 0x5B;
    private const int VK_RWIN = 0x5C;
    private const int VK_C = 0x43;

    private const uint CF_UNICODETEXT = 13;

    private delegate IntPtr LowLevelKeyboardProc(int nCode, IntPtr wParam, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    private struct KBDLLHOOKSTRUCT
    {
        public uint vkCode;
        public uint scanCode;
        public uint flags;
        public uint time;
        public UIntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT
    {
        public int x;
        public int y;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MSG
    {
        public IntPtr hwnd;
        public uint message;
        public IntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public POINT pt;
    }

    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelKeyboardProc lpfn, IntPtr hMod, uint dwThreadId);

    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool UnhookWindowsHookEx(IntPtr hhk);

    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

    [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern IntPtr GetModuleHandle(string lpModuleName);

    [DllImport("user32.dll", CharSet = CharSet.Auto)]
    private static extern int GetMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);

    [DllImport("user32.dll")]
    private static extern bool TranslateMessage(ref MSG lpMsg);

    [DllImport("user32.dll", CharSet = CharSet.Auto)]
    private static extern IntPtr DispatchMessage(ref MSG lpMsg);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool PostThreadMessage(uint idThread, uint Msg, IntPtr wParam, IntPtr lParam);

    [DllImport("kernel32.dll")]
    private static extern uint GetCurrentThreadId();

    [DllImport("user32.dll")]
    private static extern short GetAsyncKeyState(int vKey);

    [DllImport("user32.dll")]
    private static extern uint GetClipboardSequenceNumber();

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool OpenClipboard(IntPtr hWndNewOwner);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CloseClipboard();

    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr GetClipboardData(uint uFormat);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GlobalLock(IntPtr hMem);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GlobalUnlock(IntPtr hMem);

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    private static IntPtr _hookId = IntPtr.Zero;
    private static LowLevelKeyboardProc _procDelegate;
    private static uint _mainThreadId = 0;

    private static volatile bool _enabled = true;
    private static volatile int _thresholdMs = 450;

    private static readonly Stopwatch _stopwatch = Stopwatch.StartNew();
    private static long _lastCtrlCMs = 0;
    private static uint _seqAtFirstCopy = 0;
    private static bool _cIsDown = false;
    private static readonly object _emitLock = new object();

    public static void Run(int initialThresholdMs, bool initialEnabled)
    {
        _thresholdMs = ClampThreshold(initialThresholdMs);
        _enabled = initialEnabled;
        _mainThreadId = GetCurrentThreadId();
        _procDelegate = HookCallback;

        using (Process curProcess = Process.GetCurrentProcess())
        using (ProcessModule curModule = curProcess.MainModule)
        {
            IntPtr hMod = curModule != null ? GetModuleHandle(curModule.ModuleName) : IntPtr.Zero;
            _hookId = SetWindowsHookEx(WH_KEYBOARD_LL, _procDelegate, hMod, 0);
        }

        if (_hookId == IntPtr.Zero)
        {
            int err = Marshal.GetLastWin32Error();
            EmitJson("{\"event\":\"error\",\"message\":\"SetWindowsHookEx failed: " + err + "\"}");
            return;
        }

        Thread stdinThread = new Thread(StdinReaderLoop);
        stdinThread.IsBackground = true;
        stdinThread.Start();

        EmitJson("{\"event\":\"ready\"}");

        try
        {
            MSG msg;
            while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0)
            {
                TranslateMessage(ref msg);
                DispatchMessage(ref msg);
            }
        }
        finally
        {
            if (_hookId != IntPtr.Zero)
            {
                UnhookWindowsHookEx(_hookId);
                _hookId = IntPtr.Zero;
            }
        }
    }

    private static int ClampThreshold(int val)
    {
        if (val < 200) return 200;
        if (val > 1000) return 1000;
        return val;
    }

    private static void StdinReaderLoop()
    {
        try
        {
            string line;
            while ((line = Console.In.ReadLine()) != null)
            {
                string trimmed = line.Trim();
                if (trimmed.Length == 0) continue;

                if (trimmed.StartsWith("ENABLE ", StringComparison.OrdinalIgnoreCase))
                {
                    string arg = trimmed.Substring(7).Trim();
                    _enabled = (arg == "1" || arg.Equals("true", StringComparison.OrdinalIgnoreCase));
                    if (!_enabled)
                    {
                        _lastCtrlCMs = 0;
                    }
                }
                else if (trimmed.StartsWith("THRESHOLD ", StringComparison.OrdinalIgnoreCase))
                {
                    int parsed;
                    if (int.TryParse(trimmed.Substring(10).Trim(), out parsed))
                    {
                        _thresholdMs = ClampThreshold(parsed);
                    }
                }
                else if (trimmed.Equals("QUIT", StringComparison.OrdinalIgnoreCase))
                {
                    break;
                }
            }
        }
        catch
        {
            // Exit on stdin error
        }

        if (_mainThreadId != 0)
        {
            PostThreadMessage(_mainThreadId, WM_QUIT, IntPtr.Zero, IntPtr.Zero);
        }
    }

    private static bool IsKeyDown(int vKey)
    {
        return (GetAsyncKeyState(vKey) & 0x8000) != 0;
    }

    private static IntPtr HookCallback(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode >= 0 && _enabled)
        {
            int msg = wParam.ToInt32();
            KBDLLHOOKSTRUCT kb = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
            int vk = (int)kb.vkCode;

            if (msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN)
            {
                if (vk == VK_C)
                {
                    if (!_cIsDown)
                    {
                        _cIsDown = true;
                        bool ctrlDown = IsKeyDown(VK_CONTROL) || IsKeyDown(VK_LCONTROL) || IsKeyDown(VK_RCONTROL);
                        bool altDown = IsKeyDown(VK_MENU);
                        bool shiftDown = IsKeyDown(VK_SHIFT);
                        bool winDown = IsKeyDown(VK_LWIN) || IsKeyDown(VK_RWIN);

                        if (ctrlDown && !altDown && !shiftDown && !winDown)
                        {
                            long now = _stopwatch.ElapsedMilliseconds;
                            int threshold = _thresholdMs;
                            if (_lastCtrlCMs > 0 && (now - _lastCtrlCMs) >= 25 && (now - _lastCtrlCMs) <= threshold)
                            {
                                _lastCtrlCMs = 0;
                                uint seqSnapshot = _seqAtFirstCopy;
                                uint fgPid = 0;
                                IntPtr fgHwnd = GetForegroundWindow();
                                if (fgHwnd != IntPtr.Zero)
                                {
                                    GetWindowThreadProcessId(fgHwnd, out fgPid);
                                }
                                ThreadPool.QueueUserWorkItem(delegate { HandleDoubleCopy(seqSnapshot, fgPid); });
                            }
                            else
                            {
                                _lastCtrlCMs = now;
                                _seqAtFirstCopy = GetClipboardSequenceNumber();
                            }
                        }
                        else
                        {
                            _lastCtrlCMs = 0;
                        }
                    }
                }
                else if (vk != VK_CONTROL && vk != VK_LCONTROL && vk != VK_RCONTROL)
                {
                    _lastCtrlCMs = 0;
                }
            }
            else if (msg == WM_KEYUP || msg == WM_SYSKEYUP)
            {
                if (vk == VK_C)
                {
                    _cIsDown = false;
                }
            }
        }

        return CallNextHookEx(_hookId, nCode, wParam, lParam);
    }

    private static void HandleDoubleCopy(uint seqBefore, uint fgPid)
    {
        try
        {
            Thread.Sleep(70);
            for (int i = 0; i < 5; i++)
            {
                if (GetClipboardSequenceNumber() != seqBefore)
                {
                    break;
                }
                Thread.Sleep(20);
            }

            string text = ReadClipboardTextWithRetry();
            string payload = "{\"event\":\"ctrl_cc\",\"fgPid\":" + fgPid + ",\"text\":\"" + EscapeJson(text) + "\"}";
            EmitJson(payload);
        }
        catch
        {
            // Ignore transient clipboard failures
        }
    }

    private static string ReadClipboardTextWithRetry()
    {
        for (int attempt = 0; attempt < 6; attempt++)
        {
            if (OpenClipboard(IntPtr.Zero))
            {
                try
                {
                    IntPtr handle = GetClipboardData(CF_UNICODETEXT);
                    if (handle == IntPtr.Zero)
                    {
                        return string.Empty;
                    }
                    IntPtr ptr = GlobalLock(handle);
                    if (ptr == IntPtr.Zero)
                    {
                        return string.Empty;
                    }
                    try
                    {
                        return Marshal.PtrToStringUni(ptr) ?? string.Empty;
                    }
                    finally
                    {
                        GlobalUnlock(handle);
                    }
                }
                finally
                {
                    CloseClipboard();
                }
            }
            Thread.Sleep(25);
        }
        return string.Empty;
    }

    private static string EscapeJson(string s)
    {
        if (string.IsNullOrEmpty(s)) return string.Empty;
        StringBuilder sb = new StringBuilder(s.Length + 16);
        foreach (char c in s)
        {
            switch (c)
            {
                case '\\': sb.Append("\\\\"); break;
                case '"': sb.Append("\\\""); break;
                case '\r': sb.Append("\\r"); break;
                case '\n': sb.Append("\\n"); break;
                case '\t': sb.Append("\\t"); break;
                case '\b': sb.Append("\\b"); break;
                case '\f': sb.Append("\\f"); break;
                default:
                    if (c < 32)
                    {
                        sb.Append("\\u").Append(((int)c).ToString("x4"));
                    }
                    else
                    {
                        sb.Append(c);
                    }
                    break;
            }
        }
        return sb.ToString();
    }

    private static void EmitJson(string jsonLine)
    {
        lock (_emitLock)
        {
            Console.Out.WriteLine(jsonLine);
            Console.Out.Flush();
        }
    }
}
'@

Add-Type -TypeDefinition $csharpSource -Language CSharp
[DeedleCtrlCCHook]::Run($ThresholdMs, ($Enabled -ne 0))
