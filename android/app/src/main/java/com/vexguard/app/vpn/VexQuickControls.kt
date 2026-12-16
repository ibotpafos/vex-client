package com.vexguard.app.vpn

import android.app.Activity
import android.app.KeyguardManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.VpnService
import android.os.Build
import android.os.Bundle
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import android.widget.RemoteViews
import com.vexguard.app.MainActivity
import com.vexguard.app.R
import java.lang.ref.WeakReference

// No profile, token or pending disconnect survives the current React session.
internal object VexQuickControls {
  private var owner = WeakReference<VexVpnModule>(null)
  var listeningTile = WeakReference<VexTileService>(null)
  var action = "open"
    private set

  fun publish(context: Context, module: VexVpnModule, next: String) {
    if (owner.get() === module && next == action) return
    owner = WeakReference(module)
    action = next
    refresh(context)
  }

  fun detach(context: Context, module: VexVpnModule) {
    if (owner.get() !== module) return
    owner.clear()
    action = "open"
    refresh(context)
  }

  private fun refresh(context: Context) {
    VexWidget.render(context, AppWidgetManager.getInstance(context))
    listeningTile.get()?.render()
  }

  fun label() = when (action) {
    "connect" -> R.string.vex_control_start
    "disconnect" -> R.string.vex_control_stop
    else -> R.string.vex_control_open
  }

  fun dispatch(context: Context, requested: String?): Boolean {
    if (requested != action || action == "open" || context.getSystemService(KeyguardManager::class.java).isKeyguardLocked) return false
    val current = owner.get() ?: return false
    if (action == "connect" && VpnService.prepare(context) != null) return false
    return current.sendQuickAction(action)
  }

  fun openApp(context: Context) = Intent(context, MainActivity::class.java)
    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
}

class VexTileService : TileService() {
  private var displayedAction = "open"

  override fun onStartListening() {
    super.onStartListening()
    VexQuickControls.listeningTile = WeakReference(this)
    render()
  }

  override fun onStopListening() {
    if (VexQuickControls.listeningTile.get() === this) VexQuickControls.listeningTile.clear()
    super.onStopListening()
  }

  internal fun render() {
    val tile = qsTile ?: return
    displayedAction = VexQuickControls.action
    tile.state = if (displayedAction == "disconnect") Tile.STATE_ACTIVE else Tile.STATE_INACTIVE
    tile.label = getString(R.string.app_name)
    tile.contentDescription = "${tile.label} · ${getString(VexQuickControls.label())}"
    if (Build.VERSION.SDK_INT >= 29) tile.subtitle = getString(VexQuickControls.label())
    tile.updateTile()
  }

  @Suppress("DEPRECATION")
  override fun onClick() {
    super.onClick()
    val requested = displayedAction
    val run = Runnable {
      if (!VexQuickControls.dispatch(this, requested)) {
        val intent = VexQuickControls.openApp(this)
        if (Build.VERSION.SDK_INT >= 34) {
          startActivityAndCollapse(PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_IMMUTABLE))
        } else startActivityAndCollapse(intent)
      }
    }
    if (isLocked) unlockAndRun(run) else run.run()
  }
}

class VexWidget : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) = render(context, manager)

  companion object {
    fun render(context: Context, manager: AppWidgetManager) {
      val ids = manager.getAppWidgetIds(ComponentName(context, VexWidget::class.java))
      if (ids.isEmpty()) return
      val intent = Intent(context, VexWidgetAction::class.java).setAction(VexQuickControls.action)
      val click = PendingIntent.getActivity(context, 1, intent, PendingIntent.FLAG_IMMUTABLE)
      val views = RemoteViews(context.packageName, R.layout.vex_widget)
      views.setTextViewText(R.id.vex_action, context.getString(VexQuickControls.label()))
      views.setOnClickPendingIntent(R.id.vex_control, click)
      manager.updateAppWidget(ids, views)
    }
  }
}

class VexWidgetAction : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (savedInstanceState == null && !VexQuickControls.dispatch(this, intent.action)) {
      startActivity(VexQuickControls.openApp(this))
    }
    finish()
  }
}
