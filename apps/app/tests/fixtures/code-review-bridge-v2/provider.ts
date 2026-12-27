// Only the workspace/provider boundary is synthetic. The actual React dispatcher
// still checks workspace selection, org grants, revisions and review scope.
const workspaceId = 'fixture-workspace';
const activeOrgId = 'fixture-org';
const connectionId = 'fixture-github';
const headRevision = 'a'.repeat(40);
const timestamp = '2026-12-20T00:00:00.000Z';
const schemaVersion = 1;
const cache = { source: 'provider', fetchedAt: timestamp, stale: false };
const source = { provider: 'github', connectionId, connectionName: 'Fixture GitHub' };
const item = {
  id: 'fixture-pr', provider: 'github', hostname: 'github.com',
  repository: { id: 'fixture-repo', owner: 'fixture', name: 'repo', fullName: 'fixture/repo' },
  number: 7, title: 'Bridge acceptance PR', url: 'https://github.com/fixture/repo/pull/7',
  author: { login: 'fixture-author' }, state: 'open', draft: false,
  relationships: ['review_requested', 'authored'], reviewDecision: 'none',
  headRevision, updatedAt: timestamp, createdAt: timestamp, labels: [], additions: 1, deletions: 1, changedFiles: 1,
};
const page = { schemaVersion, nextCursor: null, snapshotAt: timestamp, source, cache };
const calls: string[] = [];
Object.assign(window, { fixtureCalls: calls });
const client = {
  async getReviewConnection() {
    return { schemaVersion, provider: 'github', state: 'ready', connectionId, accountLogin: 'fixture-reviewer' };
  },
  async getJuggleWorkCloudMcpHealth() {
    return { workspace: { id: workspaceId }, desired: { token: { metadata: { organizationId: activeOrgId } } },
      delivery: { state: 'ready', desiredRevision: 'fixture-revision', appliedRevision: 'fixture-revision' } };
  },
  async listReviews() { calls.push('inbox'); return { ...page, items: [item] }; },
  async getReview(_: string, id: string) {
    if (id !== item.id) throw new Error('Unexpected detail ID');
    calls.push('detail');
    return { schemaVersion, cache, item: { ...item, body: 'Synthetic PR summary: verify embedded review.',
      baseBranch: 'main', headBranch: 'fixture/bridge', mergeable: 'mergeable', viewerPermission: 'read' } };
  },
  async listReviewFiles(_: string, id: string) {
    if (id !== item.id) throw new Error('Unexpected files ID');
    calls.push('files');
    return { ...page, headRevision, truncated: false, items: [{ id: 'fixture-file', path: 'src/bridge-fixture.ts',
      status: 'modified', additions: 1, deletions: 1, changes: 2, patchTruncated: false, binary: false,
      patch: [{ kind: 'deletion', oldLine: 1, text: 'const fixtureBefore = 1;' },
        { kind: 'addition', newLine: 1, text: 'const fixtureAfter = 2;' }] }] };
  },
  async getReviewChecks() { return { schemaVersion, headRevision, items: [], cache }; },
  async listReviewThreads() { return { ...page, headRevision, items: [] }; },
  async getReviewRun() { return { schemaVersion, run: null }; },
  async listAutomationDependencies() { return { models: [], agents: [], skills: [] }; },
};
const endpoint = { workspaceId, isRemote: false, baseUrl: 'fixture', client };
export const useReviewWorkspaceEndpoint = () => ({ endpoint, error: null, loading: false });
export const readDenSettings = () => ({ baseUrl: 'http://fixture.invalid', authToken: 'fixture-only', activeOrgId });
export const readDenUserId = () => 'fixture-member';
export const createDenClient = () => ({ async listMcpConnections() {
  return [{ id: connectionId, credentialMode: 'shared', connected: true }];
} });
