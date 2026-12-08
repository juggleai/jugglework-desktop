#include <ApplicationServices/ApplicationServices.h>
#include <stdlib.h>

// These definitions are linked into the test executable only; no call below
// consults the machine's live windows, displays, or permission settings.
CFArrayRef CGWindowListCopyWindowInfo(CGWindowListOption option, CGWindowID id) {
    if (option != kCGWindowListOptionIncludingWindow) abort();

    CGRect rect;
    switch (id) {
        case 10: rect = CGRectMake(-380, 10, 600, 100); break;
        case 11: rect = CGRectMake(-400, 10, 150, 100); break;
        case 12: rect = CGRectMake(800, 10, 90, 100); break;
        case 13: rect = CGRectMake(-100, 10, 200, 100); break;
        case 14: rect = CGRectMake(10, 10, 0, 100); break;
        case 15:
        case 16: rect = CGRectMake(10, 10, 400, 100); break;
        case 17: rect = CGRectMake(-350, 400, 650, 190); break;
        default: return NULL;
    }

    // For 15, produce only a different window's metadata.
    int32_t number = id == 15 ? 16 : (int32_t)id;
    CFNumberRef windowNumber = CFNumberCreate(NULL, kCFNumberSInt32Type, &number);
    CFDictionaryRef bounds = CGRectCreateDictionaryRepresentation(rect);
    const void *keys[] = { kCGWindowNumber, kCGWindowBounds };
    const void *values[] = { windowNumber, bounds };
    CFDictionaryRef row = CFDictionaryCreate(NULL, keys, values, 2,
        &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
    const void *rows[] = { row };
    CFArrayRef result = CFArrayCreate(NULL, rows, 1, &kCFTypeArrayCallBacks);
    CFRelease(row);
    CFRelease(bounds);
    CFRelease(windowNumber);
    return result;
}

CGError CGGetActiveDisplayList(uint32_t capacity, CGDirectDisplayID *displays, uint32_t *count) {
    if (getenv("MEETING_TRACKER_FIXTURE_NO_DISPLAYS")) return kCGErrorFailure;
    if (displays == NULL) {
        *count = 2;
        return kCGErrorSuccess;
    }
    if (capacity < 2) abort();
    displays[0] = 90;
    displays[1] = 42;
    *count = 2;
    return kCGErrorSuccess;
}

CGRect CGDisplayBounds(CGDirectDisplayID display) {
    switch (display) {
        case 90: return CGRectMake(0, 0, 800, 600);
        case 42: return CGRectMake(-600, -100, 600, 600);
        default: abort();
    }
}

size_t CGDisplayPixelsWide(CGDirectDisplayID display) { abort(); }
size_t CGDisplayPixelsHigh(CGDirectDisplayID display) { abort(); }
Boolean AXIsProcessTrusted(void) { abort(); }
