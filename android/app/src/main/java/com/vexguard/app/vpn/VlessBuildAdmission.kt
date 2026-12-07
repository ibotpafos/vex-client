package com.vexguard.app.vpn

import com.vexguard.app.BuildConfig
import org.json.JSONObject

internal object VlessBuildAdmission {
  val realityLabEnabled: Boolean
    get() = BuildConfig.DEBUG && BuildConfig.VEX_GRPC_REALITY_LAB && BuildConfig.APPLICATION_ID.endsWith(".debug")

  private val labTLS by lazy { VlessLabTrust.factory(BuildConfig.VEX_GRPC_REALITY_LAB_CA) }

  fun verify(port: Int, user: String, password: String, socketChanged: (java.net.Socket?) -> Unit): Boolean =
    if (realityLabEnabled) VlessHttpsProbe.verify(port, user, password, VlessHttpsProbe.labTarget, labTLS, socketChanged)
    else VlessHttpsProbe.verify(port, user, password, socketChanged = socketChanged)

  fun labDeadline(routing: String, now: Long = System.currentTimeMillis()): Long? {
    if (!realityLabEnabled) return null
    val value = JSONObject(routing).opt("labExpiresAtEpochMillis")
    require(value is Number)
    val deadline = value.toLong()
    require(value.toDouble() == deadline.toDouble() && deadline > now && deadline <= now + 30_000)
    return deadline
  }

  fun admit(config: String, routing: String): JSONObject {
    labDeadline(routing)
    return VlessRuntimeConfig.admit(config, routing, if (realityLabEnabled) VlessRuntimeConfig.GRPC_REALITY_CAPABILITY else null)
  }
}
