package com.vexguard.app.vpn

import android.content.pm.PackageInstaller
import org.junit.Assert.assertEquals
import org.junit.Test

class VexUpdateInstallReceiverTest {
  @Test
  fun classifiesPackageInstallerStatuses() {
    assertEquals(
      UpdateInstallOutcome.PROMPT_USER,
      classifyPackageInstallerStatus(PackageInstaller.STATUS_PENDING_USER_ACTION),
    )
    assertEquals(
      UpdateInstallOutcome.SUCCEEDED,
      classifyPackageInstallerStatus(PackageInstaller.STATUS_SUCCESS),
    )
    assertEquals(
      UpdateInstallOutcome.ABORTED,
      classifyPackageInstallerStatus(PackageInstaller.STATUS_FAILURE_ABORTED),
    )
    assertEquals(
      UpdateInstallOutcome.FAILED,
      classifyPackageInstallerStatus(PackageInstaller.STATUS_FAILURE_CONFLICT),
    )
  }
}
