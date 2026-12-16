package com.vexguard.app.vpn

import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest

/** Reuse unchanged ZIP records. Only the release SHA-256 authorizes the resulting bytes. */
internal object ApkTransfer {
  private const val TAIL = 256 * 1024
  private const val MAX = 256L * 1024 * 1024
  private val contentRange = Regex("bytes ([0-9]+)-([0-9]+)/([0-9]+)")
  private data class Entry(val name: String, val crc: Int, val offset: Int)
  private data class Block(val start: Int, val source: Int, var length: Int)

  // Unsupported ZIP layouts (ZIP64, large directories, comments) use the ordinary download.
  private fun entries(tail: ByteArray, size: Int): List<Entry> {
    val b = ByteBuffer.wrap(tail).order(ByteOrder.LITTLE_ENDIAN)
    val end = tail.size - 22
    require(b.getInt(end) == 0x06054b50)
    val count = b.getShort(end + 10).toInt() and 65535
    require(count in 2..4096)
    b.position(b.getInt(end + 16) - (size - TAIL))
    return List(count) {
      val p = b.position()
      require(b.int == 0x02014b50)
      fun length(at: Int) = b.getShort(p + at).toInt() and 65535
      val name = String(tail, p + 46, length(28), Charsets.UTF_8)
      val offset = b.getInt(p + 42)
      require(offset in 0 until size)
      b.position(p + 46 + length(28) + length(30) + length(32))
      Entry(name, b.getInt(p + 16), offset)
    }.sortedBy { it.offset }
  }

  private fun blocks(base: RandomAccessFile, target: ByteArray, size: Int): List<Block> {
    require(base.length() in TAIL.toLong()..MAX)
    val old = ByteArray(TAIL)
    base.seek(base.length() - TAIL)
    base.readFully(old)
    val index = entries(old, base.length().toInt()).zipWithNext().associateBy { it.first.name }
    val result = mutableListOf<Block>()
    // Leave the final record and APK signing block to the server.
    for ((entry, next) in entries(target, size).zipWithNext()) {
      val (from, after) = index[entry.name] ?: continue
      val n = next.offset - entry.offset
      if (n <= 0 || from.crc != entry.crc || after.offset - from.offset != n) continue
      val last = result.lastOrNull()
      if (last != null && last.start + last.length == entry.offset && last.source + last.length == from.offset) {
        last.length += n
      } else result.add(Block(entry.offset, from.offset, n))
    }
    // Rank only bytes before the suffix already in memory. Bound the number
    // of gaps so fragmented APKs don't turn into thousands of HTTP requests.
    for (block in result) block.length = minOf(block.length, size - TAIL - block.start)
    return result.filter { it.length >= 128 * 1024 }
      .sortedByDescending { it.length }.take(12).sortedBy { it.start }
  }

  private fun request(url: URL, range: String?, read: (HttpURLConnection) -> Unit) {
    val connection = url.openConnection() as HttpURLConnection
    try {
      connection.connectTimeout = 30_000
      connection.readTimeout = 60_000
      connection.setRequestProperty("Accept-Encoding", "identity")
      if (range != null) connection.setRequestProperty("Range", "bytes=$range")
      read(connection)
    } finally {
      connection.disconnect()
    }
  }

  private fun copy(input: InputStream, output: OutputStream, limit: Long, progress: (Long) -> Unit): Long {
    val buffer = ByteArray(65536)
    var count = 0L
    while (true) {
      val n = input.read(buffer)
      if (n < 0) return count
      count += n
      if (count > limit) throw IOException("APK response exceeds limit")
      output.write(buffer, 0, n)
      progress(count)
    }
  }

  private fun assemble(url: URL, installed: File, part: File, tail: ByteArray, size: Int, progress: (Long) -> Unit) {
    RandomAccessFile(installed, "r").use { base ->
      val plan = blocks(base, tail, size)
      require(plan.sumOf { it.length } > size / 4)
      val end = size - TAIL
      var cursor = part.length().toInt()
      require(cursor in 0..end)
      checkSpace(part, size.toLong())
      java.io.FileOutputStream(part, true).use { out ->
        fun fetch(to: Int) {
          if (cursor >= to) return
          val range = "$cursor-${to - 1}"
          request(url, range) { c ->
            require(c.responseCode == 206 && c.getHeaderField("Content-Range") == "bytes $range/$size")
            val length = (to - cursor).toLong()
            val copied = c.inputStream.use { input -> copy(input, out, length) { progress(cursor + it) } }
            if (copied != length) throw IOException("Incomplete APK range")
          }
          cursor = to
        }
        val buffer = ByteArray(65536)
        for (block in plan) {
          fetch(block.start)
          val until = minOf(end, block.start + block.length)
          if (cursor >= until) continue
          base.seek((block.source + cursor - block.start).toLong())
          while (cursor < until) {
            val n = minOf(until - cursor, buffer.size)
            base.readFully(buffer, 0, n)
            out.write(buffer, 0, n)
            cursor += n
            progress(cursor.toLong())
          }
        }
        fetch(end)
        out.write(tail)
      }
    }
  }

  private fun checkSpace(part: File, size: Long) {
    if (size > MAX) throw IOException("APK response exceeds limit")
    if (part.parentFile!!.usableSpace < size - part.length()) {
      throw IOException("Недостаточно места для обновления VEX.")
    }
  }

  fun sha256(file: File): String {
    val digest = MessageDigest.getInstance("SHA-256")
    file.inputStream().use { input ->
      val buffer = ByteArray(65536)
      while (true) {
        val n = input.read(buffer)
        if (n < 0) break
        digest.update(buffer, 0, n)
      }
    }
    return digest.digest().joinToString("") { "%02x".format(it) }
  }

  @Synchronized fun download(
    url: URL, installed: File, output: File, expected: String,
    progress: (Long, Long) -> Unit = { _, _ -> },
  ): String {
    require(expected.matches(Regex("[a-fA-F0-9]{64}")))
    val part = File(output.parentFile, "${output.name}.$expected.part")
    output.parentFile!!.listFiles()?.filter {
      it.name.startsWith(output.name + ".") && it.name.endsWith(".part") && it != part
    }?.forEach { it.delete() }
    if (output.isFile && expected.equals(sha256(output), true)) {
      progress(output.length(), output.length())
      return expected.lowercase()
    }
    var lastPercent = -1L
    fun report(done: Long, total: Long) {
      if (total <= 0 || done > total) return
      val percent = done * 100 / total
      if (percent != lastPercent) {
        lastPercent = percent
        progress(done, total)
      }
    }
    fun publish(): Boolean {
      if (!expected.equals(sha256(part), true)) {
        part.delete()
        return false
      }
      if (!part.renameTo(output)) throw IOException("Cannot publish verified APK")
      return true
    }
    fun full(c: HttpURLConnection) {
      require(c.responseCode == 200)
      val length = c.contentLengthLong
      checkSpace(part, length)
      val copied = part.outputStream().use { out ->
        c.inputStream.use { input -> copy(input, out, MAX) { report(it, length) } }
      }
      if (length >= 0 && copied != length) throw IOException("Incomplete APK ($copied/$length)")
      report(copied, copied)
      if (!publish()) throw IOException("Downloaded APK checksum mismatch.")
    }
    var complete = false
    var size = 0
    val tail = ByteArray(TAIL)
    request(url, "-$TAIL") { c ->
      if (c.responseCode == 200) {
        full(c)
        complete = true
      } else if (c.responseCode == 206) {
        val fields = contentRange.matchEntire(c.getHeaderField("Content-Range").orEmpty())?.groupValues
        val total = fields?.get(3)?.toIntOrNull() ?: return@request
        if (total.toLong() !in (TAIL + 1L)..MAX || fields[1] != (total - TAIL).toString() ||
          fields[2] != (total - 1).toString()) return@request
        java.io.DataInputStream(c.inputStream).use { it.readFully(tail) }
        size = total
      }
    }
    if (!complete && size > 0) {
      try {
        assemble(url, installed, part, tail, size) { report(it, size.toLong()) }
        report(size.toLong(), size.toLong())
        complete = publish()
      } catch (_: IllegalArgumentException) {
        part.delete()
      } catch (_: IndexOutOfBoundsException) {
        part.delete()
      }
    }
    if (!complete) request(url, null, ::full)
    return expected.lowercase()
  }
}
