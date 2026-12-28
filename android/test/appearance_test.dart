import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pxd_hermes/appearance.dart';

void main() {
  testWidgets('shows accent presets and reports selection', (tester) async {
    Color? selected;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: AppearancePreferences(
            accentColor: const Color(0xffd97757),
            wallpaperId: 'neural',
            onAccentChanged: (color) => selected = color,
            onWallpaperChanged: (_) {},
          ),
        ),
      ),
    );

    expect(find.text('Accent color'), findsOneWidget);
    expect(find.byKey(const ValueKey('accent-blue')), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('accent-blue')));
    expect(selected, const Color(0xff65a5fa));
  });

  testWidgets('shows all wallpaper choices and reports selection', (
    tester,
  ) async {
    String? selected;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: AppearancePreferences(
            accentColor: const Color(0xffd97757),
            wallpaperId: 'neural',
            onAccentChanged: (_) {},
            onWallpaperChanged: (id) => selected = id,
          ),
        ),
      ),
    );

    expect(find.byKey(const ValueKey('wallpaper-none')), findsOneWidget);
    expect(find.byKey(const ValueKey('wallpaper-neural')), findsOneWidget);
    expect(find.byKey(const ValueKey('wallpaper-circuit')), findsOneWidget);
    expect(find.byKey(const ValueKey('wallpaper-waves')), findsOneWidget);
    expect(
      find.byKey(const ValueKey('wallpaper-constellation')),
      findsOneWidget,
    );
    expect(find.byKey(const ValueKey('wallpaper-tokens')), findsOneWidget);
    expect(find.byKey(const ValueKey('wallpaper-matrix-rain')), findsOneWidget);
    expect(
      find.byKey(const ValueKey('wallpaper-neural-bloom')),
      findsOneWidget,
    );
    expect(
      find.byKey(const ValueKey('wallpaper-inference-grid')),
      findsOneWidget,
    );

    final scrollable = find
        .descendant(
          of: find.byType(AppearancePreferences),
          matching: find.byType(Scrollable),
        )
        .first;
    await tester.drag(scrollable, const Offset(0, -260));
    await tester.pumpAndSettle();
    final button = find.byKey(const ValueKey('wallpaper-matrix-rain'));
    expect(tester.getRect(button).overlaps(tester.getRect(scrollable)), isTrue);
    await tester.tap(button);
    expect(selected, 'matrix-rain');
  });

  testWidgets('animated wallpaper preview honors reduced motion', (
    tester,
  ) async {
    await tester.pumpWidget(
      const MaterialApp(
        home: Scaffold(
          body: AppearanceWallpaperPreview(
            wallpaperId: 'matrix-rain',
            reduceMotion: true,
          ),
        ),
      ),
    );
    expect(
      find.byKey(const ValueKey('matrix-rain-still-preview')),
      findsOneWidget,
    );
    expect(find.byKey(const ValueKey('matrix-rain-animation')), findsNothing);
  });

  testWidgets('no wallpaper renders a clear preview', (tester) async {
    await tester.pumpWidget(
      const MaterialApp(
        home: Scaffold(body: AppearanceWallpaperPreview(wallpaperId: 'none')),
      ),
    );
    expect(find.text('No wallpaper'), findsOneWidget);
  });
}
