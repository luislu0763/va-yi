const { EventEmitter } = require('events');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function clampThreshold(ms) {
  const n = Math.round(Number(ms) || 450);
  return Math.max(200, Math.min(1000, n));
}

function resolveHookScriptPath() {
  const localScript = path.join(__dirname, 'win-ctrl-cc.ps1');
  // When packaged inside Electron app.asar, extract script to temp so powershell.exe can execute -File
  if (localScript.includes('.asar')) {
    const tempScript = path.join(os.tmpdir(), 'deedle-lite-win-ctrl-cc.ps1');
    const source = fs.readFileSync(localScript, 'utf8');
    fs.writeFileSync(tempScript, source, 'utf8');
    return tempScript;
  }
  return localScript;
}

class WinCtrlCCHelper extends EventEmitter {
  constructor(options = {}) {
    super();
    this.enabled = options.enabled !== false;
    this.thresholdMs = clampThreshold(options.thresholdMs);
    this.child = null;
    this.stdoutBuffer = '';
    this.stopping = false;
    this.isReady = false;
    this._exitHandler = () => this.stop();
  }

  start() {
    if (process.platform !== 'win32') return false;
    if (this.child) return true;

    this.stopping = false;
    this.isReady = false;

    let scriptPath;
    try {
      scriptPath = resolveHookScriptPath();
    } catch (err) {
      this.emit('error', err);
      return false;
    }

    const args = [
      '-NoProfile',
      '-NonInteractive',
      '-WindowStyle',
      'Hidden',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      scriptPath,
      '-ThresholdMs',
      String(this.thresholdMs),
      '-Enabled',
      this.enabled ? '1' : '0'
    ];

    const child = spawn('powershell.exe', args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });
    this.child = child;
    process.once('exit', this._exitHandler);

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      this.stdoutBuffer += chunk;
      let idx;
      while ((idx = this.stdoutBuffer.indexOf('\n')) !== -1) {
        const line = this.stdoutBuffer.slice(0, idx).trim();
        this.stdoutBuffer = this.stdoutBuffer.slice(idx + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.event === 'ready') {
            this.isReady = true;
            this.emit('ready');
          } else if (msg.event === 'ctrl_cc') {
            this.emit('ctrl-cc', {
              text: typeof msg.text === 'string' ? msg.text : '',
              fgPid: Number(msg.fgPid || 0)
            });
          } else if (msg.event === 'error') {
            this.emit('error', new Error(msg.message || 'WinCtrlCCHelper error'));
          }
        } catch (_) {
          // Ignore non-JSON lines
        }
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      const text = String(chunk || '').trim();
      if (text) {
        this.emit('stderr', text);
      }
    });

    child.on('error', (err) => {
      this.emit('error', err);
    });

    child.on('exit', (code) => {
      process.removeListener('exit', this._exitHandler);
      if (this.child === child) {
        this.child = null;
      }
      this.isReady = false;
      this.emit('exit', code);
    });

    return true;
  }

  updateConfig({ enabled, thresholdMs } = {}) {
    if (typeof enabled === 'boolean') {
      this.enabled = enabled;
    }
    if (thresholdMs !== undefined) {
      this.thresholdMs = clampThreshold(thresholdMs);
    }

    if (this.child && this.child.stdin && !this.child.stdin.destroyed) {
      try {
        if (typeof enabled === 'boolean') {
          this.child.stdin.write(`ENABLE ${this.enabled ? '1' : '0'}\n`);
        }
        if (thresholdMs !== undefined) {
          this.child.stdin.write(`THRESHOLD ${this.thresholdMs}\n`);
        }
      } catch (_) {
        // Ignore pipe errors during shutdown
      }
    }
  }

  stop() {
    if (this.stopping) return;
    this.stopping = true;
    process.removeListener('exit', this._exitHandler);

    const child = this.child;
    if (!child) return;

    try {
      if (child.stdin && !child.stdin.destroyed) {
        child.stdin.write('QUIT\n');
        child.stdin.end();
      }
    } catch (_) {
      // Ignore write errors
    }

    const killTimer = setTimeout(() => {
      if (!child.killed) {
        try {
          child.kill('SIGTERM');
        } catch (_) {}
      }
    }, 800);
    if (killTimer.unref) killTimer.unref();

    child.once('exit', () => {
      clearTimeout(killTimer);
      if (this.child === child) {
        this.child = null;
      }
    });
  }
}

/**
 * Best-effort Windows foreground activation by window title substring (used in Instant/Web mode).
 */
function focusWindowByTitleSubstring(titleSubstr = 'Va译') {
  if (process.platform !== 'win32') return;
  const safeTitle = String(titleSubstr || 'Va译').replace(/'/g, "''");
  const psScript = `
$code = @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class WinFocus {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  public static void FocusByTitle(string substr) {
    EnumWindows(delegate(IntPtr hWnd, IntPtr lParam) {
      if (!IsWindowVisible(hWnd)) return true;
      StringBuilder sb = new StringBuilder(256);
      GetWindowText(hWnd, sb, sb.Capacity);
      if (sb.ToString().IndexOf(substr, StringComparison.OrdinalIgnoreCase) >= 0) {
        ShowWindow(hWnd, 9);
        SetWindowPos(hWnd, new IntPtr(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0040);
        SetForegroundWindow(hWnd);
        SetWindowPos(hWnd, new IntPtr(-2), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0040);
        return false;
      }
      return true;
    }, IntPtr.Zero);
  }
}
'@
Add-Type -TypeDefinition $code -Language CSharp
[WinFocus]::FocusByTitle('${safeTitle}')
`;
  try {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', psScript],
      { stdio: 'ignore', windowsHide: true, detached: true }
    );
    child.unref();
  } catch (_) {}
}

module.exports = {
  WinCtrlCCHelper,
  focusWindowByTitleSubstring
};
