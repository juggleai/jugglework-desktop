# Only invoked with window handles obtained from the two disposable Electron processes.
param(
  [Parameter(Mandatory=$true)][UInt64]$Bar,
  [Parameter(Mandatory=$true)][UInt32]$BarPid,
  [Parameter(Mandatory=$true)][UInt64]$Target,
  [Parameter(Mandatory=$true)][UInt32]$TargetPid,
  [Parameter(Mandatory=$true)][int]$HasPoint,
  [Parameter(Mandatory=$true)][int]$X,
  [Parameter(Mandatory=$true)][int]$Y
)
$ErrorActionPreference = 'Stop'
try {
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class ShareBarNativeProbe {
  [StructLayout(LayoutKind.Sequential)] struct Point { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd, uint command);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll", EntryPoint="GetWindowLongW", SetLastError=true)] static extern int GetWindowLong(IntPtr hwnd, int index);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);

  static bool IsOwned(IntPtr handle, uint expected) {
    uint pid;
    return handle != IntPtr.Zero && expected != 0 && GetWindowThreadProcessId(handle, out pid) != 0 && pid == expected;
  }

  public static object Read(ulong barId, uint barPid, ulong targetId, uint targetPid, bool hasPoint, int x, int y) {
    var bar = new IntPtr(unchecked((long)barId));
    var target = new IntPtr(unchecked((long)targetId));
    if (bar == target || barPid == targetPid || !IsOwned(bar, barPid) || !IsOwned(target, targetPid))
      throw new InvalidOperationException();

    // GW_HWNDNEXT is explicit Z order. Compare handle equality only; bound the walk if Z order changes.
    bool barAbove = Below(bar, target), targetAbove = Below(target, bar);
    string z = barAbove == targetAbove ? "unknown" : barAbove ? "bar-above-target" : "target-above-bar";

    string hit = "not-sampled";
    if (hasPoint) {
      // Match Electron's screen.dipToScreenPoint result. If unavailable, avoid misleading coordinates.
      IntPtr previous = SetThreadDpiAwarenessContext(new IntPtr(-4)); // PMv2 on this helper thread only
      if (previous != IntPtr.Zero) {
        try {
          Rect frame;
          if (GetWindowRect(bar, out frame) && x >= frame.Left && x < frame.Right && y >= frame.Top && y < frame.Bottom) {
            IntPtr hwnd = WindowFromPoint(new Point { X = x, Y = y });
            IntPtr root = hwnd == IntPtr.Zero ? IntPtr.Zero : GetAncestor(hwnd, 2); // GA_ROOT, not the owner chain
            hit = root == bar || hwnd == bar ? "bar" : root == target || hwnd == target ? "target" :
                  hwnd == IntPtr.Zero ? "none" : "other";
          }
        } finally { SetThreadDpiAwarenessContext(previous); }
      }
    }
    var fg = GetForegroundWindow();
    return new { foreground = fg == bar ? "bar" : fg == target ? "target" : "neither",
      zOrder = z, hit = hit, barTopmost = (GetWindowLong(bar, -20) & 8) != 0,
      targetTopmost = (GetWindowLong(target, -20) & 8) != 0 };
  }

  static bool Below(IntPtr start, IntPtr wanted) {
    IntPtr current = start;
    for (int i = 0; i < 4096; i++) {
      current = GetWindow(current, 2); // GW_HWNDNEXT
      if (current == wanted) return true;
      if (current == IntPtr.Zero || current == start) break;
    }
    return false;
  }
}
'@
  [ShareBarNativeProbe]::Read($Bar, $BarPid, $Target, $TargetPid, ($HasPoint -eq 1), $X, $Y) | ConvertTo-Json -Compress
} catch { exit 1 }
