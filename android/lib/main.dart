import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import 'api.dart';
import 'appearance.dart';
import 'connections_page.dart';

const accent = Color(0xFFE0B341);
const _storage = FlutterSecureStorage();

void main() => runApp(const PxdHermesApp());

class PxdHermesApp extends StatefulWidget {
  const PxdHermesApp({super.key});
  @override
  State<PxdHermesApp> createState() => _PxdHermesAppState();
}

class _PxdHermesAppState extends State<PxdHermesApp> {
  Color selectedAccent = accent;
  String wallpaper = 'none';

  @override
  void initState() {
    super.initState();
    _loadAppearance();
  }

  Future<void> _loadAppearance() async {
    final color = int.tryParse(await _storage.read(key: 'accent') ?? '');
    final id = await _storage.read(key: 'wallpaper');
    if (!mounted) return;
    setState(() {
      if (color != null && color >= 0xff000000 && color <= 0xffffffff) selectedAccent = Color(color);
      if (appearanceWallpapers.any((choice) => choice.id == id)) wallpaper = id!;
    });
  }

  Future<void> _appearance(BuildContext context) => Navigator.of(context).push<void>(
    MaterialPageRoute(builder: (_) => StatefulBuilder(builder: (context, refresh) => Scaffold(
      appBar: AppBar(title: const Text('Appearance')),
      body: Padding(padding: const EdgeInsets.all(16), child: AppearancePreferences(
        accentColor: selectedAccent,
        wallpaperId: wallpaper,
        reduceMotion: MediaQuery.disableAnimationsOf(context),
        onAccentChanged: (value) {
          setState(() => selectedAccent = value);
          refresh(() {});
          unawaited(_storage.write(key: 'accent', value: value.toARGB32().toString()));
        },
        onWallpaperChanged: (value) {
          setState(() => wallpaper = value);
          refresh(() {});
          unawaited(_storage.write(key: 'wallpaper', value: value));
        },
      )),
    ))),
  );
  @override
  Widget build(BuildContext context) => MaterialApp(
        title: 'pxd Hermes',
        debugShowCheckedModeBanner: false,
        theme: ThemeData(
          colorScheme: ColorScheme.fromSeed(seedColor: selectedAccent, brightness: Brightness.dark, primary: selectedAccent),
          scaffoldBackgroundColor: const Color(0xFF14161A),
          useMaterial3: true,
        ),
        home: Home(wallpaper: wallpaper, onAppearance: _appearance),
      );
}

class Home extends StatefulWidget {
  final String wallpaper;
  final Future<void> Function(BuildContext) onAppearance;
  const Home({super.key, required this.wallpaper, required this.onAppearance});
  @override
  State<Home> createState() => _HomeState();
}

class _HomeState extends State<Home> {
  final cfg = HermesConfig();
  late HermesApi api = HermesApi(cfg);
  int tab = 0;
  int gen = 0;
  bool loaded = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    cfg.baseUrl = await _storage.read(key: 'baseUrl') ?? '';
    cfg.apiKey = await _storage.read(key: 'apiKey') ?? '';
    cfg.cfClientId = await _storage.read(key: 'cfClientId') ?? '';
    cfg.cfClientSecret = await _storage.read(key: 'cfClientSecret') ?? '';
    setState(() {
      loaded = true;
      if (!cfg.isSet) tab = 3;
    });
  }

  @override
  Widget build(BuildContext context) {
    if (!loaded) return const Scaffold(body: Center(child: CircularProgressIndicator()));
    final pages = [
      SessionsPage(api: api, wallpaper: widget.wallpaper, key: ValueKey('s$gen')),
      JobsPage(api: api, key: ValueKey('j$gen')),
      SkillsPage(api: api, key: ValueKey('k$gen')),
      SettingsPage(cfg: cfg, onAppearance: widget.onAppearance, onSaved: () => setState(() {
            api = HermesApi(cfg);
            gen++;
          })),
      ConnectionsPage(connections: cfg.isSet ? api.connections : null),
    ];
    return Scaffold(
      body: pages[tab],
      bottomNavigationBar: NavigationBar(
        selectedIndex: tab,
        onDestinationSelected: (i) => setState(() => tab = i),
        destinations: const [
          NavigationDestination(icon: Icon(Icons.chat_bubble_outline), label: 'Chats'),
          NavigationDestination(icon: Icon(Icons.schedule), label: 'Jobs'),
          NavigationDestination(icon: Icon(Icons.extension_outlined), label: 'Skills'),
          NavigationDestination(icon: Icon(Icons.settings_outlined), label: 'Settings'),
          NavigationDestination(icon: Icon(Icons.cable), label: 'Connections'),
        ],
      ),
    );
  }
}

void snack(BuildContext context, Object msg) {
  if (!context.mounted) return;
  ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg.toString())));
}

Future<bool> confirmDelete(BuildContext context, String text) async =>
    await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(content: Text(text), actions: [
        TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Cancel')),
        TextButton(onPressed: () => Navigator.pop(c, true), child: const Text('Delete')),
      ]),
    ) ??
    false;

Widget errorText(String e) =>
    Padding(padding: const EdgeInsets.all(24), child: Text(e, style: const TextStyle(color: Colors.redAccent)));

// ---------------- Sessions ----------------
class SessionsPage extends StatefulWidget {
  final HermesApi api;
  final String wallpaper;
  const SessionsPage({super.key, required this.api, this.wallpaper = 'none'});
  @override
  State<SessionsPage> createState() => _SessionsPageState();
}

class _SessionsPageState extends State<SessionsPage> {
  List items = [];
  String? error;
  bool busy = true;

  @override
  void initState() {
    super.initState();
    _refresh();
  }

  Future<void> _refresh() async {
    try {
      final s = await widget.api.sessions();
      if (!mounted) return;
      setState(() {
        items = s.where((x) => x['hidden'] != true).toList();
        error = null;
      });
    } catch (e) {
      if (mounted) setState(() => error = e.toString());
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _open(String? id, String title) async {
    await Navigator.push(
        context, MaterialPageRoute(builder: (_) => ChatPage(api: widget.api, sessionId: id, title: title, wallpaper: widget.wallpaper)));
    _refresh();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('pxd Hermes')),
        floatingActionButton: FloatingActionButton.extended(
          onPressed: () => _open(null, 'New chat'),
          icon: const Icon(Icons.add),
          label: const Text('New chat'),
        ),
        body: RefreshIndicator(
          onRefresh: _refresh,
          child: busy
              ? const Center(child: CircularProgressIndicator())
              : error != null
                  ? ListView(children: [errorText(error!)])
                  : ListView.builder(
                      itemCount: items.length,
                      itemBuilder: (_, i) {
                        final s = items[i] as Map;
                        final title = (s['title'] ?? s['preview'] ?? s['id']).toString();
                        return ListTile(
                          title: Text(title, maxLines: 1, overflow: TextOverflow.ellipsis),
                          subtitle: Text('${s['source'] ?? ''} · ${s['message_count'] ?? 0} messages'),
                          onTap: () => _open(s['id'].toString(), title),
                        );
                      },
                    ),
        ),
      );
}

// ---------------- Chat ----------------
class ChatItem {
  final String kind; // user, assistant, tool, approval, error, note
  String text;
  String? detail;
  String? runMetadata;
  bool done;
  bool isError;
  Map<String, dynamic>? approval;
  String? answered;
  ChatItem(this.kind, this.text, {this.detail, this.done = true, this.approval}) : isError = false;
}

class ChatPage extends StatefulWidget {
  final HermesApi api;
  final String? sessionId;
  final String title;
  final String wallpaper;
  const ChatPage({super.key, required this.api, required this.sessionId, required this.title, this.wallpaper = 'none'});
  @override
  State<ChatPage> createState() => _ChatPageState();
}

class _ChatPageState extends State<ChatPage> {
  final items = <ChatItem>[];
  final input = TextEditingController();
  final scroll = ScrollController();
  String? sessionId;
  late String title = widget.title;
  String? runId;
  StreamSubscription? sub;
  ChatItem? bubble;
  final tools = <String, ChatItem>{};

  @override
  void initState() {
    super.initState();
    sessionId = widget.sessionId;
    if (sessionId != null) _loadHistory();
  }

  @override
  void dispose() {
    sub?.cancel();
    super.dispose();
  }

  Future<void> _loadHistory() async {
    try {
      final msgs = await widget.api.messages(sessionId!);
      if (!mounted) return;
      setState(() {
        for (final m in msgs) {
          final role = m['role'];
          if (role != 'user' && role != 'assistant') continue;
          final t = textOf(m['content']);
          if (t.isNotEmpty) items.add(ChatItem(role, t));
          for (final tc in (m['tool_calls'] as List? ?? [])) {
            items.add(ChatItem('tool', (tc['function']?['name'] ?? tc['name'] ?? 'tool').toString()));
          }
        }
      });
      _toEnd();
    } catch (e) {
      if (mounted) setState(() => items.add(ChatItem('error', e.toString())));
    }
  }

  void _toEnd() => WidgetsBinding.instance.addPostFrameCallback((_) {
        if (scroll.hasClients) scroll.jumpTo(scroll.position.maxScrollExtent);
      });

  bool _submitting = false;

  Future<void> _send() async {
    final text = input.text.trim();
    if (text.isEmpty || runId != null || _submitting) return;
    _submitting = true;
    try {
      if (sessionId == null) {
        sessionId = (await widget.api.createSession())['id'].toString();
        if (!mounted) return;
        title = text.length > 40 ? '${text.substring(0, 40)}…' : text;
      }
      setState(() {
        items.add(ChatItem('user', text));
        input.clear();
      });
      final id = await widget.api.startRun(sessionId!, text);
      if (!mounted) return;
      setState(() => runId = id);
      bubble = null;
      tools.clear();
      sub = widget.api
          .runEvents(id)
          .listen(_onEvent, onError: (e) => _finish(error: e.toString()), onDone: () => _finish());
    } catch (e) {
      if (mounted) setState(() => items.add(ChatItem('error', e.toString())));
    } finally {
      _submitting = false;
    }
    _toEnd();
  }

  void _finish({String? error}) {
    if (!mounted) return;
    setState(() {
      if (error != null) items.add(ChatItem('error', error));
      runId = null;
    });
    sub = null;
  }

  void _onEvent(Map<String, dynamic> ev) {
    if (!mounted) return;
    setState(() {
      switch (ev['event']) {
        case 'message.delta':
          if (bubble == null) items.add(bubble = ChatItem('assistant', ''));
          bubble!.text += (ev['delta'] ?? '').toString();
        case 'message.interim':
          if (ev['already_streamed'] != true && (ev['text'] ?? '').toString().isNotEmpty) {
            items.add(ChatItem('assistant', ev['text'].toString()));
          }
        case 'tool.started':
          bubble = null;
          final t = ChatItem('tool', ev['tool'].toString(), detail: ev['preview']?.toString(), done: false);
          tools[ev['tool'].toString()] = t;
          items.add(t);
        case 'tool.completed':
          var t = tools.remove(ev['tool'].toString());
          if (t == null) items.add(t = ChatItem('tool', ev['tool'].toString()));
          t.done = true;
          t.isError = ev['error'] == true;
          t.detail = ev['preview']?.toString() ?? t.detail;
        case 'approval.request':
          items.add(ChatItem('approval', (ev['description'] ?? 'Hermes wants approval').toString(),
              detail: ev['command']?.toString(), approval: ev));
        case 'run.completed':
          final out = (ev['output'] ?? '').toString();
          if (bubble == null && out.isNotEmpty) items.add(bubble = ChatItem('assistant', out));
          if (bubble != null) {
            if (out.isNotEmpty) bubble!.text = out;
            final runtime = ev['runtime'];
            final model = runtime is Map ? runtime['model'] : null;
            final usage = ev['usage'];
            final total = usage is Map ? usage['total_tokens'] : null;
            final name = model is String && model.trim().isNotEmpty ? model.trim() : null;
            bubble!.runMetadata = total is int && total > 0
                ? '${name ?? 'Model unconfirmed'} · ${MaterialLocalizations.of(context).formatDecimal(total)} tokens'
                : name;
          }
          runId = null;
        case 'run.failed' || 'run.interrupted':
          items.add(ChatItem('error', (ev['error'] ?? 'The run failed.').toString()));
          runId = null;
        case 'run.cancelled':
          items.add(ChatItem('note', 'Stopped.'));
          runId = null;
      }
    });
    _toEnd();
  }

  Future<void> _answer(ChatItem item, String choice) async {
    try {
      final approval = item.approval!;
      final requestId = approval['request_id'] ?? approval['prompt_id'];
      final generation = approval['execution_generation'];
      await widget.api.approve(approval['run_id'].toString(), choice, requestId?.toString(),
          expectedGeneration: generation is int ? generation : null);
      if (mounted) setState(() => item.answered = choice);
    } catch (e) {
      if (mounted) snack(context, e);
    }
  }

  Future<void> _menu(String v) async {
    if (sessionId == null) return;
    if (v == 'rename') {
      final c = TextEditingController(text: title);
      final t = await showDialog<String>(
        context: context,
        builder: (d) => AlertDialog(
          title: const Text('Rename chat'),
          content: TextField(controller: c, autofocus: true),
          actions: [
            TextButton(onPressed: () => Navigator.pop(d), child: const Text('Cancel')),
            TextButton(onPressed: () => Navigator.pop(d, c.text.trim()), child: const Text('Save')),
          ],
        ),
      );
      if (t == null || t.isEmpty) return;
      try {
        await widget.api.renameSession(sessionId!, t);
        setState(() => title = t);
      } catch (e) {
        if (mounted) snack(context, e);
      }
    } else if (v == 'delete' && await confirmDelete(context, 'Delete this chat? This cannot be undone.')) {
      try {
        await widget.api.deleteSession(sessionId!);
        if (mounted) Navigator.pop(context);
      } catch (e) {
        if (mounted) snack(context, e);
      }
    }
  }

  static const labels = {'once': 'Allow once', 'session': 'This chat', 'always': 'Always', 'deny': 'Deny'};

  Widget _item(ChatItem it) {
    final w = MediaQuery.of(context).size.width * 0.82;
    switch (it.kind) {
      case 'user' || 'assistant':
        final me = it.kind == 'user';
        return Align(
          alignment: me ? Alignment.centerRight : Alignment.centerLeft,
          child: Container(
            constraints: BoxConstraints(maxWidth: w),
            margin: const EdgeInsets.symmetric(vertical: 4),
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
                color: me ? const Color(0xFF2B3340) : const Color(0xFF1C1F25),
                borderRadius: BorderRadius.circular(12)),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                SelectableText(it.text),
                if (it.runMetadata != null)
                  Chip(label: Text(it.runMetadata!)),
              ],
            ),
          ),
        );
      case 'tool':
        return Theme(
          data: Theme.of(context).copyWith(dividerColor: Colors.transparent),
          child: ExpansionTile(
            dense: true,
            tilePadding: EdgeInsets.zero,
            leading: it.done
                ? Icon(it.isError ? Icons.error_outline : Icons.check,
                    size: 18, color: it.isError ? Colors.redAccent : Colors.grey)
                : const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)),
            title: Text(it.text, style: const TextStyle(color: Colors.grey, fontSize: 13)),
            children: [
              if (it.detail != null)
                SelectableText(it.detail!, style: const TextStyle(fontFamily: 'monospace', fontSize: 12))
            ],
          ),
        );
      case 'approval':
        final choices = (it.approval!['choices'] as List?)?.cast<String>() ?? ['once', 'deny'];
        return Card(
          color: const Color(0xFF2A2516),
          shape: RoundedRectangleBorder(
              side: const BorderSide(color: accent), borderRadius: BorderRadius.circular(12)),
          child: Padding(
            padding: const EdgeInsets.all(12),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              const Text('Hermes wants approval', style: TextStyle(fontWeight: FontWeight.bold)),
              Text(it.text),
              if (it.detail != null)
                Container(
                  width: double.infinity,
                  margin: const EdgeInsets.symmetric(vertical: 8),
                  padding: const EdgeInsets.all(8),
                  color: Colors.black26,
                  child: SelectableText(it.detail!, style: const TextStyle(fontFamily: 'monospace')),
                ),
              if (it.answered != null)
                Text('Answered: ${labels[it.answered] ?? it.answered}', style: const TextStyle(color: Colors.grey))
              else
                Wrap(spacing: 8, children: [
                  for (final c in choices)
                    c == 'once'
                        ? FilledButton(onPressed: () => _answer(it, c), child: Text(labels[c] ?? c))
                        : OutlinedButton(
                            onPressed: () => _answer(it, c),
                            child: Text(labels[c] ?? c,
                                style: TextStyle(color: c == 'deny' ? Colors.redAccent : null))),
                ]),
            ]),
          ),
        );
      case 'error':
        return Padding(
            padding: const EdgeInsets.all(4), child: Text(it.text, style: const TextStyle(color: Colors.redAccent)));
      default:
        return Padding(
            padding: const EdgeInsets.all(4), child: Text(it.text, style: const TextStyle(color: Colors.grey)));
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(
          title: Text(title, overflow: TextOverflow.ellipsis),
          actions: [
            PopupMenuButton<String>(
              onSelected: _menu,
              itemBuilder: (_) => const [
                PopupMenuItem(value: 'rename', child: Text('Rename')),
                PopupMenuItem(value: 'delete', child: Text('Delete')),
              ],
            ),
          ],
        ),
        body: Stack(fit: StackFit.expand, children: [
          if (widget.wallpaper != 'none')
            IgnorePointer(child: ExcludeSemantics(child: Opacity(opacity: 0.35,
              child: AppearanceWallpaperPreview(wallpaperId: widget.wallpaper,
                reduceMotion: MediaQuery.disableAnimationsOf(context))))),
          Column(children: [
          Expanded(
            child: ListView.builder(
              controller: scroll,
              padding: const EdgeInsets.all(12),
              itemCount: items.length,
              itemBuilder: (_, i) => _item(items[i]),
            ),
          ),
          SafeArea(
            top: false,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(12, 4, 8, 8),
              child: Row(children: [
                Expanded(
                  child: TextField(
                    key: const Key('composer'),
                    controller: input,
                    minLines: 1,
                    maxLines: 5,
                    decoration: const InputDecoration(hintText: 'Message Hermes', border: OutlineInputBorder()),
                  ),
                ),
                const SizedBox(width: 8),
                runId == null
                    ? IconButton.filled(key: const Key('send'), onPressed: _send, icon: const Icon(Icons.send))
                    : IconButton.outlined(
                        key: const Key('stop'),
                        onPressed: () => widget.api.stopRun(runId!).catchError((_) {}),
                        icon: const Icon(Icons.stop)),
              ]),
            ),
          ),
        ]),
        ]),
      );
}

// ---------------- Jobs ----------------
class JobsPage extends StatefulWidget {
  final HermesApi api;
  const JobsPage({super.key, required this.api});
  @override
  State<JobsPage> createState() => _JobsPageState();
}

class _JobsPageState extends State<JobsPage> {
  List jobs = [];
  String? error;

  @override
  void initState() {
    super.initState();
    _refresh();
  }

  Future<void> _refresh() async {
    try {
      final j = await widget.api.jobs();
      if (mounted) {
        setState(() {
          jobs = j;
          error = null;
        });
      }
    } catch (e) {
      if (mounted) setState(() => error = e.toString());
    }
  }

  Future<void> _act(Future<void> Function() f) async {
    try {
      await f();
      await _refresh();
    } catch (e) {
      if (mounted) snack(context, e);
    }
  }

  Future<void> _add() async {
    final name = TextEditingController(), sched = TextEditingController(), prompt = TextEditingController();
    final ok = await showDialog<bool>(
      context: context,
      builder: (d) => AlertDialog(
        title: const Text('New scheduled job'),
        content: Column(mainAxisSize: MainAxisSize.min, children: [
          TextField(controller: name, decoration: const InputDecoration(labelText: 'Name')),
          TextField(
              controller: sched,
              decoration: const InputDecoration(labelText: 'Schedule', hintText: 'every 1h or 0 9 * * *')),
          TextField(
              controller: prompt, maxLines: 3, decoration: const InputDecoration(labelText: 'What should Hermes do?')),
        ]),
        actions: [
          TextButton(onPressed: () => Navigator.pop(d, false), child: const Text('Cancel')),
          TextButton(onPressed: () => Navigator.pop(d, true), child: const Text('Add')),
        ],
      ),
    );
    if (ok == true) _act(() => widget.api.createJob(name.text.trim(), sched.text.trim(), prompt.text.trim()));
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('Scheduled jobs')),
        floatingActionButton: FloatingActionButton(onPressed: _add, child: const Icon(Icons.add)),
        body: RefreshIndicator(
          onRefresh: _refresh,
          child: ListView(children: [
            if (error != null) errorText(error!),
            if (error == null && jobs.isEmpty)
              const Padding(padding: EdgeInsets.all(24), child: Text('No scheduled jobs.')),
            for (final j in jobs.cast<Map>()) _job(j),
          ]),
        ),
      );

  Widget _job(Map j) {
    final paused = j['paused'] == true || j['state'] == 'paused' || j['enabled'] == false;
    final s = j['schedule'];
    final sched = j['schedule_display'] ?? (s is Map ? s['display'] ?? s['expr'] : s) ?? '';
    final id = j['id'].toString();
    return Card(
      margin: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text((j['name'] ?? id).toString(), style: const TextStyle(fontWeight: FontWeight.bold)),
          Text('$sched${paused ? ' · paused' : ''}', style: const TextStyle(color: Colors.grey)),
          const SizedBox(height: 4),
          Text((j['prompt'] ?? '').toString(), maxLines: 3, overflow: TextOverflow.ellipsis),
          Wrap(spacing: 4, children: [
            TextButton(onPressed: () => _act(() => widget.api.jobAction(id, 'run')), child: const Text('Run now')),
            TextButton(
                onPressed: () => _act(() => widget.api.jobAction(id, paused ? 'resume' : 'pause')),
                child: Text(paused ? 'Resume' : 'Pause')),
            TextButton(
              onPressed: () async {
                if (await confirmDelete(context, 'Delete this job?')) _act(() => widget.api.deleteJob(id));
              },
              child: const Text('Delete', style: TextStyle(color: Colors.redAccent)),
            ),
          ]),
        ]),
      ),
    );
  }
}

// ---------------- Skills ----------------
class SkillsPage extends StatefulWidget {
  final HermesApi api;
  const SkillsPage({super.key, required this.api});
  @override
  State<SkillsPage> createState() => _SkillsPageState();
}

class _SkillsPageState extends State<SkillsPage> {
  List skills = [], toolsets = [];
  String? error;

  @override
  void initState() {
    super.initState();
    _refresh();
  }

  Future<void> _refresh() async {
    try {
      final r = await Future.wait([widget.api.skills(), widget.api.toolsets()]);
      if (mounted) {
        setState(() {
          skills = r[0];
          toolsets = r[1];
          error = null;
        });
      }
    } catch (e) {
      if (mounted) setState(() => error = e.toString());
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('Skills and toolsets')),
        body: RefreshIndicator(
          onRefresh: _refresh,
          child: ListView(children: [
            if (error != null) errorText(error!),
            if (toolsets.isNotEmpty) const ListTile(title: Text('Toolsets', style: TextStyle(color: accent))),
            for (final t in toolsets.cast<Map>())
              ListTile(
                leading: Icon(t['enabled'] == true ? Icons.toggle_on : Icons.toggle_off_outlined,
                    color: t['enabled'] == true ? accent : Colors.grey),
                title: Text((t['label'] ?? t['name']).toString()),
                subtitle: Text((t['description'] ?? '').toString()),
              ),
            if (skills.isNotEmpty) const ListTile(title: Text('Skills', style: TextStyle(color: accent))),
            for (final s in skills.cast<Map>())
              ListTile(
                title: Text(s['name'].toString()),
                subtitle: Text('${s['category'] != null ? '[${s['category']}] ' : ''}${s['description'] ?? ''}'),
              ),
          ]),
        ),
      );
}

// ---------------- Settings ----------------
class SettingsPage extends StatefulWidget {
  final HermesConfig cfg;
  final VoidCallback onSaved;
  final Future<void> Function(BuildContext) onAppearance;
  const SettingsPage({super.key, required this.cfg, required this.onSaved, required this.onAppearance});
  @override
  State<SettingsPage> createState() => _SettingsPageState();
}

class _SettingsPageState extends State<SettingsPage> {
  late final url = TextEditingController(text: widget.cfg.baseUrl);
  late final key = TextEditingController(text: widget.cfg.apiKey);
  late final cfId = TextEditingController(text: widget.cfg.cfClientId);
  late final cfSecret = TextEditingController(text: widget.cfg.cfClientSecret);
  String status = '';
  bool testing = false;

  Future<void> _save() async {
    setState(() {
      testing = true;
      status = '';
    });
    final c = widget.cfg
      ..baseUrl = url.text.trim()
      ..apiKey = key.text.trim()
      ..cfClientId = cfId.text.trim()
      ..cfClientSecret = cfSecret.text.trim();
    await _storage.write(key: 'baseUrl', value: c.baseUrl);
    await _storage.write(key: 'apiKey', value: c.apiKey);
    await _storage.write(key: 'cfClientId', value: c.cfClientId);
    await _storage.write(key: 'cfClientSecret', value: c.cfClientSecret);
    widget.onSaved();
    try {
      final api = HermesApi(c);
      await api.health();
      await api.sessions(); // proves the API key too
      status = 'Connected.';
    } catch (e) {
      status = 'Could not connect: $e';
    }
    if (mounted) setState(() => testing = false);
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('Settings')),
        body: ListView(padding: const EdgeInsets.all(16), children: [
          ListTile(leading: const Icon(Icons.palette_outlined), title: const Text('Appearance'),
              onTap: () => widget.onAppearance(context)),
          const Divider(),
          TextField(
              controller: url,
              keyboardType: TextInputType.url,
              decoration: const InputDecoration(labelText: 'Server address', hintText: 'https://hermes.example.com')),
          TextField(controller: key, obscureText: true, decoration: const InputDecoration(labelText: 'Hermes API key')),
          const SizedBox(height: 16),
          const Text('Cloudflare Access (only for a Cloudflare address)', style: TextStyle(color: Colors.grey)),
          TextField(controller: cfId, decoration: const InputDecoration(labelText: 'Client ID')),
          TextField(controller: cfSecret, obscureText: true, decoration: const InputDecoration(labelText: 'Client secret')),
          const SizedBox(height: 20),
          FilledButton(onPressed: testing ? null : _save, child: Text(testing ? 'Testing…' : 'Save and test')),
          const SizedBox(height: 12),
          Text(status),
          const SizedBox(height: 12),
          const Text('Keys are kept in Android\'s encrypted storage on this phone.',
              style: TextStyle(color: Colors.grey)),
        ]),
      );
}
