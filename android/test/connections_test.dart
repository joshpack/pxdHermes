import 'package:flutter_test/flutter_test.dart';
import 'package:pxd_hermes/connections.dart';

typedef Seen = ({String method, String path, Object? body});

void main() {
  test(
    'loads connection sources through the injected request callback',
    () async {
      final seen = <Seen>[];
      final connections = Connections((method, path, [body]) async {
        seen.add((method: method, path: path, body: body));
        if (path == '/api/mcp/servers') {
          return {
            'servers': [
              {'name': 'github'},
            ],
          };
        }
        if (path == '/api/mcp/catalog') {
          return {
            'entries': [
              {'name': 'slack'},
            ],
          };
        }
        return {
          'platforms': [
            {'id': 'telegram'},
          ],
        };
      });

      expect(
        (await connections.mcpServers())['servers'].single['name'],
        'github',
      );
      expect(
        (await connections.mcpCatalog())['entries'].single['name'],
        'slack',
      );
      expect(
        (await connections.messagingPlatforms())['platforms'].single['id'],
        'telegram',
      );
      expect(seen.map((r) => '${r.method} ${r.path}').toList(), [
        'GET /api/mcp/servers',
        'GET /api/mcp/catalog',
        'GET /api/messaging/platforms',
      ]);
    },
  );

  test('uses desktop MCP mutation routes and encoded server names', () async {
    final seen = <Seen>[];
    final connections = Connections((method, path, [body]) async {
      seen.add((method: method, path: path, body: body));
      return {'ok': true, 'tools': []};
    });

    await connections.testMcp('my server');
    await connections.setMcpEnabled('my server', false);
    await connections.removeMcp('my server');
    await connections.installCatalogEntry('github');
    await connections.restartGateway();

    expect(seen.map((r) => '${r.method} ${r.path}').toList(), [
      'POST /api/mcp/servers/my%20server/test',
      'PUT /api/mcp/servers/my%20server/enabled',
      'DELETE /api/mcp/servers/my%20server',
      'POST /api/mcp/catalog/install',
      'POST /api/gateway/restart',
    ]);
    expect(seen[1].body, {'enabled': false});
    expect(seen[3].body, {'name': 'github', 'enable': true});
    expect(seen[4].body, {});
  });

  test('parses hosted connector output and validates shell-bound names', () {
    final apps = Connections.parseHosted(
      'gmail connected\nslack not connected\nnoise',
      'gmail alice@example.com  active\ngmail Work (unnamed)  expired\n',
    );
    expect(apps, [
      {
        'app': 'gmail',
        'connected': true,
        'accounts': [
          {'name': 'alice@example.com', 'unnamed': false, 'status': 'active'},
          {'name': 'Work', 'unnamed': true, 'status': 'expired'},
        ],
      },
      {'app': 'slack', 'connected': false, 'accounts': []},
    ]);
    expect(Connections.isValidApp('cloudflare_mcp'), isTrue);
    expect(Connections.isValidApp('bad; rm -rf'), isFalse);
    expect(Connections.isValidAlias('Work-2'), isTrue);
    expect(Connections.isValidAlias('bad alias'), isFalse);
  });

  test('hosted input validation rejects unsafe names before dispatch', () {
    expect(
      () => Connections.validateHostedAction('bad;cmd'),
      throwsArgumentError,
    );
    expect(
      () => Connections.validateHostedAction('gmail', 'bad alias'),
      throwsArgumentError,
    );
  });
}
