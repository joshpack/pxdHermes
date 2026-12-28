import 'package:flutter/material.dart';

import 'connections.dart';

class ConnectionsPage extends StatefulWidget {
  final Connections? connections;
  const ConnectionsPage({super.key, required this.connections});

  @override
  State<ConnectionsPage> createState() => _ConnectionsPageState();
}

class _ConnectionsPageState extends State<ConnectionsPage> {
  List<Map> sections = [];
  bool loading = false;
  bool changing = false;
  String query = '';

  @override
  void initState() {
    super.initState();
    _refresh();
  }

  Future<void> _refresh() async {
    final api = widget.connections;
    if (api == null || loading) return;
    setState(() => loading = true);
    Future<Map> fetch(Future<Map> Function() request) async {
      try {
        return await request();
      } catch (_) {
        return {'unavailable': true};
      }
    }
    final result = await Future.wait([
      fetch(api.mcpServers), fetch(api.mcpCatalog), fetch(api.messagingPlatforms),
    ]);
    if (mounted) setState(() { sections = result; loading = false; });
  }

  Iterable<Map> _rows(Map data, String key) =>
      data[key] is List ? (data[key] as List).whereType<Map>() : const [];

  void _notice(String text) => ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text(text)));

  Future<void> _change(Future<void> Function() action, {bool refresh = true}) async {
    if (changing) return;
    setState(() => changing = true);
    try {
      await action();
      if (mounted && refresh) await _refresh();
    } catch (_) {
      if (mounted) _notice('Hermes could not complete that action.');
    } finally {
      if (mounted) setState(() => changing = false);
    }
  }

  Future<bool> _confirm(String title) async => await showDialog<bool>(
    context: context,
    builder: (context) => AlertDialog(title: Text(title), actions: [
      TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
      FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('Continue')),
    ]),
  ) ?? false;

  @override
  Widget build(BuildContext context) {
    final api = widget.connections;
    if (api == null) return Scaffold(appBar: AppBar(title: const Text('Connections')),
      body: const Center(child: Text('Configure your Hermes server in Settings first.')));
    final servers = sections.length == 3 ? _rows(sections[0], 'servers').toList() : <Map>[];
    final names = servers.map((item) => item['name']).toSet();
    final catalog = sections.length == 3 ? _rows(sections[1], 'entries') : const <Map>[];
    final messaging = sections.length == 3 ? _rows(sections[2], 'platforms') : const <Map>[];
    bool matches(Object? name) => name is String && name.toLowerCase().contains(query);
    return Scaffold(appBar: AppBar(title: const Text('Connections'), actions: [
      IconButton(tooltip: 'Refresh', onPressed: loading || changing ? null : _refresh, icon: const Icon(Icons.refresh)),
    ]), body: ListView(padding: const EdgeInsets.all(12), children: [
      TextField(decoration: const InputDecoration(labelText: 'Search connections'),
          onChanged: (value) => setState(() => query = value.trim().toLowerCase())),
      if (loading) const LinearProgressIndicator(),
      const ListTile(title: Text('Connected apps'), subtitle: Text('Manage hosted accounts from desktop.')),
      const ListTile(title: Text('MCP servers')),
      if (sections.isNotEmpty && sections[0]['unavailable'] == true)
        const ListTile(subtitle: Text('MCP server status is unavailable.')),
      for (final row in servers)
        if (matches(row['name'])) ListTile(
          title: Text(row['name'] as String),
          subtitle: Text(row['enabled'] == true ? 'Enabled' : 'Disabled'),
          trailing: PopupMenuButton<String>(enabled: !changing && !loading,
            onSelected: (action) async {
              final name = row['name'] as String;
              if (action == 'remove') {
                if (await _confirm('Remove $name?') && mounted) await _change(() => api.removeMcp(name));
              } else if (action == 'test') {
                await _change(() async {
                  final result = await api.testMcp(name);
                  if (mounted) _notice(result['ok'] == true ? 'Connection test passed.' : 'Connection test did not pass.');
                }, refresh: false);
              } else {
                await _change(() => api.setMcpEnabled(name, row['enabled'] != true));
              }
            }, itemBuilder: (_) => [
              const PopupMenuItem(value: 'test', child: Text('Test')),
              PopupMenuItem(value: 'toggle', child: Text(row['enabled'] == true ? 'Disable' : 'Enable')),
              const PopupMenuItem(value: 'remove', child: Text('Remove')),
            ],
          ),
        ),
      const ListTile(title: Text('MCP catalog')),
      if (sections.length == 3 && sections[1]['unavailable'] == true)
        const ListTile(subtitle: Text('The catalog is unavailable.')),
      for (final row in catalog)
        if (row['name'] is String && !names.contains(row['name']) && matches(row['title'] ?? row['name']))
          ListTile(title: Text((row['title'] ?? row['name']).toString()),
            trailing: TextButton(onPressed: loading || changing ? null : () async {
              if (await _confirm('Install ${row['title'] ?? row['name']}?') && mounted) {
                await _change(() => api.installCatalogEntry(row['name'] as String));
              }
            }, child: const Text('Install'))),
      const ListTile(title: Text('Messaging')),
      if (sections.length == 3 && sections[2]['unavailable'] == true)
        const ListTile(subtitle: Text('Messaging status is unavailable.')),
      for (final row in messaging)
        if (row['id'] != 'api_server' && matches(row['name']))
          ListTile(title: Text(row['name'] as String), subtitle: Text((row['state'] ?? 'Not set up').toString())),
    ]));
  }
}
