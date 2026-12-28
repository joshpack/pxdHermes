import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:pxd_hermes/api.dart';
import 'package:pxd_hermes/main.dart';

void main() {
  testWidgets('chat: send, stream, approve, finish', (tester) async {
    final events = StreamController<List<int>>();
    Map? approvalBody;
    var currentGeneration = 4;
    final sessionReady = Completer<void>();
    var creates = 0;
    var starts = 0;
    final client = MockClient.streaming((req, body) async {
      final path = req.url.path;
      http.StreamedResponse json(Object o, [int code = 200]) =>
          http.StreamedResponse(Stream.value(utf8.encode(jsonEncode(o))), code);
      if (path == '/api/sessions' && req.method == 'POST') {
        creates++;
        await sessionReady.future;
        return json({'object': 'hermes.session', 'session': {'id': 's9'}}, 201);
      }
      if (path == '/v1/runs') {
        starts++;
        return json({'run_id': 'run_1', 'status': 'started'}, 202);
      }
      if (path == '/v1/runs/run_1') {
        return json({'run_id': 'run_1', 'execution_generation': currentGeneration, 'pending_controls': [
          {'kind': 'approval', 'prompt_id': 'r1', 'execution_generation': currentGeneration, 'choices': ['once', 'session', 'deny']},
        ]});
      }
      if (path == '/v1/runs/run_1/events') return http.StreamedResponse(events.stream, 200);
      if (path == '/v1/runs/run_1/approval') {
        approvalBody = jsonDecode(utf8.decode(await body.expand((b) => b).toList()));
        return json({'resolved': 1});
      }
      return json({'error': 'unexpected $path'}, 404);
    });
    final api = HermesApi(HermesConfig(baseUrl: 'http://x', apiKey: 'k'), client);
    await tester.pumpWidget(MaterialApp(home: ChatPage(api: api, sessionId: null, title: 'New chat')));

    await tester.enterText(find.byKey(const Key('composer')), 'clean tmp');
    await tester.tap(find.byKey(const Key('send')));
    await tester.tap(find.byKey(const Key('send')));
    await tester.pump();
    sessionReady.complete();
    await tester.pump(const Duration(milliseconds: 50));
    expect(creates, 1);
    expect(starts, 1);
    expect(find.text('clean tmp'), findsWidgets);
    expect(find.byKey(const Key('stop')), findsOneWidget);

    void ev(Map<String, dynamic> e) => events.add(utf8.encode('data: ${jsonEncode({'run_id': 'run_1', ...e})}\n\n'));
    ev({'event': 'message.delta', 'delta': 'Let me '});
    ev({'event': 'message.delta', 'delta': 'check.'});
    ev({'event': 'tool.started', 'tool': 'terminal', 'preview': 'rm -rf /tmp/x'});
    ev({'event': 'approval.request', 'command': 'rm -rf /tmp/x', 'description': 'recursive delete',
        'choices': ['once', 'session', 'deny'], 'prompt_id': 'r1', 'execution_generation': 3});
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.text('Let me check.'), findsOneWidget);
    expect(find.text('Hermes wants approval'), findsOneWidget);

    expect(approvalBody, isNull);
    await tester.tap(find.text('Allow once'));
    await tester.pump(const Duration(milliseconds: 50));
    expect(approvalBody, isNull);
    currentGeneration = 3;
    await tester.ensureVisible(find.text('Allow once'));
    await tester.tap(find.text('Allow once'));
    await tester.pump(const Duration(milliseconds: 50));
    expect(approvalBody, {'choice': 'once', 'request_id': 'r1', 'execution_generation': 3});
    expect(find.text('Answered: Allow once'), findsOneWidget);

    ev({'event': 'tool.completed', 'tool': 'terminal', 'error': false, 'preview': 'ok'});
    ev({'event': 'run.completed', 'output': 'Done.', 'runtime': {'model': 'served-model'}, 'usage': {'total_tokens': 123}});
    await events.close();
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.text('Done.'), findsOneWidget);
    expect(find.text('served-model · 123 tokens'), findsOneWidget);
    expect(find.byKey(const Key('send')), findsOneWidget);
    expect(find.byIcon(Icons.check), findsOneWidget);
  });
}
