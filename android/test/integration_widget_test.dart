import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pxd_hermes/main.dart';

void main() {
  testWidgets('Settings opens the Android appearance controls', (tester) async {
    FlutterSecureStorage.setMockInitialValues({});
    await tester.pumpWidget(const PxdHermesApp());
    await tester.pumpAndSettle();
    await tester.tap(find.text('Appearance'));
    await tester.pumpAndSettle();
    expect(find.text('Accent color'), findsOneWidget);
  });

  testWidgets('Connections is reachable from the navigation bar', (tester) async {
    FlutterSecureStorage.setMockInitialValues({});
    await tester.pumpWidget(const PxdHermesApp());
    await tester.pumpAndSettle();
    await tester.tap(find.text('Connections'));
    await tester.pumpAndSettle();
    expect(find.text('Configure your Hermes server in Settings first.'), findsOneWidget);
  });
}
