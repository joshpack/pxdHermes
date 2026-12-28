/// Request signature used by [Connections]. The integration owns transport and
/// authentication; this feature never adds, forwards, or substitutes credentials.
typedef ConnectionsRequest = Future<dynamic> Function(
  String method,
  String path, [
  Object? body,
]);

/// Android-side connection operations that use the Hermes backend API.
///
/// Hosted connectors are deliberately not dispatched over this API: Desktop
/// manages them through its SSH CLI boundary. Android integration must supply
/// an equivalent trusted SSH/hosted connector adapter rather than weakening
/// that boundary by sending credentials to a different endpoint.
class Connections {
  final ConnectionsRequest request;

  const Connections(this.request);

  Future<Map> mcpServers() async =>
      _map(await request('GET', '/api/mcp/servers'));
  Future<Map> mcpCatalog() async =>
      _map(await request('GET', '/api/mcp/catalog'));
  Future<Map> messagingPlatforms() async =>
      _map(await request('GET', '/api/messaging/platforms'));

  Future<Map> testMcp(String name) async => _map(
    await request('POST', '/api/mcp/servers/${Uri.encodeComponent(name)}/test'),
  );

  Future<void> setMcpEnabled(String name, bool enabled) async {
    await request(
      'PUT',
      '/api/mcp/servers/${Uri.encodeComponent(name)}/enabled',
      {'enabled': enabled},
    );
  }

  Future<void> removeMcp(String name) async {
    await request('DELETE', '/api/mcp/servers/${Uri.encodeComponent(name)}');
  }

  Future<void> installCatalogEntry(String name) async {
    await request('POST', '/api/mcp/catalog/install', {
      'name': name,
      'enable': true,
    });
  }

  Future<void> restartGateway() async {
    await request('POST', '/api/gateway/restart', {});
  }

  /// Parses the two text streams returned by `hermes connectors list/accounts`.
  static List<Map<String, dynamic>> parseHosted(String list, String accounts) {
    final apps = <String, Map<String, dynamic>>{};
    for (final line in list.split('\n')) {
      final match = RegExp(r'^(\S+)\s+(connected|not connected)\s*$')
          .firstMatch(line);
      if (match == null) continue;
      apps[match[1]!] = {
        'app': match[1],
        'connected': match[2] == 'connected',
        'accounts': <Map<String, dynamic>>[],
      };
    }
    for (final line in accounts.split('\n')) {
      final match = RegExp(r'^(\S+)\s+(.+?)\s{2,}(\S+)\s*$').firstMatch(line);
      if (match == null) continue;
      final app = match[1]!;
      final rawName = match[2]!;
      final unnamed = rawName.endsWith(' (unnamed)');
      final row = apps.putIfAbsent(
        app,
        () => {
          'app': app,
          'connected': false,
          'accounts': <Map<String, dynamic>>[],
        },
      );
      (row['accounts'] as List<Map<String, dynamic>>).add({
        'name': unnamed ? rawName.substring(0, rawName.length - 10) : rawName,
        'unnamed': unnamed,
        'status': match[3],
      });
    }
    return apps.values.toList();
  }

  static bool isValidApp(String? value) =>
      value != null && RegExp(r'^[a-z0-9_]{1,64}$').hasMatch(value);

  static bool isValidAlias(String? value) =>
      value == null ||
      value.isEmpty ||
      RegExp(r'^[A-Za-z0-9_.-]{1,64}$').hasMatch(value);

  /// Hosted action guards mirror Desktop's shell-bound input validation.
  /// Dispatch belongs to the trusted SSH integration, not [request].
  static void validateHostedAction(String app, [String? alias]) {
    if (!isValidApp(app) || !isValidAlias(alias)) {
      throw ArgumentError('Invalid app or account name');
    }
  }

  static Map _map(dynamic value) {
    if (value is Map) return value;
    throw const FormatException('Expected a JSON object from Hermes API');
  }
}
