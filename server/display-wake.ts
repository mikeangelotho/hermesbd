import { execFile } from 'node:child_process';
import { join } from 'node:path';

const DEFAULT_COOLDOWN_MS = 30_000;
const WAKE_TIMEOUT_MS = 5_000;

const WAKE_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class HermesDisplayWake {
  [StructLayout(LayoutKind.Sequential)]
  public struct MOUSEINPUT {
    public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
  }
  [StructLayout(LayoutKind.Explicit)]
  public struct INPUT {
    [FieldOffset(0)] public uint type;
    [FieldOffset(8)] public MOUSEINPUT mi;
  }
  [DllImport("user32.dll", SetLastError = true)]
  public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
  [DllImport("kernel32.dll")]
  public static extern uint SetThreadExecutionState(uint esFlags);
  public static void Wake() {
    var input = new INPUT[1];
    input[0].type = 0;
    input[0].mi.dwFlags = 0x0001;
    SendInput(1, input, Marshal.SizeOf(typeof(INPUT)));
    SetThreadExecutionState(0x00000002u);
  }
}
'@
[HermesDisplayWake]::Wake()
`.trim();

/** Issues a lightweight zero-delta input + ES_DISPLAY_REQUIRED pulse to wake an idle Windows monitor. */
export function wakeWindowsDisplay(): Promise<void> {
  if (process.platform !== 'win32') return Promise.resolve();
  const ps = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise((resolve, reject) => {
    execFile(
      ps,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', WAKE_SCRIPT],
      { timeout: WAKE_TIMEOUT_MS, windowsHide: true },
      error => (error ? reject(error) : resolve()),
    );
  });
}

export interface DisplayWakerOptions {
  cooldownMs?: number;
  now?: () => number;
  wake?: () => Promise<void>;
  onError?: (error: unknown) => void;
}

export function createDisplayWaker(options: DisplayWakerOptions = {}) {
  const cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
  const now = options.now ?? Date.now;
  const wake = options.wake ?? wakeWindowsDisplay;
  let lastWakeAt = -Infinity;
  let inflight = false;

  function trigger(): boolean {
    const current = now();
    if (inflight || current - lastWakeAt < cooldownMs) return false;
    inflight = true;
    lastWakeAt = current;
    void wake()
      .catch(error => { options.onError?.(error); })
      .finally(() => { inflight = false; });
    return true;
  }

  return { trigger };
}
