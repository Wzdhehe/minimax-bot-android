package io.github.ccch1mneyyy.dsh_app

import android.app.Activity

class MainActivity : Activity() {
    companion object {
        @Volatile var inForeground: Boolean = false
    }
}
