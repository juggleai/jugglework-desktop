"""List license evidence for rendered packages reachable from the whiteboard entry."""
import hashlib
import json
from pathlib import Path
import re
import sys

graph = json.loads(Path(sys.argv[1]).read_text())
entries = [name for name in graph if re.fullmatch(r'assets/whiteboard-[^/]+\.js', name)]
retired = [name for name in graph if re.search(r'subset-(?:worker|shared)\.chunk', name)]
assert len(entries) == 1, entries
assert not retired, f'Retired font-subsetting chunks still in the graph: {retired}'
package_path = re.compile(r'/\.pnpm/[^/]+/node_modules/((?:@[^/]+/)?[^/]+)(?=/|$)')
notice_name = re.compile(r'(?:licen[cs]e(?:-mit)?|copying|notice|copyright(?:notice)?)(?:\.txt|\.md)?', re.I)
pending = entries.copy()
visited = set()
package_roots = set()
packages = {}

while pending:
    chunk = pending.pop()
    if chunk in visited:
        continue
    assert chunk in graph, f'Unresolved chunk: {chunk}'
    visited.add(chunk)
    pending.extend(graph[chunk]['imports'])
    for module in graph[chunk]['modules']:
        module = module.lstrip('\x00').split('?', 1)[0].replace('\\', '/')
        match = package_path.search(module)
        if match is None:
            assert '/node_modules/' not in module, module
            continue
        root = Path(module[:match.end()])
        if root in package_roots:
            continue
        package_roots.add(root)
        metadata = json.loads((root / 'package.json').read_text())
        package_id = f"{metadata['name']}@{metadata['version']}"
        evidence = {
            'declaredLicense': metadata.get('license'),
            'repository': metadata.get('repository'),
            'npmRootNoticeSha256': {item.name: hashlib.sha256(item.read_bytes()).hexdigest()
                                    for item in sorted(root.iterdir()) if item.is_file() and notice_name.fullmatch(item.name)},
        }
        assert package_id not in packages or evidence == packages[package_id], package_id
        packages[package_id] = evidence

package_versions = ''.join(f'{identifier}\n' for identifier in sorted(packages))
root_notices = ''.join(f'{identifier}\t{name}\t{digest}\n'
                       for identifier, evidence in sorted(packages.items())
                       for name, digest in sorted(evidence['npmRootNoticeSha256'].items()))
print(json.dumps({'entry': entries[0], 'retiredFontSubsetChunks': len(retired), 'chunks': len(visited), 'packageVersions': len(packages),
                  'packageVersionsSha256': hashlib.sha256(package_versions.encode()).hexdigest(),
                  'rootNoticeFiles': len(root_notices.splitlines()),
                  'rootNoticesSha256': hashlib.sha256(root_notices.encode()).hexdigest(),
                  'missingNpmRootNotice': [name for name in sorted(packages) if not packages[name]['npmRootNoticeSha256']],
                  'packages': dict(sorted(packages.items()))}, indent=2))
