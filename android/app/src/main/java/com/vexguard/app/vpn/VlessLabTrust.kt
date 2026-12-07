package com.vexguard.app.vpn

import java.io.ByteArrayInputStream
import java.security.KeyStore
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.TrustManagerFactory

/** A lab-only trust root held separately from Android's ordinary TLS trust. */
internal object VlessLabTrust {
  fun factory(derBase64: String): SSLSocketFactory {
    require(derBase64.length in 1..8192 && derBase64.matches(Regex("[A-Za-z0-9+/]+={0,2}")))
    val pem = "-----BEGIN CERTIFICATE-----\n" + derBase64.chunked(64).joinToString("\n") + "\n-----END CERTIFICATE-----\n"
    val certificate = ByteArrayInputStream(pem.toByteArray(Charsets.US_ASCII)).use {
      val parsed = CertificateFactory.getInstance("X.509").generateCertificate(it) as X509Certificate
      require(it.available() == 0)
      parsed
    }
    certificate.checkValidity()
    require(certificate.basicConstraints >= 0)
    val store = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
      load(null, null)
      setCertificateEntry("vex-lab", certificate)
    }
    val manager = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(store) }
    return SSLContext.getInstance("TLS").apply { init(null, manager.trustManagers, null) }.socketFactory
  }
}
