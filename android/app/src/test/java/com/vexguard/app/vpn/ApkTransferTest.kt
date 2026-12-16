package com.vexguard.app.vpn

import java.io.DataInputStream
import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.net.SocketException
import java.net.URL
import kotlin.concurrent.thread
import java.nio.file.Files
import java.security.MessageDigest
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import org.junit.Assert.*
import org.junit.Test

class ApkTransferTest {
  private fun apk(file: File, version: Int) {
    ZipOutputStream(file.outputStream()).use { zip ->
      // Eight reusable ZIP records separated by changed metadata.
      for (i in 0..16) {
        zip.putNextEntry(ZipEntry("entry$i").apply { time = 1700000000000 })
        val size = when {
          i == 1 -> 3000000
          i % 2 == 1 -> 200000
          i == 0 || i == 16 -> 300000
          else -> 1024
        }
        zip.write(kotlin.random.Random(if (i % 2 == 1) i else version).nextBytes(size))
        zip.closeEntry()
      }
    }
  }

  @Test fun transfer() {
    val dir = Files.createTempDirectory("apk-test").toFile()
    val server = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
    var worker: Thread? = null
    try {
      val old = File(dir, "old.apk")
      val target = File(dir, "target.apk")
      val output = File(dir, "download")
      val samples = System.getenv("VEX_APK_PAIR")?.split(File.pathSeparator)
      if (samples == null) {
        apk(old, 1)
        apk(target, 2)
      } else {
        File(samples.first()).copyTo(old)
        File(samples.last()).copyTo(target)
      }
      val sizeBytes = target.length().toInt()
      val digest = MessageDigest.getInstance("SHA-256")
      target.inputStream().use { input ->
        val buffer = ByteArray(8192)
        while (true) {
          val n = input.read(buffer)
          if (n < 0) break
          digest.update(buffer, 0, n)
        }
      }
      val hash = digest.digest().joinToString("") { "%02x".format(it) }
      val sent = java.util.concurrent.atomic.AtomicLong()
      val interruptedAt = java.util.concurrent.atomic.AtomicLong(-1)
      val mode = java.util.concurrent.atomic.AtomicReference("normal")
      fun serve(socket: java.net.Socket) {
        socket.use {
          it.soTimeout = 5000
          val headers = it.getInputStream().bufferedReader(Charsets.US_ASCII)
          val range = headers.lineSequence().takeWhile { line -> line.isNotEmpty() }
            .toList().firstOrNull { line -> line.startsWith("Range:", ignoreCase = true) }
            ?.substringAfter("bytes=")
          val partial = range != null && mode.get() != "full"
          val start = when {
            !partial -> 0
            range!!.startsWith("-") -> sizeBytes - range.drop(1).toInt()
            else -> range.substringBefore("-").toInt()
          }
          val end = if (partial && !range!!.startsWith("-")) range.substringAfter("-").toInt() else sizeBytes - 1
          // A real APK may start with a large reusable block. Interrupt a
          // downloaded range, never the suffix request or a locally copied byte.
          val bodyRange = partial && !range!!.startsWith("-")
          val interrupted = mode.get() == "interrupt" && bodyRange && end - start >= 65536
          val size = if (interrupted) 65536 else end - start + 1
          if (interrupted) interruptedAt.set(start.toLong() + size)
          val response = it.getOutputStream()
          val status = if (partial) "206 Partial Content" else "200 OK"
          response.write(buildString {
            append("HTTP/1.1 $status\r\nConnection: close\r\n")
            if (partial) append("Content-Range: bytes $start-$end/$sizeBytes\r\n")
            append("Content-Length: ${end - start + 1}\r\n\r\n")
          }.toByteArray(Charsets.US_ASCII))
          sent.addAndGet(size.toLong())
          target.inputStream().use { input ->
            input.channel.position(start.toLong())
            val buffer = ByteArray(32768)
            var left = size
            while (left > 0) {
              val n = input.read(buffer, 0, minOf(left, buffer.size))
              check(n > 0)
              if (mode.get() == "corrupt" && bodyRange && left == size) {
                buffer[0] = (buffer[0].toInt() xor 1).toByte()
              }
              response.write(buffer, 0, n)
              left -= n
            }
          }
        }
      }
      worker = thread(isDaemon = true, name = "apk-loopback") {
        try {
          while (!server.isClosed) serve(server.accept())
        } catch (e: SocketException) {
          if (!server.isClosed) throw e
        }
      }
      val url = URL("http://127.0.0.1:${server.localPort}/")
      fun download() {
        val progress = mutableListOf<Pair<Long, Long>>()
        ApkTransfer.download(url, old, output, hash) { done, total -> progress.add(done to total) }
        assertEquals(sizeBytes.toLong() to sizeBytes.toLong(), progress.last())
        assertTrue(progress.all { (done, total) -> done in 0..total })
        assertEquals(target.length(), output.length())
        target.inputStream().use { source ->
          DataInputStream(output.inputStream()).use { actual ->
            val expectedBytes = ByteArray(65536)
            val actualBytes = ByteArray(65536)
            while (true) {
              val n = source.read(expectedBytes)
              if (n < 0) break
              actual.readFully(actualBytes, 0, n)
              assertTrue(expectedBytes.contentEquals(actualBytes))
            }
          }
        }
      }
      download()
      val deltaBytes = sent.get()
      println("Range bytes=$deltaBytes full=$sizeBytes")
      assertTrue(deltaBytes < sizeBytes * 0.8)
      if (samples == null) assertTrue("Unchanged records were fetched: $deltaBytes", deltaBytes < 650000)
      sent.set(0)
      download()
      assertEquals(0L, sent.get())
      output.delete()
      val part = File(dir, "download.$hash.part")
      sent.set(0)
      mode.set("interrupt")
      assertThrows(java.io.IOException::class.java) { ApkTransfer.download(url, old, output, hash) }
      assertFalse(output.exists())
      assertTrue(interruptedAt.get() >= 65536L)
      assertEquals(interruptedAt.get(), part.length())
      val previouslyDownloaded = sent.get() - 256 * 1024L
      assertTrue(previouslyDownloaded >= 65536L)
      mode.set("normal")
      sent.set(0)
      download()
      assertEquals(deltaBytes - previouslyDownloaded, sent.get())
      assertFalse(part.exists())
      output.delete()
      sent.set(0)
      mode.set("corrupt")
      download()
      assertEquals(deltaBytes + sizeBytes, sent.get())
      output.delete()
      mode.set("full")
      download()
      output.delete()
      assertThrows(Exception::class.java) { ApkTransfer.download(url, old, output, "0".repeat(64)) }
      assertFalse(output.exists())
    } finally {
      server.close()
      worker?.join(5000)
      dir.deleteRecursively()
    }
  }
}
