"""Build the standalone HTML and a reproducible ZIP using only Python's standard library."""
import base64
import hashlib
import pathlib
import re
import zipfile

root = pathlib.Path(__file__).resolve().parent
out = root / 'dist'
out.mkdir(exist_ok=True)
html = (root / 'index.html').read_text(encoding='utf-8')
version = re.search(r'経路くらべ v(\d+\.\d+\.\d+)', html).group(1)


def inline(filename, tag, link):
    global html
    source = (root / filename).read_text(encoding='utf-8')
    assert link in html and '</' + tag not in source.lower()
    html = html.replace(link, '<' + tag + '>' + source + '</' + tag + '>')
    digest = hashlib.sha256(source.encode()).digest()
    return "'sha256-" + base64.b64encode(digest).decode() + "'"


style = inline('style.css', 'style', '<link rel="stylesheet" href="style.css">')
scripts = [inline(name, 'script', f'<script src="{name}"></script>') for name in ('engine.js', 'app.js')]
html = html.replace("style-src 'self'", 'style-src ' + style)
html = html.replace("script-src 'self'", 'script-src ' + ' '.join(scripts))
filename = 'KeiroKurabe.html'
payload = html.encode()
(out / filename).write_bytes(payload)
package = out / f'KeiroKurabe-{version}.zip'
with zipfile.ZipFile(package, 'w') as z:
    item = zipfile.ZipInfo(filename, date_time=(2026, 12, 27, 0, 0, 0))
    item.create_system = 0
    item.external_attr = 0x20
    z.writestr(item, payload, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
with zipfile.ZipFile(package) as z:
    assert z.namelist() == [filename] and z.read(filename) == payload
print(package.name, len(package.read_bytes()), 'bytes', hashlib.sha256(package.read_bytes()).hexdigest())
