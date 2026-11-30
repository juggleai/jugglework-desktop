// Development gate for multi-user annotation. Off by default; packaged builds
// never enable it. The renderer additionally requires the server's
// annotation-capabilities to report enabled:true before using it.
export function meetingCollabAnnotationDevEnabled({ platform, isPackaged, flag }) {
  return typeof platform === 'string' && isPackaged === false && flag === '1';
}
