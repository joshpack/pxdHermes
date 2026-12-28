import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;

import 'connections.dart';

class HermesConfig {
  String baseUrl;
  String apiKey;
  String cfClientId;
  String cfClientSecret;

  HermesConfig({this.baseUrl = '', this.apiKey = '', this.cfClientId = '', this.cfClientSecret = ''});

  bool get isSet => baseUrl.isNotEmpty && apiKey.isNotEmpty;
}

class HermesError implements Exception {
  final int status;
  final String message;
  HermesError(this.status, this.message);
  @override
  String toString() => status > 0 ? '$status: $message' : message;
}

/// Splits an SSE byte stream into the JSON objects of its `data:` frames.
class SseParser {
  String _buf = '';
  final void Function(Map<String, dynamic>) onEvent;
  SseParser(this.onEvent);

  void add(String chunk) {
    _buf += chunk.replaceAll('\r\n', '\n');
    int i;
    while ((i = _buf.indexOf('\n\n')) >= 0) {
      final frame = _buf.substring(0, i);
      _buf = _buf.substring(i + 2);
      final data = frame
          .split('\n')
          .where((l) => l.startsWith('data:'))
          .map((l) => l.substring(5).replaceFirst(RegExp(r'^ '), ''))
          .join('\n');
      if (data.isEmpty) continue;
      try {
        final obj = jsonDecode(data);
        if (obj is Map<String, dynamic>) onEvent(obj);
      } catch (_) {/* skip bad frame */}
    }
  }
}

class HermesApi {
  final HermesConfig cfg;
  final http.Client _client;
  HermesApi(this.cfg, [http.Client? client]) : _client = client ?? http.Client();

  Connections get connections => Connections(_call);

  Map<String, String> headers([Map<String, String> extra = const {}]) => {
        'Content-Type': 'application/json',
        if (cfg.apiKey.isNotEmpty) 'Authorization': 'Bearer ${cfg.apiKey}',
        if (cfg.cfClientId.isNotEmpty && cfg.cfClientSecret.isNotEmpty) ...{
          'CF-Access-Client-Id': cfg.cfClientId,
          'CF-Access-Client-Secret': cfg.cfClientSecret,
        },
        ...extra,
      };

  Uri _u(String path) => Uri.parse(cfg.baseUrl.replaceAll(RegExp(r'/+$'), '') + path);

  Future<dynamic> _call(String method, String path, [Object? body]) async {
    final req = http.Request(method, _u(path))..headers.addAll(headers());
    if (body != null) req.body = jsonEncode(body);
    final res = await http.Response.fromStream(await _client.send(req).timeout(const Duration(seconds: 30)));
    dynamic data;
    try {
      data = res.body.isEmpty ? null : jsonDecode(res.body);
    } catch (_) {
      data = res.body;
    }
    if (res.statusCode >= 400) {
      String msg = res.reasonPhrase ?? 'error';
      if (data is Map) {
        final e = data['error'];
        msg = (e is Map ? e['message'] : e)?.toString() ?? data['message']?.toString() ?? msg;
      } else if (data is String && data.isNotEmpty) {
        msg = data.length > 200 ? '${data.substring(0, 200)}…' : data;
      }
      throw HermesError(res.statusCode, msg);
    }
    return data;
  }

  static String _e(String s) => Uri.encodeComponent(s);
  static List _list(dynamic d, [String key = 'data']) => d is List ? d : (d is Map ? (d[key] ?? d['data'] ?? []) as List : []);

  Future<void> health() => _call('GET', '/health');
  Future<List> sessions() async => _list(await _call('GET', '/api/sessions?limit=100'));
  Future<Map> createSession() async {
    final d = await _call('POST', '/api/sessions', {}) as Map;
    return (d['session'] ?? d) as Map;
  }
  Future<void> renameSession(String id, String title) => _call('PATCH', '/api/sessions/${_e(id)}', {'title': title});
  Future<void> deleteSession(String id) => _call('DELETE', '/api/sessions/${_e(id)}');
  Future<List> messages(String id) async => _list(await _call('GET', '/api/sessions/${_e(id)}/messages'));
  Future<String> startRun(String sessionId, String input) async =>
      (await _call('POST', '/v1/runs', {'input': input, 'session_id': sessionId}) as Map)['run_id'] as String;
  Future<void> stopRun(String runId) => _call('POST', '/v1/runs/${_e(runId)}/stop', {});
  Future<void> approve(String runId, String choice, String? requestId, {int? expectedGeneration}) async {
    if (requestId == null || requestId.trim().isEmpty) {
      throw HermesError(0, 'Approval request ID is missing.');
    }
    if (!const {'once', 'session', 'always', 'deny'}.contains(choice)) {
      throw HermesError(0, 'Unsupported approval choice.');
    }
    final path = '/v1/runs/${_e(runId)}';
    final projection = await _call('GET', path);
    if (projection is! Map || projection['run_id'] != runId) {
      throw HermesError(0, 'Could not verify the pending approval.');
    }
    final generation = projection['execution_generation'];
    final controls = projection['pending_controls'];
    if (generation is! int || generation < 1 || controls is! List ||
        (expectedGeneration != null && expectedGeneration != generation)) {
      throw HermesError(0, 'Could not verify the pending approval.');
    }
    final matching = controls.whereType<Map>().where((control) =>
        control['kind'] == 'approval' &&
        (control['prompt_id'] == requestId || control['request_id'] == requestId)).toList();
    if (matching.length != 1) throw HermesError(0, 'That approval is no longer available.');
    final control = matching.single;
    final promptId = control['prompt_id'];
    final alias = control['request_id'];
    final choices = control['choices'];
    if ((promptId != null && promptId != requestId) ||
        (alias != null && alias != requestId) ||
        choices is! List || !choices.contains(choice)) {
      throw HermesError(0, 'That approval is no longer available.');
    }
    await _call('POST', '$path/approval', {
      'choice': choice,
      'request_id': requestId,
      'execution_generation': generation,
    });
  }
  Future<List> jobs() async => _list(await _call('GET', '/api/jobs?include_disabled=true'), 'jobs');
  Future<void> createJob(String name, String schedule, String prompt) =>
      _call('POST', '/api/jobs', {'name': name, 'schedule': schedule, 'prompt': prompt});
  Future<void> jobAction(String id, String action) => _call('POST', '/api/jobs/${_e(id)}/$action', {});
  Future<void> deleteJob(String id) => _call('DELETE', '/api/jobs/${_e(id)}');
  Future<List> skills() async => _list(await _call('GET', '/v1/skills'));
  Future<List> toolsets() async => _list(await _call('GET', '/v1/toolsets'));

  /// Streams a run's events until the server closes the stream.
  Stream<Map<String, dynamic>> runEvents(String runId) async* {
    final req = http.Request('GET', _u('/v1/runs/${_e(runId)}/events'))
      ..headers.addAll(headers({'Accept': 'text/event-stream'}));
    final res = await _client.send(req);
    if (res.statusCode >= 400) throw HermesError(res.statusCode, 'could not open event stream');
    final out = StreamController<Map<String, dynamic>>();
    final parser = SseParser(out.add);
    final sub = res.stream.transform(utf8.decoder).listen(parser.add,
        onError: out.addError, onDone: out.close, cancelOnError: true);
    out.onCancel = sub.cancel;
    yield* out.stream;
  }
}

String textOf(dynamic content) {
  if (content is String) return content;
  if (content is List) return content.map((c) => c is Map ? (c['text'] ?? '') : '').join();
  return content == null ? '' : jsonEncode(content);
}
