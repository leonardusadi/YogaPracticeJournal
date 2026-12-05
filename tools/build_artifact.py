#!/usr/bin/env python3
"""Pack the app into one self-contained page for publishing as a Claude artifact.

The artifact viewer loads a single HTML page with inline CSS and JS, so the
ES modules in js/ are wrapped one by one in functions, in dependency order,
and their imports become plain variable lookups. No third-party tools.

Usage: python3 tools/build_artifact.py   ->  artifact/yoga-journal.html
"""
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parent.parent
ORDER = ['figure', 'asanas', 'recognizer', 'pad', 'store', 'cloud', 'ai', 'app']
IMPORT = re.compile(r"^import\s+(.+?)\s+from\s+'\./(\w+)\.js';\s*$", re.M)
EXPORT = re.compile(r"^export\s+((?:async\s+)?function|const|let|class)\s+(\w+)", re.M)


def wrap(name, src):
    lines = []
    for spec, mod in IMPORT.findall(src):
        spec = spec.strip()
        if spec.startswith('* as '):
            lines.append(f'const {spec[5:].strip()} = __m_{mod};')
        elif spec.startswith('{'):
            parts = [p.strip() for p in spec.strip('{} ').split(',') if p.strip()]
            parts = [p.replace(' as ', ': ') for p in parts]
            lines.append(f"const {{ {', '.join(parts)} }} = __m_{mod};")
        else:
            raise SystemExit(f'{name}.js: unsupported import "{spec}"')
    body = IMPORT.sub('', src)
    names = [n for _, n in EXPORT.findall(body)]
    body = EXPORT.sub(lambda m: f'{m.group(1)} {m.group(2)}', body)
    if re.search(r'^export\b', body, re.M):
        raise SystemExit(f'{name}.js: an export form the packer does not handle')
    head = '\n'.join(lines)
    if name == 'app':
        return f'(() => {{\n{head}\n{body}\n}})();\n'
    return f'const __m_{name} = (() => {{\n{head}\n{body}\nreturn {{ {", ".join(names)} }};\n}})();\n'


def main():
    js = '\n'.join(f'// ---- {n}.js\n' + wrap(n, (ROOT / 'js' / f'{n}.js').read_text()) for n in ORDER)
    js = js.replace('</script', '<\\/script').replace('<!--', '<\\!--')
    css = (ROOT / 'css' / 'app.css').read_text()
    css += """
/* artifact viewer: the page frame already clears the phone's top and bottom bars */
:root { --safe-t: 0px; --safe-b: 0px; }
:root[data-theme="light"] { color-scheme: light; }
:root[data-theme="dark"] { color-scheme: dark; }
.play, .backdrop, .toast { --safe-t: env(safe-area-inset-top, 0px); --safe-b: env(safe-area-inset-bottom, 0px); }
"""
    page = f"""<title>Yoga Practice Journal</title>
<style>
{css}
</style>
<div id="app"></div>
<div id="layer"></div>
<script>
'use strict';
{{
{js}
}}
</script>
"""
    out = ROOT / 'artifact' / 'yoga-journal.html'
    out.write_text(page)
    print(f'wrote {out.relative_to(ROOT)} ({len(page) // 1024} KB)')


main()
