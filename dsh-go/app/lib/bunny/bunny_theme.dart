// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';

/// Minimal blue/neutral palette for Bunny Preview. Light and dark share the
/// same accent (#1E9BFF) and neutral surfaces inspired by the official desktop
/// chat, with no purple accents anywhere.
ThemeData bunnyTheme(ThemeData base) {
  final dark = base.brightness == Brightness.dark;
  const blue = Color(0xFF1E9BFF);
  final colors = ColorScheme.fromSeed(seedColor: blue, brightness: base.brightness).copyWith(
    primary: blue,
    onPrimary: Colors.white,
    primaryContainer: Color(dark ? 0xFF123B5E : 0xFFE6F4FF),
    onPrimaryContainer: Color(dark ? 0xFFD6ECFF : 0xFF0B4F88),
    secondary: blue,
    onSecondary: Colors.white,
    secondaryContainer: Color(dark ? 0xFF1F2D3A : 0xFFE8F3FC),
    onSecondaryContainer: Color(dark ? 0xFFDCEEFF : 0xFF174E7A),
    surface: Color(dark ? 0xFF0E0E10 : 0xFFFFFFFF),
    surfaceContainerLowest: Color(dark ? 0xFF0A0A0C : 0xFFFFFFFF),
    surfaceContainerLow: Color(dark ? 0xFF161618 : 0xFFFFFFFF),
    surfaceContainer: Color(dark ? 0xFF1C1C1E : 0xFFF2F2F5),
    surfaceContainerHigh: Color(dark ? 0xFF242426 : 0xFFEAEAEE),
    surfaceContainerHighest: Color(dark ? 0xFF2C2C2E : 0xFFE2E2E7),
    onSurface: Color(dark ? 0xFFF5F5F7 : 0xFF111113),
    onSurfaceVariant: Color(dark ? 0xFFA1A1A6 : 0xFF6B6B70),
    outline: Color(dark ? 0xFF3A3A3C : 0xFFC7C7CC),
    outlineVariant: Color(dark ? 0xFF2C2C2E : 0xFFE5E5EA),
    error: Color(dark ? 0xFFFF6B6B : 0xFFD92D20),
    surfaceTint: Colors.transparent,
  );
  final field = OutlineInputBorder(
    borderRadius: BorderRadius.circular(16),
    borderSide: BorderSide(color: colors.outlineVariant),
  );
  return base.copyWith(
    colorScheme: colors,
    scaffoldBackgroundColor: colors.surface,
    appBarTheme: base.appBarTheme.copyWith(
      backgroundColor: colors.surface,
      foregroundColor: colors.onSurface,
      centerTitle: true,
      titleTextStyle: base.textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700, color: colors.onSurface),
      elevation: 0,
      scrolledUnderElevation: 0,
      surfaceTintColor: Colors.transparent,
    ),
    cardTheme: base.cardTheme.copyWith(
      color: colors.surfaceContainerLow,
      elevation: 0,
      clipBehavior: Clip.antiAlias,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(20),
        side: BorderSide(color: colors.outlineVariant),
      ),
    ),
    bottomSheetTheme: base.bottomSheetTheme.copyWith(
      modalBackgroundColor: colors.surfaceContainerLow,
      showDragHandle: true,
      dragHandleColor: colors.outline,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(28))),
    ),
    inputDecorationTheme: base.inputDecorationTheme.copyWith(
      filled: true,
      fillColor: colors.surfaceContainerLow,
      border: field,
      enabledBorder: field,
      focusedBorder: field.copyWith(borderSide: BorderSide(color: colors.primary, width: 1.5)),
      helperMaxLines: 3,
      contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 16),
    ),
    iconButtonTheme: IconButtonThemeData(style: IconButton.styleFrom(minimumSize: const Size.square(44))),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        minimumSize: const Size(64, 44),
        padding: const EdgeInsets.symmetric(horizontal: 18),
        shape: const StadiumBorder(),
      ),
    ),
    switchTheme: const SwitchThemeData(),
    listTileTheme: base.listTileTheme.copyWith(
      iconColor: colors.onSurfaceVariant,
      selectedColor: colors.primary,
      selectedTileColor: Colors.transparent,
    ),
    dialogTheme: base.dialogTheme.copyWith(backgroundColor: colors.surfaceContainerLow, iconColor: colors.primary),
    chipTheme: base.chipTheme.copyWith(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 5),
      checkmarkColor: colors.primary,
      backgroundColor: colors.surfaceContainerLow,
      selectedColor: colors.primaryContainer,
      side: BorderSide(color: colors.outlineVariant),
      shape: const StadiumBorder(),
    ),
    dividerTheme: DividerThemeData(color: colors.outlineVariant, thickness: 1),
    textButtonTheme: TextButtonThemeData(style: TextButton.styleFrom(foregroundColor: colors.primary)),
    snackBarTheme: base.snackBarTheme.copyWith(
      backgroundColor: colors.onSurface,
      contentTextStyle: TextStyle(color: colors.surface),
    ),
  );
}

/// Preview scroll behavior: clamping physics with no stretching/glow
/// overscroll effect, so pulling past the end never deforms the page.
class BunnyNoStretchScrollBehavior extends MaterialScrollBehavior {
  const BunnyNoStretchScrollBehavior();

  @override
  ScrollPhysics getScrollPhysics(BuildContext context) =>
      const ClampingScrollPhysics(parent: AlwaysScrollableScrollPhysics());

  @override
  Widget buildOverscrollIndicator(BuildContext context, Widget child, ScrollableDetails details) => child;
}

const bunnyNoStretchScrollBehavior = BunnyNoStretchScrollBehavior();

/// Slides a pushed page in from the left edge (and back out to the left),
/// matching the folder button on the left of the Bunny app bar.
class BunnySlideRoute<T> extends PageRouteBuilder<T> {
  BunnySlideRoute({required WidgetBuilder builder, super.settings})
    : super(
        transitionDuration: const Duration(milliseconds: 240),
        reverseTransitionDuration: const Duration(milliseconds: 200),
        pageBuilder: (context, animation, secondaryAnimation) => builder(context),
        transitionsBuilder: (context, animation, secondaryAnimation, child) {
          final curved = CurvedAnimation(parent: animation, curve: Curves.easeOutCubic, reverseCurve: Curves.easeInCubic);
          return SlideTransition(
            position: Tween<Offset>(begin: const Offset(-1, 0), end: Offset.zero).animate(curved),
            child: child,
          );
        },
      );
}

/// Frosted glass material for Bunny's floating chrome (top bar, composer,
/// modal sheets and dialogs). Only a few small, static regions blur at once:
/// the blur is bounded to the clipped shape so it stays cheap on mobile GPUs,
/// and high-contrast mode skips the filter for an opaque fallback.
class BunnyGlassBackdrop extends StatelessWidget {
  const BunnyGlassBackdrop({super.key, required this.child, this.borderRadius, this.sigma = 18});

  final Widget child;
  final BorderRadius? borderRadius;
  final double sigma;

  @override
  Widget build(BuildContext context) {
    final highContrast = MediaQuery.maybeHighContrastOf(context) ?? false;
    Widget result = child;
    if (!highContrast) {
      result = BackdropFilter(
        filterConfig: ImageFilterConfig.blur(sigmaX: sigma, sigmaY: sigma, bounded: true),
        child: result,
      );
    }
    return borderRadius == null ? ClipRect(child: result) : ClipRRect(borderRadius: borderRadius!, child: result);
  }
}

/// Frosted glass that fades vertically: transparent at the bottom and blurred
/// toward the top. It uses a few non-overlapping horizontal blur bands that
/// share one [BackdropGroup], so the backdrop is captured once while the blur
/// strength ramps smoothly and the lower edge has no hard boundary.
class BunnyGradientGlassBackdrop extends StatelessWidget {
  const BunnyGradientGlassBackdrop({
    super.key,
    required this.child,
    this.sigma = 16,
    this.bands = defaultBands,
  });

  static const int defaultBands = 7;

  final Widget child;
  final double sigma;
  final int bands;

  @override
  Widget build(BuildContext context) {
    final highContrast = MediaQuery.maybeHighContrastOf(context) ?? false;
    final theme = Theme.of(context);
    final surface = theme.colorScheme.surfaceContainerLow;
    final dark = theme.brightness == Brightness.dark;
    final topAlpha = highContrast ? .96 : (dark ? .68 : .72);
    final midAlpha = highContrast ? .88 : (dark ? .32 : .36);
    final fill = LinearGradient(
      begin: Alignment.bottomCenter,
      end: Alignment.topCenter,
      colors: [
        surface.withValues(alpha: 0),
        surface.withValues(alpha: midAlpha),
        surface.withValues(alpha: topAlpha),
      ],
      stops: const [0, .42, 1],
    );
    final count = bands < 2 ? 2 : bands;
    return Stack(
      children: [
        Positioned.fill(
          child: IgnorePointer(
            child: ClipRect(
              child: highContrast
                  ? DecoratedBox(decoration: BoxDecoration(gradient: fill))
                  : BackdropGroup(
                      child: LayoutBuilder(
                        builder: (context, constraints) {
                          final height = constraints.maxHeight;
                          final bandHeight = height / count;
                          return Stack(
                            children: [
                              for (var i = 0; i < count - 1; i++)
                                Positioned(
                                  left: 0,
                                  right: 0,
                                  top: i * bandHeight,
                                  height: bandHeight,
                                  child: ClipRect(
                                    child: BackdropFilter.grouped(
                                      filterConfig: ImageFilterConfig.blur(
                                        sigmaX: sigma * (1 - i / (count - 1)),
                                        sigmaY: sigma * (1 - i / (count - 1)),
                                        bounded: true,
                                      ),
                                      child: const SizedBox.expand(),
                                    ),
                                  ),
                                ),
                              Positioned.fill(
                                child: DecoratedBox(decoration: BoxDecoration(gradient: fill)),
                              ),
                            ],
                          );
                        },
                      ),
                    ),
            ),
          ),
        ),
        child,
      ],
    );
  }
}

/// Translucent fill drawn over [BunnyGlassBackdrop]; falls back to an opaque
/// surface when the blur is off (high contrast).
Color bunnyGlassFill(BuildContext context, {double light = .72, double dark = .66}) {
  final theme = Theme.of(context);
  if (MediaQuery.maybeHighContrastOf(context) ?? false) return theme.colorScheme.surfaceContainerLow;
  return theme.colorScheme.surfaceContainerLow.withValues(alpha: theme.brightness == Brightness.dark ? dark : light);
}

Color bunnyGlassHairline(BuildContext context) {
  final theme = Theme.of(context);
  return theme.colorScheme.outlineVariant.withValues(alpha: theme.brightness == Brightness.dark ? .75 : .85);
}

/// A modal bottom sheet with frosted glass background and a drawn drag handle
/// (the stock handle sits outside a transparent sheet, so it is rendered here).
Future<T?> showBunnySheet<T>({
  required BuildContext context,
  required WidgetBuilder builder,
  bool isScrollControlled = false,
  bool useSafeArea = false,
}) {
  return showModalBottomSheet<T>(
    context: context,
    backgroundColor: Colors.transparent,
    elevation: 0,
    showDragHandle: false,
    isScrollControlled: isScrollControlled,
    useSafeArea: useSafeArea,
    builder: (sheetContext) => _BunnyGlassSheet(
      key: const Key('bunny.sheet.glass'),
      child: Builder(builder: builder),
    ),
  );
}

class _BunnyGlassSheet extends StatelessWidget {
  const _BunnyGlassSheet({super.key, required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    const radius = BorderRadius.vertical(top: Radius.circular(28));
    final colors = Theme.of(context).colorScheme;
    return BunnyGlassBackdrop(
      borderRadius: radius,
      sigma: 20,
      child: DecoratedBox(
        decoration: BoxDecoration(
          color: bunnyGlassFill(context, light: .84, dark: .78),
          borderRadius: radius,
          border: Border(top: BorderSide(color: bunnyGlassHairline(context), width: .5)),
        ),
        child: Material(
          type: MaterialType.transparency,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Padding(
                padding: const EdgeInsets.only(top: 10, bottom: 6),
                child: Container(
                  width: 36,
                  height: 4,
                  decoration: BoxDecoration(
                    color: colors.outline.withValues(alpha: .7),
                    borderRadius: BorderRadius.circular(2),
                  ),
                ),
              ),
              Flexible(child: child),
            ],
          ),
        ),
      ),
    );
  }
}

/// A dialog with the same frosted glass surface as sheets.
Future<T?> showBunnyDialog<T>({
  required BuildContext context,
  required WidgetBuilder builder,
  bool barrierDismissible = true,
}) {
  return showDialog<T>(
    context: context,
    barrierDismissible: barrierDismissible,
    builder: (dialogContext) => _BunnyGlassDialog(
      key: const Key('bunny.dialog.glass'),
      child: Builder(builder: builder),
    ),
  );
}

class _BunnyGlassDialog extends StatelessWidget {
  const _BunnyGlassDialog({super.key, required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    const radius = BorderRadius.all(Radius.circular(24));
    return Dialog(
      backgroundColor: Colors.transparent,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      insetPadding: const EdgeInsets.symmetric(horizontal: 28, vertical: 24),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 420),
        child: BunnyGlassBackdrop(
          borderRadius: radius,
          sigma: 20,
          child: DecoratedBox(
            decoration: BoxDecoration(
              color: bunnyGlassFill(context, light: .86, dark: .82),
              borderRadius: radius,
              border: Border.all(color: bunnyGlassHairline(context), width: .5),
            ),
            child: Material(
              type: MaterialType.transparency,
              child: Padding(padding: const EdgeInsets.fromLTRB(22, 20, 22, 14), child: child),
            ),
          ),
        ),
      ),
    );
  }
}
