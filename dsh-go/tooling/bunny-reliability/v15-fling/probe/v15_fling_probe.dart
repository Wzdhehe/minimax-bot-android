// SPDX-License-Identifier: AGPL-3.0-only
// TEMP-COPY ONLY instrumentation. Never committed into product source.
// Injected by instrument.mjs into a disposable copy for proxy counters.
class V15Probe {
  static bool get enabled => true;

  static int mdInitCount = 0;
  static int mdDisposeCount = 0;
  static int mdHitCount = 0;
  static int mdPlainCount = 0;
  static int mdFullCount = 0;
  static int mdInvalidateDeps = 0;
  static int mdInvalidateContent = 0;
  static int mdInvalidateFiles = 0;
  static int previewHits = 0;
  static int previewMisses = 0;
  static int previewEvictions = 0;
  static int previewCount = 0;
  static int thumbHits = 0;
  static int thumbMisses = 0;
  static int thumbEvictions = 0;
  static int thumbOversizes = 0;
  static int thumbDecodeCalls = 0;
  static int thumbCount = 0;
  static int thumbBytes = 0;
  static int foldHits = 0;
  static int foldMisses = 0;
  static int foldLayouts = 0;
  static int foldEvictions = 0;
  static int foldCount = 0;
  static int anchorInitCount = 0;
  static int anchorDisposeCount = 0;
  static int arrivalInitCount = 0;
  static int arrivalDisposeCount = 0;
  static int thumbStateInitCount = 0;
  static int thumbStateDisposeCount = 0;
  static int cacheClearCount = 0;

  static void markdownInit() => mdInitCount++;
  static void markdownDispose() => mdDisposeCount++;
  static void markdownHit() => mdHitCount++;
  static void markdownPlain() => mdPlainCount++;
  static void markdownFull() => mdFullCount++;
  static void markdownInvalidate(String reason) {
    switch (reason) {
      case 'dependencies':
        mdInvalidateDeps++;
      case 'files':
        mdInvalidateFiles++;
      default:
        mdInvalidateContent++;
    }
  }

  static void previewHit() => previewHits++;
  static void previewMiss() => previewMisses++;
  static void previewEvict() => previewEvictions++;
  static void thumbHit() => thumbHits++;
  static void thumbMiss() => thumbMisses++;
  static void thumbEvict() => thumbEvictions++;
  static void thumbOversize() => thumbOversizes++;
  static void thumbDecode() => thumbDecodeCalls++;
  static void foldHit() => foldHits++;
  static void foldMiss() => foldMisses++;
  static void foldLayout() => foldLayouts++;
  static void foldEvict() => foldEvictions++;
  static void anchorInit() => anchorInitCount++;
  static void anchorDispose() => anchorDisposeCount++;
  static void arrivalInit() => arrivalInitCount++;
  static void arrivalDispose() => arrivalDisposeCount++;
  static void thumbStateInit() => thumbStateInitCount++;
  static void thumbStateDispose() => thumbStateDisposeCount++;
  static void cacheClear() => cacheClearCount++;

  static void sizes({int? preview, int? thumbCountValue, int? thumbBytesValue, int? fold}) {
    if (preview != null) previewCount = preview;
    if (thumbCountValue != null) thumbCount = thumbCountValue;
    if (thumbBytesValue != null) thumbBytes = thumbBytesValue;
    if (fold != null) foldCount = fold;
  }

  static void reset() {
    mdInitCount = 0;
    mdDisposeCount = 0;
    mdHitCount = 0;
    mdPlainCount = 0;
    mdFullCount = 0;
    mdInvalidateDeps = 0;
    mdInvalidateContent = 0;
    mdInvalidateFiles = 0;
    previewHits = 0;
    previewMisses = 0;
    previewEvictions = 0;
    previewCount = 0;
    thumbHits = 0;
    thumbMisses = 0;
    thumbEvictions = 0;
    thumbOversizes = 0;
    thumbDecodeCalls = 0;
    thumbCount = 0;
    thumbBytes = 0;
    foldHits = 0;
    foldMisses = 0;
    foldLayouts = 0;
    foldEvictions = 0;
    foldCount = 0;
    anchorInitCount = 0;
    anchorDisposeCount = 0;
    arrivalInitCount = 0;
    arrivalDisposeCount = 0;
    thumbStateInitCount = 0;
    thumbStateDisposeCount = 0;
    cacheClearCount = 0;
  }

  static Map<String, Object?> snapshot() => {
    'mdInit': mdInitCount,
    'mdDispose': mdDisposeCount,
    'mdActive': mdInitCount - mdDisposeCount,
    'mdHit': mdHitCount,
    'mdPlain': mdPlainCount,
    'mdFull': mdFullCount,
    'mdInvalidateDeps': mdInvalidateDeps,
    'mdInvalidateContent': mdInvalidateContent,
    'mdInvalidateFiles': mdInvalidateFiles,
    'previewHit': previewHits,
    'previewMiss': previewMisses,
    'previewEvict': previewEvictions,
    'previewCount': previewCount,
    'thumbHit': thumbHits,
    'thumbMiss': thumbMisses,
    'thumbEvict': thumbEvictions,
    'thumbOversize': thumbOversizes,
    'thumbDecodeCalls': thumbDecodeCalls,
    'thumbCount': thumbCount,
    'thumbBytes': thumbBytes,
    'foldHit': foldHits,
    'foldMiss': foldMisses,
    'foldLayout': foldLayouts,
    'foldEvict': foldEvictions,
    'foldCount': foldCount,
    'anchorInit': anchorInitCount,
    'anchorDispose': anchorDisposeCount,
    'anchorActive': anchorInitCount - anchorDisposeCount,
    'arrivalInit': arrivalInitCount,
    'arrivalDispose': arrivalDisposeCount,
    'arrivalActive': arrivalInitCount - arrivalDisposeCount,
    'thumbStateInit': thumbStateInitCount,
    'thumbStateDispose': thumbStateDisposeCount,
    'thumbStateActive': thumbStateInitCount - thumbStateDisposeCount,
    'cacheClear': cacheClearCount,
    'thumbBudgetOk': thumbBytes <= 512 * 1024 && thumbCount <= 32,
    'previewBudgetOk': previewCount <= 24,
    'foldBudgetOk': foldCount <= 128,
  };
}
