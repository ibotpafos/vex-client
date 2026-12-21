package com.vexguard.app.vpn

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import android.util.Log
import java.io.File

internal enum class UpdateInstallOutcome {
  PROMPT_USER,
  SUCCEEDED,
  ABORTED,
  FAILED,
}

internal fun classifyPackageInstallerStatus(status: Int): UpdateInstallOutcome = when (status) {
  PackageInstaller.STATUS_PENDING_USER_ACTION -> UpdateInstallOutcome.PROMPT_USER
  PackageInstaller.STATUS_SUCCESS -> UpdateInstallOutcome.SUCCEEDED
  PackageInstaller.STATUS_FAILURE_ABORTED -> UpdateInstallOutcome.ABORTED
  else -> UpdateInstallOutcome.FAILED
}

class VexUpdateInstallReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
    val message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)
    when (classifyPackageInstallerStatus(status)) {
      UpdateInstallOutcome.PROMPT_USER -> {
        val confirmIntent = extractConfirmIntent(intent)
        if (confirmIntent == null) {
          Log.w(TAG, "PackageInstaller requested user action without confirmation intent.")
          return
        }
        confirmIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
          context.startActivity(confirmIntent)
        } catch (error: Throwable) {
          Log.e(TAG, "Failed to launch PackageInstaller confirmation activity: ${error.message}", error)
        }
      }
      UpdateInstallOutcome.SUCCEEDED -> {
        cleanupStagedApk(intent.getStringExtra(EXTRA_APK_PATH))
        Log.i(TAG, "Android APK update installed via PackageInstaller session.")
      }
      UpdateInstallOutcome.ABORTED -> {
        Log.i(TAG, "Android APK update cancelled by user.")
      }
      UpdateInstallOutcome.FAILED -> {
        Log.w(TAG, "Android APK update failed (status=$status, message=${message ?: "unknown"}).")
      }
    }
  }

  private fun extractConfirmIntent(intent: Intent): Intent? {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
    } else {
      @Suppress("DEPRECATION")
      intent.getParcelableExtra(Intent.EXTRA_INTENT)
    }
  }

  private fun cleanupStagedApk(path: String?) {
    if (path.isNullOrBlank()) return
    try {
      val file = File(path)
      if (file.exists()) {
        file.delete()
      }
      val sidecar = File("$path.sha256")
      if (sidecar.exists()) {
        sidecar.delete()
      }
    } catch (_: Throwable) {
      // Best-effort cleanup of cached update file after install.
    }
  }

  companion object {
    const val EXTRA_APK_PATH = "com.vexguard.app.vpn.EXTRA_UPDATE_APK_PATH"
    private const val TAG = "VexUpdateInstaller"
  }
}
