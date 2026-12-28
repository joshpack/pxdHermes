import 'dart:math' as math;

import 'package:flutter/material.dart';

const appearanceAccentPresets = <AppearanceAccentPreset>[
  AppearanceAccentPreset('Terracotta', Color(0xffd97757), 'terracotta'),
  AppearanceAccentPreset('Blue', Color(0xff65a5fa), 'blue'),
  AppearanceAccentPreset('Teal', Color(0xff35bfb4), 'teal'),
  AppearanceAccentPreset('Green', Color(0xff75bc56), 'green'),
  AppearanceAccentPreset('Purple', Color(0xffa587f5), 'purple'),
  AppearanceAccentPreset('Rose', Color(0xffea78a8), 'rose'),
];

@immutable
class AppearanceAccentPreset {
  final String name;
  final Color color;
  final String id;
  const AppearanceAccentPreset(this.name, this.color, this.id);
}

@immutable
class AppearanceWallpaper {
  final String id;
  final String name;
  final bool animated;
  const AppearanceWallpaper(this.id, this.name, {this.animated = false});
}

const appearanceWallpapers = <AppearanceWallpaper>[
  AppearanceWallpaper('none', 'None'),
  AppearanceWallpaper('neural', 'Neural net'),
  AppearanceWallpaper('circuit', 'Circuit'),
  AppearanceWallpaper('waves', 'Data waves'),
  AppearanceWallpaper('constellation', 'Constellation'),
  AppearanceWallpaper('tokens', 'Tokens'),
  AppearanceWallpaper('matrix-rain', 'Matrix Rain', animated: true),
  AppearanceWallpaper('neural-bloom', 'Neural Bloom', animated: true),
  AppearanceWallpaper('inference-grid', 'Inference Grid', animated: true),
];

class AppearancePreferences extends StatelessWidget {
  final Color accentColor;
  final String wallpaperId;
  final ValueChanged<Color> onAccentChanged;
  final ValueChanged<String> onWallpaperChanged;
  final bool reduceMotion;

  const AppearancePreferences({
    super.key,
    required this.accentColor,
    required this.wallpaperId,
    required this.onAccentChanged,
    required this.onWallpaperChanged,
    this.reduceMotion = false,
  });

  @override
  Widget build(BuildContext context) => ListView(
    padding: EdgeInsets.zero,
    children: [
      Text('Accent color', style: Theme.of(context).textTheme.titleMedium),
      const SizedBox(height: 8),
      Wrap(
        spacing: 8,
        runSpacing: 8,
        children: [
          for (final preset in appearanceAccentPresets)
            _AccentButton(
              preset: preset,
              selected: accentColor.toARGB32() == preset.color.toARGB32(),
              onPressed: () => onAccentChanged(preset.color),
            ),
          OutlinedButton.icon(
            key: const ValueKey('accent-custom'),
            onPressed: () => _chooseCustomAccent(context),
            icon: const Icon(Icons.colorize),
            label: const Text('Custom'),
          ),
        ],
      ),
      const SizedBox(height: 24),
      Text('Wallpaper', style: Theme.of(context).textTheme.titleMedium),
      const SizedBox(height: 8),
      LayoutBuilder(
        builder: (context, constraints) {
          final columns = constraints.maxWidth >= 560 ? 3 : 2;
          return GridView.builder(
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            itemCount: appearanceWallpapers.length,
            gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
              crossAxisCount: columns,
              crossAxisSpacing: 10,
              mainAxisSpacing: 10,
              childAspectRatio: 1.55,
            ),
            itemBuilder: (context, index) {
              final wallpaper = appearanceWallpapers[index];
              return _WallpaperTile(
                wallpaper: wallpaper,
                selected: wallpaper.id == wallpaperId,
                reduceMotion: reduceMotion,
                onTap: () => onWallpaperChanged(wallpaper.id),
              );
            },
          );
        },
      ),
    ],
  );

  Future<void> _chooseCustomAccent(BuildContext context) async {
    final controller = TextEditingController(
      text:
          '#${accentColor.toARGB32().toRadixString(16).substring(2).toUpperCase()}',
    );
    final value = await showDialog<Color>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Custom accent color'),
        content: TextField(
          key: const ValueKey('custom-accent-input'),
          controller: controller,
          autofocus: true,
          decoration: const InputDecoration(
            labelText: 'Hex color',
            hintText: '#RRGGBB',
          ),
          onSubmitted: (text) => Navigator.pop(context, _parseHex(text)),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, _parseHex(controller.text)),
            child: const Text('Apply'),
          ),
        ],
      ),
    );
    controller.dispose();
    if (value != null) onAccentChanged(value);
  }
}

Color? _parseHex(String value) {
  final cleaned = value.trim().replaceFirst('#', '');
  if (!RegExp(r'^[0-9a-fA-F]{6}$').hasMatch(cleaned)) return null;
  return Color(0xff000000 | int.parse(cleaned, radix: 16));
}

class _AccentButton extends StatelessWidget {
  final AppearanceAccentPreset preset;
  final bool selected;
  final VoidCallback onPressed;
  const _AccentButton({
    required this.preset,
    required this.selected,
    required this.onPressed,
  });

  @override
  Widget build(BuildContext context) => OutlinedButton(
    key: ValueKey('accent-${preset.id}'),
    onPressed: onPressed,
    style: OutlinedButton.styleFrom(
      side: BorderSide(
        color: selected ? preset.color : Theme.of(context).colorScheme.outline,
      ),
      backgroundColor: selected ? preset.color.withValues(alpha: .14) : null,
    ),
    child: Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        CircleAvatar(radius: 7, backgroundColor: preset.color),
        const SizedBox(width: 7),
        Text(preset.name),
        if (selected) ...[
          const SizedBox(width: 5),
          const Icon(Icons.check, size: 16),
        ],
      ],
    ),
  );
}

class _WallpaperTile extends StatelessWidget {
  final AppearanceWallpaper wallpaper;
  final bool selected;
  final bool reduceMotion;
  final VoidCallback onTap;
  const _WallpaperTile({
    required this.wallpaper,
    required this.selected,
    required this.reduceMotion,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) => Semantics(
    button: true,
    selected: selected,
    label: wallpaper.name,
    child: Material(
      color: Colors.transparent,
      child: InkWell(
        key: ValueKey('wallpaper-${wallpaper.id}'),
        onTap: onTap,
        child: ClipRRect(
          borderRadius: BorderRadius.circular(10),
          child: Stack(
            fit: StackFit.expand,
            children: [
              AppearanceWallpaperPreview(
                wallpaperId: wallpaper.id,
                reduceMotion: reduceMotion,
              ),
              Align(
                alignment: Alignment.bottomLeft,
                child: Container(
                  width: double.infinity,
                  padding: const EdgeInsets.symmetric(
                    horizontal: 9,
                    vertical: 6,
                  ),
                  color: Colors.black54,
                  child: Text(
                    wallpaper.name,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
              ),
              if (selected)
                const Positioned(
                  top: 6,
                  right: 6,
                  child: Icon(Icons.check_circle, color: Colors.white),
                ),
            ],
          ),
        ),
      ),
    ),
  );
}

class AppearanceWallpaperPreview extends StatelessWidget {
  final String wallpaperId;
  final bool reduceMotion;
  const AppearanceWallpaperPreview({
    super.key,
    required this.wallpaperId,
    this.reduceMotion = false,
  });

  @override
  Widget build(BuildContext context) {
    if (wallpaperId == 'none') {
      return const ColoredBox(
        color: Color(0xff14161a),
        child: Center(
          child: Text('No wallpaper', style: TextStyle(color: Colors.white70)),
        ),
      );
    }
    final animated =
        appearanceWallpapers
            .where((w) => w.id == wallpaperId)
            .firstOrNull
            ?.animated ??
        false;
    final scene = _WallpaperArt(wallpaperId: wallpaperId);
    if (animated && !reduceMotion) {
      return ClipRect(
        child: TweenAnimationBuilder<double>(
          key: ValueKey('$wallpaperId-animation'),
          tween: Tween(begin: -0.035, end: 0.035),
          duration: Duration(
            seconds: wallpaperId == 'matrix-rain'
                ? 28
                : wallpaperId == 'neural-bloom'
                ? 36
                : 32,
          ),
          curve: Curves.easeInOut,
          builder: (context, amount, child) => Transform.translate(
            offset: Offset(amount * 100, -amount * 70),
            child: Transform.scale(scale: 1.1, child: child),
          ),
          child: KeyedSubtree(
            key: ValueKey('$wallpaperId-animation-art'),
            child: scene,
          ),
        ),
      );
    }
    return KeyedSubtree(
      key: ValueKey('$wallpaperId-still-preview'),
      child: scene,
    );
  }
}

class _WallpaperArt extends StatelessWidget {
  final String wallpaperId;
  const _WallpaperArt({required this.wallpaperId});

  @override
  Widget build(BuildContext context) => CustomPaint(
    painter: _WallpaperPainter(wallpaperId),
    child: wallpaperId == 'neural' || wallpaperId == 'neural-bloom'
        ? const Center(
            child: Icon(Icons.hub_outlined, size: 34, color: Colors.white38),
          )
        : wallpaperId == 'circuit'
        ? const Center(
            child: Icon(Icons.memory, size: 34, color: Colors.white38),
          )
        : wallpaperId == 'waves'
        ? const Center(
            child: Icon(Icons.waves, size: 34, color: Colors.white38),
          )
        : wallpaperId == 'constellation'
        ? const Center(
            child: Icon(Icons.auto_awesome, size: 34, color: Colors.white38),
          )
        : wallpaperId == 'tokens'
        ? const Center(child: Icon(Icons.code, size: 34, color: Colors.white38))
        : wallpaperId == 'matrix-rain'
        ? const Center(
            child: Text(
              '01 10 01 11',
              style: TextStyle(
                color: Color(0xff51d88a),
                fontFamily: 'monospace',
                fontSize: 11,
              ),
            ),
          )
        : wallpaperId == 'inference-grid'
        ? const Center(
            child: Icon(Icons.grid_4x4, size: 34, color: Colors.white38),
          )
        : const SizedBox.expand(),
  );
}

class _WallpaperPainter extends CustomPainter {
  final String id;
  const _WallpaperPainter(this.id);

  static const _backgrounds = <String, List<Color>>{
    'neural': [Color(0xff241945), Color(0xff060918)],
    'circuit': [Color(0xff06141c), Color(0xff0d2230)],
    'waves': [Color(0xff120c24), Color(0xff05040c)],
    'constellation': [Color(0xff16213e), Color(0xff05070f)],
    'tokens': [Color(0xff2b1610), Color(0xff0a0807)],
    'matrix-rain': [Color(0xff06140d), Color(0xff020604)],
    'neural-bloom': [Color(0xff241945), Color(0xff060918)],
    'inference-grid': [Color(0xff09151b), Color(0xff04080c)],
  };

  @override
  void paint(Canvas canvas, Size size) {
    final colors = _backgrounds[id] ?? _backgrounds['neural']!;
    final rect = Offset.zero & size;
    canvas.drawRect(
      rect,
      Paint()
        ..shader = LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: colors,
        ).createShader(rect),
    );
    final accent = switch (id) {
      'circuit' => const Color(0xff5ad1c8),
      'waves' => const Color(0xff7b5cff),
      'constellation' => const Color(0xffa9c7ff),
      'tokens' => const Color(0xffd97757),
      'matrix-rain' => const Color(0xff51d88a),
      'neural-bloom' => const Color(0xffbd78ff),
      'inference-grid' => const Color(0xff63d7f2),
      _ => const Color(0xfff0b45a),
    };
    final random = math.Random(id.hashCode & 0x7fffffff);
    if (id == 'circuit' || id == 'inference-grid') {
      final paint = Paint()
        ..color = accent.withValues(alpha: .28)
        ..strokeWidth = 1;
      const step = 24.0;
      for (double x = 0; x < size.width; x += step) {
        canvas.drawLine(Offset(x, 0), Offset(x, size.height), paint);
      }
      for (double y = 0; y < size.height; y += step) {
        canvas.drawLine(Offset(0, y), Offset(size.width, y), paint);
      }
    } else if (id == 'waves') {
      final paint = Paint()
        ..color = accent.withValues(alpha: .65)
        ..style = PaintingStyle.stroke
        ..strokeWidth = 1.2;
      for (int row = 0; row < 7; row++) {
        final path = Path();
        final base = size.height * (.42 + row * .075);
        path.moveTo(0, base);
        for (double x = 0; x <= size.width; x += 4) {
          path.lineTo(
            x,
            base +
                math.sin(x / size.width * math.pi * 2 + row * .55) *
                    size.height *
                    .07,
          );
        }
        canvas.drawPath(path, paint);
      }
    } else if (id == 'tokens' || id == 'matrix-rain') {
      final textPainter = TextPainter(textDirection: TextDirection.ltr);
      final chars = id == 'tokens'
          ? const ['+', 'π', '{', '}', '01']
          : const ['0', '1'];
      for (int i = 0; i < 60; i++) {
        final text = chars[random.nextInt(chars.length)];
        textPainter.text = TextSpan(
          text: text,
          style: TextStyle(
            color: accent.withValues(alpha: .22 + random.nextDouble() * .6),
            fontSize: 8 + random.nextDouble() * 5,
            fontFamily: 'monospace',
          ),
        );
        textPainter.layout();
        textPainter.paint(
          canvas,
          Offset(
            random.nextDouble() * size.width,
            random.nextDouble() * size.height,
          ),
        );
      }
    } else {
      final points = List.generate(
        24,
        (_) => Offset(
          random.nextDouble() * size.width,
          random.nextDouble() * size.height,
        ),
      );
      final linePaint = Paint()
        ..color = accent.withValues(alpha: id == 'neural-bloom' ? .24 : .32)
        ..strokeWidth = .7;
      for (int i = 0; i < points.length; i++) {
        for (int j = i + 1; j < points.length; j++) {
          if ((points[i] - points[j]).distance < size.width * .22) {
            canvas.drawLine(points[i], points[j], linePaint);
          }
        }
        canvas.drawCircle(
          points[i],
          id == 'neural-bloom' ? 2.2 : 1.5,
          Paint()..color = accent.withValues(alpha: .7),
        );
      }
      if (id == 'neural-bloom') {
        final center = Offset(size.width * .58, size.height * .52);
        final radius = size.shortestSide * .4;
        canvas.drawCircle(
          center,
          radius,
          Paint()
            ..shader = RadialGradient(
              colors: [
                accent.withValues(alpha: .32),
                accent.withValues(alpha: 0),
              ],
            ).createShader(Rect.fromCircle(center: center, radius: radius)),
        );
      }
    }
  }

  @override
  bool shouldRepaint(covariant _WallpaperPainter oldDelegate) =>
      oldDelegate.id != id;
}
