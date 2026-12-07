package com.vexguard.app.vpn

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class VlessRuntimeConfigTest {
  private fun outbound() = JSONObject("""{
    "protocol":"vless","tag":"server-template",
    "settings":{"vnext":[{"address":"fixture.example","port":443,"users":[{"id":"synthetic-fixture-id","encryption":"none"}]}]},
    "streamSettings":{"network":"xhttp","security":"tls","tlsSettings":{"serverName":"fixture.example","alpn":["h2"]},
    "xhttpSettings":{"path":"/synthetic-path","mode":"stream-one","extra":{"xmux":{"maxConcurrency":8}}}}
  }""")
  private fun source(server: JSONObject = outbound()) = JSONObject().put("outbounds", JSONArray().put(server))
  // JSONObject.similar exists in the JVM parser but not Android's JSON API.
  // Compare nested values using only their shared API; preserve array order.
  private fun semantic(value: Any?): Any? = when (value) {
    is JSONObject -> value.keys().asSequence().associateWith { semantic(value.get(it)) }
    is JSONArray -> (0 until value.length()).map { semantic(value.get(it)) }
    JSONObject.NULL -> null
    else -> value
  }
  private fun reject(value: String, routing: String = "{\"mode\":\"full_tunnel\"}", capability: String? = null) {
    try {
      VlessRuntimeConfig.admit(value, routing, capability)
      fail("Unsupported input was admitted")
    } catch (failure: IllegalArgumentException) {
      assertEquals("VLESS configuration or routing policy is unsupported.", failure.message)
      assertNull(failure.cause)
    }
  }

  @Test fun grpcRealityRequiresExplicitCapabilityAndKeepsProtectedRoutes() {
    val capability = VlessRuntimeConfig.GRPC_REALITY_CAPABILITY
    val server = outbound()
    val stream = JSONObject("""{"network":"grpc","security":"reality","grpcSettings":{"serviceName":"fixture"},"realitySettings":{}}""")
    server.put("streamSettings", stream)
    val peer = server.getJSONObject("settings").getJSONArray("vnext").getJSONObject(0)
    reject(source(server).toString(), capability = capability)
    peer.put("address", "127.0.0.1")
    val config = source(server).toString()
    reject(config)
    reject(source().toString(), capability = capability)
    reject(config, "{\"mode\":\"all_except_ru\"}", capability)
    val admitted = VlessRuntimeConfig.admit(config, "", capability)
    val runtime = JSONObject(VlessRuntimeConfig.build(admitted, 44, 12345, "fixture-user", "fixture-password"))
    assertEquals("grpc", runtime.getJSONArray("outbounds").getJSONObject(0).getJSONObject("streamSettings").getString("network"))
    assertTrue(runtime.getJSONObject("dns").getBoolean("disableFallback"))
    assertEquals("blackhole", runtime.getJSONArray("outbounds").getJSONObject(2).getString("protocol"))
    stream.put("security", "tls")
    reject(source(server).toString(), capability = capability)
    stream.put("security", "reality").put("network", "xhttp")
    reject(source(server).toString(), capability = capability)
    stream.put("network", "grpc").put("sockopt", JSONObject().put("dialerProxy", "direct"))
    reject(source(server).toString(), capability = capability)
  }

  @Test fun xhttpTlsAndCredentialsRemainSemanticallyUnmodified() {
    val original = outbound()
    val admitted = VlessRuntimeConfig.admit(source(original).toString(), "{\"mode\":\"full_tunnel\"}")
    assertEquals(semantic(original.getJSONObject("settings")), semantic(admitted.getJSONObject("settings")))
    assertEquals(semantic(original.getJSONObject("streamSettings")), semantic(admitted.getJSONObject("streamSettings")))
  }

  @Test fun clientOwnsTunProtectedDnsAndEveryRouteWithoutFreedomFallback() {
    val admitted = VlessRuntimeConfig.admit(source().toString(), "")
    val config = JSONObject(VlessRuntimeConfig.build(admitted, 44, 12345, "fixture-user", "fixture-password"))
    assertEquals("44", config.getJSONObject("env").getString("xray.tun.fd"))
    assertEquals("UseIPv4", config.getJSONObject("dns").getString("queryStrategy"))
    assertTrue(config.getJSONObject("dns").getBoolean("disableFallback"))
    assertEquals("https://1.1.1.1/dns-query", config.getJSONObject("dns").getJSONArray("servers").getString(0))
    val outbounds = config.getJSONArray("outbounds")
    assertEquals(listOf("vless", "dns", "blackhole"), (0 until outbounds.length()).map { outbounds.getJSONObject(it).getString("protocol") })
    val dnsPolicy = outbounds.getJSONObject(1).getJSONObject("settings").getJSONArray("rules")
    assertEquals("hijack", dnsPolicy.getJSONObject(0).getString("action"))
    // Xray PortList rejects JSON arrays before its core can start.
    assertEquals("1,28", dnsPolicy.getJSONObject(0).getString("qType"))
    assertEquals("return", dnsPolicy.getJSONObject(1).getString("action"))
    assertEquals(5, dnsPolicy.getJSONObject(1).getInt("rCode"))
    val rules = config.getJSONObject("routing").getJSONArray("rules")
    assertEquals("vex-vless", rules.getJSONObject(0).getString("outboundTag"))
    assertEquals("vex-dns", rules.getJSONObject(1).getString("outboundTag"))
    assertEquals("udp", rules.getJSONObject(2).getString("network"))
    assertEquals("vex-block", rules.getJSONObject(2).getString("outboundTag"))
    val socks = config.getJSONArray("inbounds").getJSONObject(1)
    assertEquals("127.0.0.1", socks.getString("listen"))
    assertEquals("password", socks.getJSONObject("settings").getString("auth"))
    assertFalse(socks.getJSONObject("settings").getBoolean("udp"))
  }

  @Test fun serverListenersAndEnvironmentNeverGainAuthority() {
    val value = source().put("env", JSONObject().put("xray.tun.fd", "sensitive-value"))
      .put("inbounds", JSONArray().put(JSONObject().put("listen", "0.0.0.0")))
      .put("routing", JSONObject().put("domainStrategy", "IPOnDemand"))
    val admitted = VlessRuntimeConfig.admit(value.toString(), "")
    assertFalse(admitted.has("env"))
    assertFalse(admitted.has("inbounds"))
    assertFalse(admitted.has("routing"))
  }

  @Test fun unsafeTransportDirectDetoursAndUnsupportedRoutingAreRejectedBeforeActivation() {
    reject(source().put("outbounds", JSONArray().put(outbound()).put(JSONObject().put("protocol", "freedom"))).toString())
    reject(source(outbound().put("proxySettings", JSONObject().put("tag", "direct"))).toString())
    reject(source(outbound().apply { getJSONObject("streamSettings").put("security", "none") }).toString())
    reject(source(outbound().apply { getJSONObject("streamSettings").put("network", "httpupgrade") }).toString())
    reject(source(outbound().apply { getJSONObject("streamSettings").getJSONObject("tlsSettings").put("allowInsecure", true) }).toString())
    reject(source().toString(), "{\"mode\":\"all_except_ru\"}")
    reject("credential-bearing-invalid-json")
    reject("x".repeat(VlessRuntimeConfig.MAX_CONFIG_BYTES + 1))
  }
}
