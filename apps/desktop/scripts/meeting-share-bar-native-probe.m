#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

static NSDictionary *OwnedWindow(NSArray<NSDictionary *> *windows, CGWindowID wid, pid_t pid, BOOL *wrongOwner) {
  for (NSDictionary *window in windows) {
    if ([window[(__bridge NSString *)kCGWindowNumber] unsignedIntValue] != wid) continue;
    if ([window[(__bridge NSString *)kCGWindowOwnerPID] intValue] == pid) return window;
    *wrongOwner = YES;
  }
  return nil;
}

static BOOL WindowFrame(NSDictionary *window, CGRect *frame) {
  NSDictionary *bounds = window[(__bridge NSString *)kCGWindowBounds];
  return bounds && CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)bounds, frame);
}

int main(int argc, const char *argv[]) {
  // Compile/link smoke path: does not contact the window server.
  if (argc == 2 && strcmp(argv[1], "--self-test") == 0) {
    puts("share-bar-probe-helper-ok");
    return 0;
  }
  if (argc != 8) return 2;
  @autoreleasepool {
    const CGWindowID bar = (CGWindowID)strtoul(argv[1], NULL, 10), target = (CGWindowID)strtoul(argv[3], NULL, 10);
    const pid_t barPID = (pid_t)strtol(argv[2], NULL, 10), targetPID = (pid_t)strtol(argv[4], NULL, 10);
    if (!bar || !target || bar == target || barPID <= 0 || targetPID <= 0 || barPID == targetPID) return 2;

    // Descriptions only for the two IDs from this run's Electron windows. CGWindowID array values
    // are pointer-sized integers, not CFNumber objects (NULL callbacks preserve them unchanged).
    const void *ids[] = { (const void *)(uintptr_t)bar, (const void *)(uintptr_t)target };
    CFArrayRef query = CFArrayCreate(kCFAllocatorDefault, ids, 2, NULL);
    NSArray<NSDictionary *> *windows = CFBridgingRelease(CGWindowListCreateDescriptionFromArray(query));
    CFRelease(query);
    if (!windows) return 1;
    BOOL wrongOwner = NO;
    NSDictionary *barInfo = OwnedWindow(windows, bar, barPID, &wrongOwner);
    NSDictionary *targetInfo = OwnedWindow(windows, target, targetPID, &wrongOwner);
    if (wrongOwner) return 1;

    // The documented front-to-back list contains IDs only. Compare equality; keep no foreign metadata.
    CFArrayRef order = CGWindowListCreate(kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements,
                                        kCGNullWindowID);
    const BOOL hasOrder = order != NULL;
    CFIndex barIndex = -1, targetIndex = -1;
    if (order) {
      for (CFIndex i = 0, n = CFArrayGetCount(order); i < n; i++) {
        uintptr_t wid = (uintptr_t)CFArrayGetValueAtIndex(order, i);
        if (wid == bar && barInfo) barIndex = i;
        if (wid == target && targetInfo) targetIndex = i;
        if (barIndex >= 0 && targetIndex >= 0) break;
      }
      CFRelease(order);
    }
    BOOL ordered = barIndex >= 0 && targetIndex >= 0;
    NSString *zOrder = !ordered ? @"unknown" : barIndex < targetIndex ? @"bar-above-target" : @"target-above-bar";
    pid_t activePID = NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;
    NSString *foreground = activePID == targetPID ? @"target" : activePID == barPID ? @"probe-app" : @"neither";

    // A frame comparison between these two windows, not AppKit event routing.
    NSString *frameCandidate = @"not-sampled";
    if (strcmp(argv[5], "1") == 0) {
      CGRect barFrame, targetFrame;
      if (ordered && WindowFrame(barInfo, &barFrame) && WindowFrame(targetInfo, &targetFrame)) {
        CGPoint point = CGPointMake(strtol(argv[6], NULL, 10), strtol(argv[7], NULL, 10));
        BOOL barCovers = CGRectContainsPoint(barFrame, point), targetCovers = CGRectContainsPoint(targetFrame, point);
        frameCandidate = barCovers && targetCovers ? (barIndex < targetIndex ? @"bar" : @"target") :
          barCovers ? @"bar" : targetCovers ? @"target" : @"neither";
      } else { frameCandidate = @"unknown"; }
    }
    NSDictionary *result = @{@"foreground": foreground, @"zOrder": zOrder, @"frameCandidate": frameCandidate,
      @"barLayer": barInfo[(__bridge NSString *)kCGWindowLayer] ?: NSNull.null,
      @"targetLayer": targetInfo[(__bridge NSString *)kCGWindowLayer] ?: NSNull.null,
      @"barOnScreen": barIndex >= 0 ? @YES : barInfo && hasOrder ? @NO : NSNull.null,
      @"targetOnScreen": targetIndex >= 0 ? @YES : targetInfo && hasOrder ? @NO : NSNull.null};
    NSData *json = [NSJSONSerialization dataWithJSONObject:result options:0 error:NULL];
    if (!json) return 1;
    fwrite(json.bytes, 1, json.length, stdout);
    fputc('\n', stdout);
  }
  return 0;
}
