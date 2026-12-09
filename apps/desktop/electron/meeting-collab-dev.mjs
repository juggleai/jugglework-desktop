// Packaged clients defer to the server capabilities. Unpackaged clients
// additionally require an explicit opt-in for development.
export function meetingCollabAnnotationDevEnabled({ platform, isPackaged, flag }) {
  return typeof platform === 'string' && (isPackaged === true || (isPackaged === false && flag === '1'));
}
