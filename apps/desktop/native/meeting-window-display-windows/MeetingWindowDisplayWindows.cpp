#include <windows.h>

#include <cstdint>
#include <cstdio>
#include <limits>

namespace {
HWND ParseWindowHandle(const wchar_t* text) {
    std::uintptr_t value = 0;
    for (; *text; ++text) {
        if (*text < L'0' || *text > L'9') return nullptr;
        const auto digit = static_cast<std::uintptr_t>(*text - L'0');
        if (value > (std::numeric_limits<std::uintptr_t>::max() - digit) / 10) return nullptr;
        value = value * 10 + digit;
    }
    return value == 0 ? nullptr : reinterpret_cast<HWND>(value);
}

bool LocateWindow(HWND window, POINT& point) {
    if (!window || !SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)) return false;
    if (!IsWindow(window) || !IsWindowVisible(window) || IsIconic(window)) return false;

    // DEFAULTTONULL chooses the greatest overlap without falling back to a nearby screen.
    const HMONITOR monitor = MonitorFromWindow(window, MONITOR_DEFAULTTONULL);
    if (!monitor) return false;

    MONITORINFO info{};
    info.cbSize = sizeof(info);
    RECT bounds{};
    RECT overlap{};
    if (!GetMonitorInfoW(monitor, &info) || !GetWindowRect(window, &bounds) ||
        !IntersectRect(&overlap, &bounds, &info.rcMonitor)) return false;

    // Reject an inconsistent snapshot if the window changed screens or was minimized.
    if (!IsWindowVisible(window) || IsIconic(window) ||
        MonitorFromWindow(window, MONITOR_DEFAULTTONULL) != monitor) return false;

    const RECT& screen = info.rcMonitor;
    const auto width = static_cast<std::int64_t>(screen.right) - screen.left;
    const auto height = static_cast<std::int64_t>(screen.bottom) - screen.top;
    if (width < 2 || height < 2) return false;
    point.x = static_cast<LONG>(screen.left + width / 2);
    point.y = static_cast<LONG>(screen.top + height / 2);
    return true;
}
} // namespace

int wmain(int argc, wchar_t* argv[]) {
    POINT point{};
    if (argc == 2 && LocateWindow(ParseWindowHandle(argv[1]), point)) {
        std::printf("{\"x\":%ld,\"y\":%ld}\n", point.x, point.y);
    } else {
        std::puts("null");
    }
    return 0;
}
