#!/usr/bin/env python3
"""Parse the official bunny-main-conversation prompt snapshot into a tool list with line ranges."""
import json, re, sys

def parse(path):
    lines = open(path, encoding='utf-8').read().splitlines()
    tools = []
    i = 0
    while i < len(lines):
        m = re.match(r'^### (\S+)', lines[i])
        if m:
            k = i + 1
            while k < len(lines) and lines[k].strip() == '':
                k += 1
            if k < len(lines) and lines[k].strip() == '```json':
                name = m.group(1)
                j = k + 1
                buf = []
                while j < len(lines) and not lines[j].startswith('```'):
                    buf.append(lines[j]); j += 1
                try:
                    obj = json.loads('\n'.join(buf))
                except Exception as e:
                    obj = {'parse_error': str(e)}
                params = obj.get('parameters') or {}
                tools.append({
                    'name': name,
                    'lineStart': i + 1,
                    'lineEnd': j + 1,
                    'required': params.get('required', []),
                    'properties': list((params.get('properties') or {}).keys()),
                    'descriptionFirstLine': (obj.get('description') or '').split('\n')[0][:300],
                })
                i = j
                continue
        i += 1
    return tools

if __name__ == '__main__':
    tools = parse(sys.argv[1])
    print(json.dumps(tools, ensure_ascii=False, indent=2))
