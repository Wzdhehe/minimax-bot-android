// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';

ThemeData bunnyTheme(ThemeData base) {
  final dark = base.brightness == Brightness.dark;
  final colors = ColorScheme.fromSeed(seedColor: const Color(0xff7453dc), brightness: base.brightness).copyWith(
    primary: Color(dark ? 0xffc6b6ff : 0xff6541cd),
    onPrimary: Color(dark ? 0xff291654 : 0xffffffff),
    primaryContainer: Color(dark ? 0xff403360 : 0xffeee8ff),
    onPrimaryContainer: Color(dark ? 0xfff2eaff : 0xff362262),
    onSurface: Color(dark ? 0xfff6f3ff : 0xff232035),
    onSurfaceVariant: Color(dark ? 0xffc1bbd0 : 0xff666178),
    surface: Color(dark ? 0xff14131c : 0xfffaf9fd),
    surfaceContainerLow: Color(dark ? 0xff211f2c : 0xffffffff),
    surfaceContainer: Color(dark ? 0xff2a2737 : 0xfff1eff8),
    outlineVariant: Color(dark ? 0xff3a3748 : 0xffe6e3ef),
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
        borderRadius: BorderRadius.circular(22),
        side: BorderSide(color: colors.outlineVariant),
      ),
    ),
    bottomSheetTheme: base.bottomSheetTheme.copyWith(
      modalBackgroundColor: colors.surfaceContainerLow,
      showDragHandle: true,
      dragHandleColor: colors.outlineVariant,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(30))),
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
