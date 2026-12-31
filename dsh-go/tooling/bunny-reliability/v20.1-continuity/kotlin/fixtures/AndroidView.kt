@file:Suppress("PackageDirectoryMismatch")
// SPDX-License-Identifier: AGPL-3.0-only
// Minimal host shadow of android.view.WindowManager used only by DuplexLink's
// synthetic screen envelope. Not an Android implementation.
package android.view

class Display { val rotation: Int = 0 }

class WindowManager {
    val defaultDisplay: Display = Display()
}
