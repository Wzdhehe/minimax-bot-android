// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.accounts

import org.json.JSONObject

internal interface Vault {
    fun read(): JSONObject?
    fun write(row: JSONObject?)
}
