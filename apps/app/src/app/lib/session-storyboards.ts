export function storyboardKey(workspace: string, session: string) {
  return "motion:projects:" + JSON.stringify([workspace, session]);
}

export function savedStoryboards(key: string): string[] {
  try {
    const ids = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(ids) ? ids.filter(id => typeof id === "string" && /^[a-f0-9-]{36}$/.test(id)) : [];
  } catch { return []; }
}

export function rememberStoryboard(key: string, id: string) {
  const ids = [id, ...savedStoryboards(key).filter(item => item !== id)];
  try { localStorage.setItem(key, JSON.stringify(ids)); } catch { /* The project files remain available. */ }
  return ids;
}
