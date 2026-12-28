import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:pxd_hermes/api.dart';

void main() {
  test('SSE parser handles split frames, comments and CRLF', () {
    final got = <String>[];
    final p = SseParser((e) => got.add(e['event']));
    p.add('data: {"event":"a"}\n\n: keepalive\n\ndata: {"ev');
    p.add('ent":"b"}\r\n\r\n');
    p.add('event: x\ndata: {"event":"c"}\n\n');
    expect(got, ['a', 'b', 'c']);
  });

  test('sends auth and Cloudflare headers, parses lists and errors', () async {
    final seen = <http.BaseRequest>[];
    final client = MockClient((req) async {
      seen.add(req);
      if (req.headers['Authorization'] != 'Bearer k') return http.Response('{"error":{"message":"Invalid API key"}}', 401);
      if (req.url.path == '/api/sessions') return http.Response('{"object":"list","data":[{"id":"s1"}]}', 200);
      if (req.url.path == '/api/jobs' && req.method == 'GET') return http.Response('{"jobs":[{"id":"j1"}]}', 200);
      if (req.url.path == '/v1/skills') return http.Response('[{"name":"github"}]', 200);
      if (req.url.path == '/v1/runs') {
        expect(jsonDecode(req.body), {'input': 'hi', 'session_id': 's1'});
        return http.Response('{"run_id":"run_1","status":"started"}', 202);
      }
      return http.Response('{"error":"Name is required"}', 400);
    });
    final api = HermesApi(HermesConfig(baseUrl: 'https://h.example/', apiKey: 'k', cfClientId: 'id', cfClientSecret: 'sec'), client);
    expect((await api.sessions()).first['id'], 's1');
    expect((await api.jobs()).first['id'], 'j1');
    expect((await api.skills()).first['name'], 'github');
    expect(await api.startRun('s1', 'hi'), 'run_1');
    expect(seen.last.headers['CF-Access-Client-Id'], 'id');
    expect(seen.last.headers['CF-Access-Client-Secret'], 'sec');
    expect(seen.first.url.toString(), 'https://h.example/api/sessions?limit=100');
    await expectLater(api.createJob('', 'x', 'y'), throwsA(predicate((e) => e.toString() == '400: Name is required')));
    final bad = HermesApi(HermesConfig(baseUrl: 'https://h.example', apiKey: 'x'), client);
    await expectLater(bad.sessions(), throwsA(predicate((e) => e is HermesError && e.status == 401)));
  });

  test('approval does not post for stale, conflicting or duplicate controls', () async {
    var posts = 0;
    Map<dynamic, dynamic> control = {'kind': 'approval', 'prompt_id': 'r1', 'choices': ['deny']};
    var copies = 1;
    final api = HermesApi(HermesConfig(baseUrl: 'https://h.example', apiKey: 'k'), MockClient((req) async {
      if (req.method == 'POST') {
        posts++;
        return http.Response('{}', 200);
      }
      return http.Response(jsonEncode({'run_id': 'run_1', 'execution_generation': 3,
        'pending_controls': List.filled(copies, control)}), 200);
    }));
    await expectLater(api.approve('run_1', 'once', 'r1'), throwsA(isA<HermesError>()));
    await expectLater(api.approve('run_1', 'deny', 'stale'), throwsA(isA<HermesError>()));
    control['request_id'] = 'another';
    await expectLater(api.approve('run_1', 'deny', 'r1'), throwsA(isA<HermesError>()));
    control.remove('request_id');
    copies = 2;
    await expectLater(api.approve('run_1', 'deny', 'r1'), throwsA(isA<HermesError>()));
    expect(posts, 0);
  });

  test('run event stream yields events in order', () async {
    final client = MockClient.streaming((req, _) async {
      final frames = [
        'data: {"event":"message.delta","delta":"Hi"}\n\n',
        ': keepalive\n\n',
        'data: {"event":"approval.request","choices":["once","deny"],"request_id":"r1"}\n\n',
        'data: {"event":"run.completed","output":"Hi"}\n\n',
      ];
      return http.StreamedResponse(Stream.fromIterable(frames.map(utf8.encode)), 200);
    });
    final api = HermesApi(HermesConfig(baseUrl: 'http://x', apiKey: 'k'), client);
    final evs = await api.runEvents('run_1').map((e) => e['event']).toList();
    expect(evs, ['message.delta', 'approval.request', 'run.completed']);
  });
}
