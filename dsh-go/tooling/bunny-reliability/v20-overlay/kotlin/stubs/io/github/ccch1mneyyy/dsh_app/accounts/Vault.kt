// SPDX-License-Identifier: AGPL-3.0-only
// Minimal compile stub for DuplexState.kt; harness never touches credentials.
package io.github.ccch1mneyyy.dsh_app.accounts

import org.json.JSONObject

class Vault {
    fun read(): JSONObject? = null
    fun write(row: JSONObject?) {}
}
