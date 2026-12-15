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
