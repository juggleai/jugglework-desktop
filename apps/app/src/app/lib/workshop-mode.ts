import { motionChatSources } from "./motion-chat-plan";

// Routing never grants file access. Only the existing reference parser can do that.
export function workshopMode(text: string) {
  if (motionChatSources(text).length || /分镜|多镜头|复刻|剪辑|参考视频|storyboard|multi[- ]?shot|recreate from/i.test(text)) return "storyboard";
  // The isolated renderer supports at most ten seconds per composition.
  if (Array.from(text.matchAll(/(\d+(?:\.\d+)?)\s*(秒|分钟|min(?:ute)?s?\b|s(?:ec(?:ond)?s?)?\b)/gi))
    .some(([,n,unit]) => Number(n) * (/分钟|min/i.test(unit) ? 60 : 1) > 10)) return "storyboard";
  return /动效|动画|粒子|光效|标志入场|片头|片尾|扫光|logo|animat|motion graphics|particles?|reveal/i.test(text)
    ? "animation" : "storyboard";
}
