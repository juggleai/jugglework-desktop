"""Independently verify a production Vite tree against the prior signed app."""
import base64
import hashlib
import json
import re
import sys
from pathlib import Path

app = Path(__file__).resolve().parents[2]
dist, previous = map(Path, sys.argv[1:3])
manifest = json.loads((app / 'third-party/web-assets.json').read_text())
retired = set(manifest['retiredFontSha256'])
font_exts = {'.woff', '.woff2', '.otf', '.ttf', '.eot', '.ttc'}
retired_reference = re.compile(rb'LiberationSans-Regular\.woff2|iconfont[-.]|font_4376445|ASSETS_FALLBACK_URL|subset-(?:worker|shared)\.chunk|woff2(?:Enc|Dec)|hb_subset_or_fail', re.I)
inline_payload = re.compile(rb'(?<![a-zA-Z0-9+/=])(?:AGFzbQ|d09GM[gm]|d09GRg|AAEAAA|T1RUTw|dHRjZg)[a-zA-Z0-9+/=]{60,}(?![a-zA-Z0-9+/=])')
retired_wasm = set(manifest['excalidraw']['retiredWasmSha256'].values())


def digest(data):
    return hashlib.sha256(data).hexdigest()


def fonts(directory):
    return {f.relative_to(directory).as_posix(): digest(f.read_bytes())
            for f in directory.rglob('*') if f.is_file() and f.suffix.lower() in font_exts}


def decode(value):
    return base64.b64decode(value + b'=' * (-len(value) % 4), validate=True) if len(value) % 4 != 1 else b''


old_fonts = fonts(previous)
assert retired <= set(old_fonts.values()), 'wrong signed reference tree'
retired_bytes = [((previous / p).read_bytes(), p) for p, h in old_fonts.items() if h in retired]
old_subset, = (previous / 'assets').glob('subset-shared.chunk-*.js')
old_wasm = [decode(value) for value in inline_payload.findall(old_subset.read_bytes()) if value.startswith(b'AGFzbQ')]
assert set(map(digest, old_wasm)) == retired_wasm, 'wrong prior WASM reference'
retired_bytes += [(binary, digest(binary)) for binary in old_wasm]
retired_encodings = [(binary, base64.b64encode(binary).rstrip(b'='), name) for binary, name in retired_bytes]
expected_fonts = {p: h for p, h in old_fonts.items() if h not in retired}
expected_fonts['whiteboard-assets/fonts/Arimo/Arimo-Regular.woff2'] = manifest['arimoSha256']
actual_fonts = fonts(dist)
assert actual_fonts == expected_fonts, sorted(actual_fonts.items() ^ expected_fonts.items())

expected_notices = {**manifest['noticeSha256'], 'Excalidraw-MIT.txt': manifest['excalidraw']['licenseSha256'],
                    'lucide-LICENSE.txt': manifest['lucide']['licenseSha256']}
expected_notices.update({f'{k}-OFL-1.1.txt': v['licenseSha256'] for k, v in manifest['fontsource'].items()})
notice_dir = dist / 'third-party-notices'
npm_name = 'whiteboard-npm-notices.txt'
npm_text = (notice_dir / npm_name).read_bytes()
sections = re.split(rb'^=== ([^\n]+) / ([^/\n]+) ===\n', npm_text, flags=re.M)
npm_rows = []
for package, name, body in zip(sections[1::3], sections[2::3], sections[3::3]):
    assert body.endswith(b'\n\n'), (package, name)
    npm_rows.append(b'\t'.join([package, name, digest(body[:-2]).encode()]) + b'\n')
assert digest(b''.join(npm_rows)) == manifest['whiteboardNpm']['rootNoticesSha256']
assert {f.name: digest(f.read_bytes()) for f in notice_dir.iterdir() if f.name != npm_name} == expected_notices

count = 0
wasm = {}
maps = 0
for file in dist.rglob('*'):
    if not file.is_file():
        continue
    count += 1
    content = file.read_bytes()
    assert digest(content) not in retired | retired_wasm, file
    for binary, encoded, name in retired_encodings:
        assert binary not in content and encoded not in content, (file, name)
    assert not retired_reference.search(file.relative_to(dist).as_posix().encode()), file
    assert not retired_reference.search(content), file
    if file.suffix in {'.js', '.mjs', '.css', '.html', '.map', '.json', '.svg'}:
        maps += file.suffix == '.map'
        for match in inline_payload.findall(content):
            binary = decode(match)
            assert binary[:4] not in (b'wOF2', b'wOFF', b'OTTO', b'ttcf', b'\x00\x01\x00\x00'), file
            if binary.startswith(b'\0asm'):
                h = digest(binary)
                assert h not in retired_wasm, file
                wasm.setdefault(h, set()).add(file.relative_to(dist).as_posix())
html = (dist / 'whiteboard.html').read_text()
assert 'new URL("./whiteboard-assets/", document.baseURI)' in html
assert re.search(r'<script type="module"[^>]+src="\./assets/', html)
builder = (app.parent / 'desktop/electron-builder.yml').read_text()
assert re.search(r'^extraResources:\n[\s\S]*?^  - from: \.\./app/dist\n    to: app-dist\n  - from:', builder, re.M)

print(json.dumps({'filesScanned': count, 'sourceMapsScanned': maps, 'fonts': len(actual_fonts),
                  'whiteboardFonts': sum(p.startswith('whiteboard-assets/') for p in actual_fonts),
                  'notices': sorted([*expected_notices, npm_name]), 'npmRootNoticeSections': len(npm_rows),
                  'npmNoticeSha256': digest(npm_text), 'retiredFontMatches': 0,
                  'retiredWasmMatches': 0, 'fontSubsetWorkerReferences': 0,
                  'otherInlineWasm': {h: sorted(paths) for h, paths in sorted(wasm.items())},
                  'fontInventorySha256': digest(''.join(f'{k}\t{v}\n' for k, v in sorted(actual_fonts.items())).encode())}, indent=2))
