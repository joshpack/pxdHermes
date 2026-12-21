# Runs on the Local Claude machine, sent over SSH on stdin: `python3 - <command> <work dir> [args]`.
# Reads Claude Code's own session files (~/.claude/projects/<encoded work dir>/<id>.jsonl) and answers in
# the shapes the pxd Hermes chat already uses for Hermes sessions. Arguments are plain ids or base64 text.
import base64, json, os, re, shutil, sys

UUID = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')

# Claude Code tool names -> the names the chat already labels (Hermes's), so cards, labels and activity panes work.
TOOL_NAMES = {'Bash': 'terminal', 'BashOutput': 'process', 'KillShell': 'process', 'Read': 'read_file', 'Write': 'write_file',
              'Edit': 'patch', 'MultiEdit': 'patch', 'NotebookEdit': 'patch', 'Grep': 'search_files', 'Glob': 'search_files',
              'WebSearch': 'web_search', 'WebFetch': 'web_extract', 'TodoWrite': 'todo', 'Task': 'delegate_task',
              'Agent': 'delegate_task', 'Skill': 'skill_view'}


def tool_name(n):
    if n in ('TaskCreate', 'TaskUpdate'):
        return 'todo'
    if n in TOOL_NAMES:
        return TOOL_NAMES[n]
    if n.startswith('mcp__'):
        return 'mcp_' + n[5:].replace('__', '_')
    return n


def tool_args(inp):
    inp = inp if isinstance(inp, dict) else {}
    out = {}
    for k_out, keys in (('command', ('command',)), ('path', ('file_path', 'path', 'notebook_path', 'pattern')),
                        ('query', ('query',)), ('url', ('url',)), ('goal', ('description',)), ('name', ('skill',))):
        for k in keys:
            if isinstance(inp.get(k), str) and inp[k]:
                out[k_out] = inp[k]
                break
    return out


def apply_todo(tasks, name, inp, result):
    """The checklist after one call: TodoWrite sends the whole list, TaskCreate/TaskUpdate one task. Same as applyTodo in claude-local.js."""
    inp = inp if isinstance(inp, dict) else {}
    if name == 'TodoWrite' and isinstance(inp.get('todos'), list):
        tasks.clear()
        for i, t in enumerate(inp['todos']):
            if isinstance(t, dict):
                tasks[str(t.get('id') or i + 1)] = {'content': str(t.get('content') or ''), 'status': str(t.get('status') or 'pending')}
    elif name == 'TaskCreate':
        m = re.search(r'#(\d+)', result or '')
        tasks[m.group(1) if m else str(len(tasks) + 1)] = {'content': str(inp.get('subject') or inp.get('description') or 'Task'), 'status': 'pending'}
    elif name == 'TaskUpdate':
        tid = str(inp.get('taskId', inp.get('id', '')))
        if tid not in tasks:
            return None
        if inp.get('status') == 'deleted':
            del tasks[tid]
        else:
            if isinstance(inp.get('status'), str):
                tasks[tid]['status'] = inp['status']
            if isinstance(inp.get('subject'), str):
                tasks[tid]['content'] = inp['subject']
    else:
        return None
    return json.dumps({'todos': [dict(id=k, **v) for k, v in tasks.items()]})


def project_dir(work):
    path = os.path.realpath(os.path.expanduser(work))
    return os.path.join(os.path.expanduser('~/.claude/projects'), re.sub(r'[^A-Za-z0-9]', '-', path))


def stamp(ts):
    from datetime import datetime
    try:
        return datetime.fromisoformat(str(ts).replace('Z', '+00:00')).timestamp()
    except Exception:
        return None


def text_of(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return ''.join(c.get('text', '') for c in content if isinstance(c, dict) and c.get('type') == 'text')
    return ''


def hidden_user_text(t):
    t = t.lstrip()
    return (not t or t.startswith('<command-') or t.startswith('<local-command') or t.startswith('<system-reminder>')
            or t.startswith('Caveat: The messages below') or t.startswith('<task-notification>'))


def lines(path):
    with open(path, encoding='utf-8', errors='replace') as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                yield json.loads(line)
            except Exception:
                continue


def summary(path):
    sid = os.path.basename(path)[:-6]
    title = ai = first = None
    count = 0
    model = ''
    with open(path, encoding='utf-8', errors='replace') as f:
        for line in f:
            # Only parse the lines that matter, so long transcripts stay quick.
            if '"custom-title"' in line or '"ai-title"' in line:
                try:
                    d = json.loads(line)
                except Exception:
                    continue
                if d.get('type') == 'custom-title' and d.get('customTitle'):
                    title = d['customTitle']
                elif d.get('type') == 'ai-title' and d.get('aiTitle'):
                    ai = d['aiTitle']
            elif line.startswith('{') and ('"type":"user"' in line or '"type":"assistant"' in line) and '"isSidechain":true' not in line:
                if '"type":"assistant"' in line:
                    if not model:
                        m = re.search(r'"model":"(claude-[^"]+)"', line)
                        if m:
                            model = m.group(1)
                    continue
                if '"tool_result"' in line or '"isMeta":true' in line:
                    continue
                try:
                    d = json.loads(line)
                except Exception:
                    continue
                t = text_of((d.get('message') or {}).get('content'))
                if hidden_user_text(t):
                    continue
                count += 1
                if first is None:
                    first = t.strip()
    if count == 0 and not title:
        return None
    st = os.stat(path)
    return {'id': sid, 'title': title or ai or '', 'preview': (first or '')[:200], 'source': None, 'model': model,
            'message_count': count, 'last_active': st.st_mtime}


def cmd_list(work):
    d = project_dir(work)
    rows = []
    if os.path.isdir(d):
        files = [os.path.join(d, f) for f in os.listdir(d) if f.endswith('.jsonl') and UUID.match(f[:-6])]
        files.sort(key=lambda p: os.stat(p).st_mtime, reverse=True)
        for p in files[:100]:
            s = summary(p)
            if s:
                rows.append(s)
    return {'data': rows}


def convert(entries):
    """Claude Code transcript lines -> Hermes-style messages: user, assistant (text + tool_calls) and tool rows."""
    out = []
    calls = {}
    tasks = {}
    last_id = None
    for d in entries:
        if d.get('isSidechain') or d.get('type') not in ('user', 'assistant'):
            continue
        msg = d.get('message') or {}
        ts = stamp(d.get('timestamp'))
        content = msg.get('content')
        if d['type'] == 'user':
            last_id = None
            if isinstance(content, list) and any(isinstance(c, dict) and c.get('type') == 'tool_result' for c in content):
                for c in content:
                    if not isinstance(c, dict) or c.get('type') != 'tool_result':
                        continue
                    call = calls.get(c.get('tool_use_id')) or {}
                    name = call.get('name', 'tool')
                    body = c.get('content')
                    body = body if isinstance(body, str) else text_of(body)
                    if name == 'todo':
                        snap = None if c.get('is_error') else apply_todo(tasks, call.get('raw'), call.get('input'), body)
                        if not snap:
                            continue
                        body = snap
                    elif len(body) > 20000:
                        body = body[:20000] + '\n…'
                    out.append({'role': 'tool', 'tool_name': name, 'tool_call_id': c.get('tool_use_id'), 'content': body,
                                'is_error': bool(c.get('is_error')), 'timestamp': ts})
                continue
            if d.get('isMeta'):
                continue
            t = text_of(content)
            if hidden_user_text(t):
                continue
            out.append({'role': 'user', 'content': t, 'timestamp': ts})
            continue
        # One API message is written as several lines (one per content block) sharing message.id.
        mid = msg.get('id')
        if not (out and last_id and mid == last_id and out[-1]['role'] == 'assistant'):
            out.append({'role': 'assistant', 'content': '', 'tool_calls': [], 'timestamp': ts, 'model': msg.get('model') if msg.get('model') != '<synthetic>' else ''})
            last_id = mid
        cur = out[-1]
        for c in content if isinstance(content, list) else [{'type': 'text', 'text': text_of(content)}]:
            if not isinstance(c, dict):
                continue
            if c.get('type') == 'text' and c.get('text'):
                cur['content'] += ('\n\n' if cur['content'] else '') + c['text']
            elif c.get('type') == 'tool_use':
                name = tool_name(c.get('name', 'tool'))
                calls[c.get('id')] = {'name': name, 'raw': c.get('name'), 'input': c.get('input')}
                cur['tool_calls'].append({'id': c.get('id'), 'function': {'name': name, 'arguments': json.dumps(tool_args(c.get('input')))}})
    for m in out:
        if m['role'] == 'assistant' and not m['tool_calls']:
            del m['tool_calls']
    return out


def cmd_messages(work, sid):
    if not UUID.match(sid):
        raise SystemExit('bad session id')
    p = os.path.join(project_dir(work), sid + '.jsonl')
    if not os.path.exists(p):
        return {'data': []}
    return {'data': convert(lines(p))}


def cmd_rename(work, sid, b64):
    if not UUID.match(sid):
        raise SystemExit('bad session id')
    title = base64.b64decode(b64).decode('utf-8').strip()[:200]
    p = os.path.join(project_dir(work), sid + '.jsonl')
    if not os.path.exists(p):
        raise SystemExit('No such chat')
    with open(p, 'a', encoding='utf-8') as f:
        f.write(json.dumps({'type': 'custom-title', 'customTitle': title, 'sessionId': sid}) + '\n')
    return {'ok': True}


def cmd_delete(work, sid):
    if not UUID.match(sid):
        raise SystemExit('bad session id')
    base = os.path.join(project_dir(work), sid)
    if os.path.exists(base + '.jsonl'):
        os.remove(base + '.jsonl')
    if os.path.isdir(base):
        shutil.rmtree(base, ignore_errors=True)
    return {'ok': True}


if __name__ == '__main__':
    cmd, work, args = sys.argv[1], sys.argv[2], sys.argv[3:]
    fn = {'list': cmd_list, 'messages': cmd_messages, 'rename': cmd_rename, 'delete': cmd_delete}.get(cmd)
    if not fn:
        raise SystemExit('unknown command')
    sys.stdout.write(json.dumps(fn(work, *args)))
