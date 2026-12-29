package com.momentum.mobile

import java.security.KeyStore
import java.security.MessageDigest
import java.security.cert.CertificateException
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager
import org.junit.Assert.assertThrows
import org.junit.Test

class RelayTrustTest {
    // Use a valid JVM certificate to exercise the real platform trust manager.
    private val leaf = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
        .apply { init(null as KeyStore?) }.trustManagers.filterIsInstance<X509TrustManager>()
        .single().acceptedIssuers.first { runCatching { it.checkValidity() }.isSuccess }
    private val pin = MessageDigest.getInstance("SHA-256").digest(leaf.encoded)

    @Test fun acceptsExactCertificate() {
        RelayTrust(pin).checkServerTrusted(arrayOf(leaf), leaf.publicKey.algorithm)
    }

    @Test fun rejectsDifferentPinEvenForSystemTrustedCertificate() {
        pin[0] = (pin[0].toInt() xor 1).toByte()
        assertThrows(CertificateException::class.java) {
            RelayTrust(pin).checkServerTrusted(arrayOf(leaf), leaf.publicKey.algorithm)
        }
    }

    @Test fun rejectsEmptyChainAndTruncatedPin() {
        assertThrows(CertificateException::class.java) {
            RelayTrust(pin).checkServerTrusted(emptyArray(), "RSA")
        }
        assertThrows(IllegalArgumentException::class.java) { RelayTrust(pin.copyOf(31)) }
    }
}
