// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

/** Installed by the Android policy owner. No launch intent or permission is
 * accepted from Dart. Session lookup must also verify account and profile.
 * Recheck the destination at dispatch, retire old grants, update foreground
 * ownership and rotate targetId/page before reporting success on main.
 * A blocked window must synchronously revoke streaming and outstanding work.
 */
internal interface SkyAppPolicy {
    fun session(id: String): SkydiveBridge.Session?
    fun allowed(id: String, app: String): Boolean
    fun switchApp(id: String, sourceId: String, destination: String, deadline: Long,
                  current: () -> Boolean, complete: (Boolean) -> Unit)
}

internal object SkyNavigation {
    @Volatile var policy: SkyAppPolicy? = null

    fun permits(p: SkyAppPolicy, s: SkydiveBridge.Session, app: String) =
        policy === p && p.session(s.id) === s && !s.dead &&
            app.length <= 120 && app.matches(Regex("[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z0-9_]+)+")) &&
            p.allowed(s.id, app)

    fun safe(s: SkydiveBridge.Session, p: SkyAppPolicy?) =
        policy === p && (p == null || permits(p,s,s.target)) && s.valid() && s.service.safeForResume(s.target)
}
