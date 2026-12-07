package com.vexguard.app.vpn

import com.vexguard.app.BuildConfig
import org.json.JSONObject

internal object VlessBuildAdmission {
  val realityLabEnabled: Boolean
    get() = BuildConfig.DEBUG && BuildConfig.VEX_GRPC_REALITY_LAB && BuildConfig.APPLICATION_ID.endsWith(".debug")

  fun admit(config: String, routing: String): JSONObject = VlessRuntimeConfig.admit(
    config, routing, if (realityLabEnabled) VlessRuntimeConfig.GRPC_REALITY_CAPABILITY else null,
  )
}
