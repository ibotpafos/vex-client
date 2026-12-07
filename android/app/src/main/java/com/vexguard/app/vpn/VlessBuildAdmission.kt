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

  fun admit(config: String, routing: String): JSONObject = VlessRuntimeConfig.admit(
    config, routing, if (realityLabEnabled) VlessRuntimeConfig.GRPC_REALITY_CAPABILITY else null,
  )
}
