package com.vexguard.app.vpn

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.VpnService
import android.os.Build
import android.os.SystemClock
import android.os.ParcelFileDescriptor
import android.system.Os
import android.system.OsConstants.AF_INET
import android.system.OsConstants.IPPROTO_ICMP
import android.system.OsConstants.SOCK_DGRAM
import android.system.OsConstants.SOL_SOCKET
import android.system.OsConstants.SO_RCVTIMEO
import android.system.StructTimeval
import android.util.Log
import java.io.FileDescriptor
import java.net.Inet4Address
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.amnezia.awg.backend.GoBackend
import org.amnezia.awg.backend.Tunnel
import org.amnezia.awg.config.Config

class WireGuardController(context: Context) {
  private val appContext = context.applicationContext
  private val backend = GoBackend(appContext)
  private val tunnel = VexTunnel()
  private val tunnelMutex = Mutex()
  private val recoveryScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  private val connectivityManager = appContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
  private val availableUnderlyingNetworks = linkedSetOf<Network>()
  private val underlyingNetworkCapabilities = linkedMapOf<Network, NetworkCapabilities>()
  @Volatile private var transitionState: String? = null
  private val networkRecoveryWindow = VpnNetworkRecoveryWindow(
    VpnNetworkRecoveryTiming.MAX_PENDING_MS,
    SystemClock::elapsedRealtime,
    { Log.e(TAG, "VPN network recovery exceeded its existing operation budgets; resuming the control watchdog") },
  )
  private var antiLeakArmed = false
  private var lastRoutedApplications: List<String> = emptyList()
  private var lastConfigText: String? = null
  private var lastRoutingParameters: String? = null
  private var activePeerIdentity: Map<String, String> = emptyMap()
  private val dataPlaneVerification = VpnDataPlaneVerification()
  private val routingPolicyStore = NativeRoutingPolicyStore(appContext)
  @Volatile private var routingNetworkGeneration = 1L
  private var nextRoutingCacheCheck = 0L

  fun hasProtectedRoutingCapture(): Boolean = antiLeakArmed && backend.hasRoutingCapture()

  private fun verifyActivePeer(config: Config): List<String> {
    val expected = config.peers.map { it.publicKey.toBase64() }
    val active = backend.getStatistics(tunnel).peers().map { it.toBase64() }
    check(vpnPeerKeysMatch(expected, active)) { "Active VPN peer differs from the admitted profile." }
    return active
  }

  private fun admitActivePeer(config: Config) {
    val active = verifyActivePeer(config)
    dataPlaneVerification.clear()
    activePeerIdentity = mapOf(
      "generation" to UUID.randomUUID().toString(),
      "peerSha256" to vpnIdentityFingerprint(active.sorted().joinToString("\n")),
      "endpointSha256" to vpnIdentityFingerprint(config.peers.joinToString("\n") { it.endpoint.map { endpoint -> endpoint.toString() }.orElse("") }),
    )
    Log.i(TAG, "vpn_peer_admitted generation=${activePeerIdentity["generation"]} peerSha256=${activePeerIdentity["peerSha256"]} endpointSha256=${activePeerIdentity["endpointSha256"]}")
  }

  suspend fun peerIdentity(): Map<String, String> = tunnelMutex.withLock {
    if (backend.getState(tunnel) == Tunnel.State.UP) activePeerIdentity else emptyMap()
  }

  private fun configureRouting(parameters: String?, antiLeak: Boolean) {
    val protector = if (parameters == null) null else org.amnezia.awg.GoBackend.SocketProtector { fd, generation, _ ->
      if (generation != routingNetworkGeneration) false else runCatching {
        val network = selectedUnderlyingNetworkSnapshot() ?: return@runCatching false
        val capabilities = connectivityManager.getNetworkCapabilities(network) ?: return@runCatching false
        if (capabilities.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) return@runCatching false
        // Borrow the FD. Closing this duplicate never closes Go's live socket.
        ParcelFileDescriptor.fromFd(fd).use { network.bindSocket(it.fileDescriptor) }
        generation == routingNetworkGeneration
      }.getOrDefault(false)
    }
    backend.setRoutingParameters(parameters, protector, routingNetworkGeneration, antiLeak)
  }
  private var selectedUnderlyingNetwork: Network? = null
  private var diagnosticNetworkGeneration = UUID.randomUUID().toString()
  private var diagnosticObservedNetwork: Network? = null

  fun networkObservation(): Map<String, String> = synchronized(availableUnderlyingNetworks) {
    val network = selectedUnderlyingNetworkSnapshot()
    // Invalidate even when a read sees a handoff before the callback arrives.
    if (network != diagnosticObservedNetwork) {
      diagnosticObservedNetwork = network
      diagnosticNetworkGeneration = UUID.randomUUID().toString()
    }
    val capabilities = network?.let { connectivityManager.getNetworkCapabilities(it) }
    val networkClass = when {
      capabilities?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true -> "wifi"
      capabilities?.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) == true -> "ethernet"
      capabilities?.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) == true -> "cellular"
      else -> "unknown"
    }
    mapOf("networkClass" to networkClass, "generation" to if (network == null) "" else diagnosticNetworkGeneration)
  }
  private val networkTransitionTracker = UnderlyingNetworkTransitionTracker<Network>()
  private val networkRecoveryRequests = Channel<Pair<Network, Network>>(Channel.CONFLATED)

  init {
    recoveryScope.launch {
      for ((previous, selected) in networkRecoveryRequests) {
        recoverTunnelAfterNetworkChange(previous, selected)
      }
    }
    recoveryScope.launch {
      // StateFlow replays its current state: do not drop the first value, which
      // may already be DOWN after a fast loss before this collector starts.
      tunnel.state.collect { state ->
        if (state == Tunnel.State.DOWN) protectAfterNativeTunnelLoss()
      }
    }
    registerUnderlyingNetworkCallback()
  }

  private suspend fun protectAfterNativeTunnelLoss() = tunnelMutex.withLock {
    // Re-read after acquiring the same lock as connect/disconnect/recovery.
    // A queued DOWN may belong to an intentional handover or manual release.
    try {
      if (!shouldProtectAfterNativeTunnelLoss(
          antiLeakArmed = antiLeakArmed,
          hasRetainedConfig = lastConfigText != null,
          leakBlockerActive = VexLeakBlockerService.isActive(),
          currentState = backend.getState(tunnel),
        )) return@withLock
      if (backend.hasRoutingCapture()) return@withLock
      transitionState = "blocking"
      // Keep the requested protection armed if service startup fails; a failed
      // start is not a manual release and must not be reported as Blocking.
      if (!VexLeakBlockerService.startAndAwait(appContext, lastRoutedApplications)) {
        Log.e(TAG, "Anti-leak service did not start after native tunnel DOWN")
      }
    } catch (cancelled: CancellationException) {
      throw cancelled
    } catch (error: Throwable) {
      Log.e(TAG, "Anti-leak protection failed after native tunnel DOWN", error)
    } finally {
      transitionState = null
    }
  }

  fun needsPermission(): Boolean = VpnService.prepare(appContext) != null

  fun isNetworkRecoveryPending(): Boolean = networkRecoveryWindow.isPending()

  suspend fun connect(
    wgQuickConfig: String,
    antiLeakEnabled: Boolean,
    routeOnlySelectedApplications: Boolean,
    selectedApplications: List<String>,
    routingParameters: String? = null,
  ): VpnConnectionState = tunnelMutex.withLock {
    transitionState = "connecting"
    try {
      withContext(Dispatchers.IO) {
        if (needsPermission()) {
          throw VpnPermissionRequiredException()
        }
        val routedApplications = if (routeOnlySelectedApplications) {
          installedSelectedApplications(selectedApplications)
        } else {
          emptyList()
        }
        VpnConfigActivation.orchestrate(
          rawConfigText = wgQuickConfig,
          routeOnlySelectedApplications = routeOnlySelectedApplications,
          selectedApplications = routedApplications,
          appPackageName = appContext.packageName,
          captureSelf = routingParameters != null,
          mutate = { admission ->
            val admittedRouting = routingParameters?.let { routingPolicyStore.parameters(it, admission.config) }
            configureRouting(admittedRouting, antiLeakEnabled)
            lastRoutingParameters = admittedRouting
            // Do not mutate retained routing state until profile admission succeeds.
            lastRoutedApplications = routedApplications
            if (shouldReuseActiveVpnTunnel(
                isTunnelUp = backend.getState(tunnel) == Tunnel.State.UP,
                lastConfigText = lastConfigText,
                requestedConfigText = admission.text,
                antiLeakArmed = antiLeakArmed,
                antiLeakEnabled = antiLeakEnabled,
                leakBlockerActive = VexLeakBlockerService.isActive(),
              )) {
              admitActivePeer(admission.config)
              return@orchestrate connectedState(statsOrEmpty(), antiLeakEnabled)
            }
            if (admittedRouting == null && !VexLeakBlockerService.stopAndAwait(appContext)) {
              throw IllegalStateException("Anti-leak service did not stop before VPN connect.")
            }
            val state = backend.setState(tunnel, Tunnel.State.UP, admission.config)
            if (state != Tunnel.State.UP) {
              throw IllegalStateException("VPN backend did not enter the UP state.")
            }
            admitActivePeer(admission.config)
            selectedUnderlyingNetworkSnapshot()?.let { network ->
              try {
                backend.bindTunnelSocketsToNetwork(network)
                Log.i(TAG, "New VPN sockets bound to $network immediately after tunnel start")
              } catch (error: Throwable) {
                Log.e(TAG, "Initial VPN socket bind to $network failed; retaining fail-closed TUN", error)
              }
            }
            if (admittedRouting != null) {
              // Android replaces the old TUN, but a same-package blocker service
              // can retain its descriptor/active flag. Retire it only after the
              // routed backend owns capture; failures retain fail-closed recovery.
              completeRoutedVpnHandover(
                hasRoutingCapture = { backend.hasRoutingCapture() },
                stopBlocker = { VexLeakBlockerService.stopAndAwait(appContext) },
              )
            }
            val traffic = statsOrEmpty()
            if (admittedRouting != null) {
              runCatching { backend.getRoutingAuthorization()?.takeIf { it.isNotEmpty() }?.let { routingPolicyStore.saveAuthorization(it) } }
            }
            lastConfigText = admission.text
            antiLeakArmed = antiLeakEnabled
            connectedState(traffic, antiLeakEnabled)
          },
          onMutationFailure = {
            if (antiLeakEnabled) {
              try {
                setTunnelDown()
              } catch (_: Throwable) {
              }
              antiLeakArmed = backend.hasRoutingCapture() || VexLeakBlockerService.startAndAwait(appContext, routedApplications)
            }
          },
        )
      }
    } finally {
      transitionState = null
    }
  }

  suspend fun disconnect(releaseAntiLeak: Boolean): VpnConnectionState = tunnelMutex.withLock {
    transitionState = "disconnecting"
    try {
      withContext(Dispatchers.IO) {
        if (releaseAntiLeak) {
          // Release the separate kill-switch service before entering the native
          // backend. awgTurnOff can block inside vendor code; it must never keep
          // the user's whole phone offline after an explicit disconnect.
          if (!VexLeakBlockerService.stopAndAwait(appContext)) {
            throw IllegalStateException("Anti-leak service did not stop after explicit VPN disconnect.")
          }
          antiLeakArmed = false
        }
        setTunnelDown()
        if (releaseAntiLeak) backend.releaseRetainedRoutingCapture()
        lastConfigText = null
        activePeerIdentity = emptyMap()
        lastRoutingParameters = null
        if (!releaseAntiLeak) {
          antiLeakArmed = backend.hasRoutingCapture() || VexLeakBlockerService.startAndAwait(appContext, lastRoutedApplications)
          if (!antiLeakArmed) {
            throw IllegalStateException("Anti-leak service did not start after VPN disconnect.")
          }
        }
        // DOWN stops the encrypted tunnel, but an armed kill switch keeps the
        // routed capture (or blocker TUN) installed. Report the same protection
        // state as status(); only an explicit release means fully disconnected.
        if (antiLeakArmed) VpnConnectionState.Blocking else VpnConnectionState.Disconnected
      }
    } finally {
      transitionState = null
    }
  }

  suspend fun status(): VpnConnectionState {
    if (!tunnelMutex.tryLock()) {
      return VpnConnectionState.Transition(
        state = transitionState ?: "connecting",
        leakProtection = if (antiLeakArmed) LeakProtectionState.Armed else LeakProtectionState.Off,
      )
    }
    return try {
      withContext(Dispatchers.IO) {
        val now = SystemClock.elapsedRealtime()
        if (now >= nextRoutingCacheCheck) {
          nextRoutingCacheCheck = now + 5 * 60 * 1000L
          runCatching { backend.getRoutingAuthorization()?.takeIf { it.isNotEmpty() }?.let { routingPolicyStore.saveAuthorization(it) } }
        }
        if (VexLeakBlockerService.isActive()) {
          return@withContext VpnConnectionState.Blocking
        }
        if (backend.getState(tunnel) == Tunnel.State.DOWN && backend.hasRoutingCapture()) return@withContext VpnConnectionState.Blocking
        backend.getState(tunnel).toConnectionState(statsOrEmpty(), antiLeakArmed)
      }
    } finally {
      tunnelMutex.unlock()
    }
  }

  suspend fun measureEndpointLatency(endpoint: String): Double? = withContext(Dispatchers.IO) {
    val host = endpointHost(endpoint) ?: return@withContext null
    val network = selectedUnderlyingNetworkSnapshot() ?: return@withContext null
    measureUnderlyingIcmpLatency(network, host).also { latency ->
      Log.i(TAG, "Underlying endpoint latency host=$host network=$network latencyMs=$latency")
    }
  }

  private fun measureUnderlyingIcmpLatency(network: Network, host: String): Double? {
    // Os.setsockoptTimeval / StructTimeval.fromMillis require API 29. Fall back
    // to a bounded TCP/443 handshake probe on the underlying network for older
    // Android releases (and whenever ICMP is filtered).
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
      return measureUnderlyingTcpLatency(network, host)
    }
    var fileDescriptor: FileDescriptor? = null
    try {
      val address = network.getAllByName(host).firstOrNull { it is Inet4Address } ?: return null
      fileDescriptor = Os.socket(AF_INET, SOCK_DGRAM, IPPROTO_ICMP)
      // A process spawned by the app inherits the VPN route and measures from
      // the exit node. Binding the ICMP socket to the selected non-VPN network
      // makes this the physical device-to-server RTT on Wi-Fi or cellular.
      network.bindSocket(fileDescriptor)
      Os.setsockoptTimeval(fileDescriptor, SOL_SOCKET, SO_RCVTIMEO, StructTimeval.fromMillis(1_500))
      // Android ping sockets may replace the caller-provided sequence with zero
      // (observed on API 36 emulators). Each probe owns a fresh socket and sends
      // one request, so sequence zero remains unambiguous across kernel variants.
      val sequence = 0
      val request = buildIcmpEchoRequest(sequence)
      val startedAt = SystemClock.elapsedRealtimeNanos()
      // Some Android kernels reject connect(2) for an ICMP datagram socket with
      // EAFNOSUPPORT even though the socket itself and network binding are valid.
      // ICMP is connectionless, so sendto(2) is the portable path here.
      Os.sendto(fileDescriptor, request, 0, request.size, 0, address, 0)

      val response = ByteArray(128)
      val responseSize = Os.read(fileDescriptor, response, 0, response.size)
      if (!isMatchingIcmpEchoReply(response, responseSize, sequence)) {
        return measureUnderlyingTcpLatency(network, host)
      }
      return (SystemClock.elapsedRealtimeNanos() - startedAt) / 1_000_000.0
    } catch (error: Throwable) {
      Log.w(TAG, "Underlying endpoint latency probe failed for host=$host network=$network", error)
      return measureUnderlyingTcpLatency(network, host)
    } finally {
      try {
        fileDescriptor?.let(Os::close)
      } catch (_: Throwable) {
      }
    }
  }

  private fun measureUnderlyingTcpLatency(network: Network, host: String): Double? {
    return try {
      val address = network.getAllByName(host).firstOrNull { it is Inet4Address } ?: return null
      network.socketFactory.createSocket().use { socket ->
        val startedAt = SystemClock.elapsedRealtimeNanos()
        socket.connect(java.net.InetSocketAddress(address, 443), 1_500)
        (SystemClock.elapsedRealtimeNanos() - startedAt) / 1_000_000.0
      }
    } catch (_: Throwable) {
      null
    }
  }

  private fun stats(): VpnTraffic {
    val statistics = backend.getStatistics(tunnel)
    val peerHandshakeEpochMillis = statistics.peers()
      .mapNotNull { statistics.peer(it)?.latestHandshakeEpochMillis() }
      .maxOrNull()
      ?: 0L
    val backendHandshakeSeconds = backend.getLastHandshake(tunnel)
    val latestHandshakeEpochMillis = VpnHandshakeVerifier.latestHandshakeEpochMillis(
      peerHandshakeEpochMillis,
      backendHandshakeSeconds,
    )
    return VpnTraffic(
      rxBytes = statistics.totalRx(),
      txBytes = statistics.totalTx(),
      latestHandshakeEpochMillis = latestHandshakeEpochMillis,
    )
  }

  private fun statsOrEmpty(): VpnTraffic {
    return try {
      stats()
    } catch (_: Throwable) {
      VpnTraffic()
    }
  }

  private fun setTunnelDown() {
    dataPlaneVerification.clear()
    try {
      backend.setState(tunnel, Tunnel.State.DOWN, null)
    } catch (error: Throwable) {
      if (backend.getState(tunnel) != Tunnel.State.DOWN) {
        throw error
      }
    }
  }

  private fun registerUnderlyingNetworkCallback() {
    val request = NetworkRequest.Builder()
      .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
      .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
      .build()
    connectivityManager.registerNetworkCallback(request, object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) {
        synchronized(availableUnderlyingNetworks) {
          availableUnderlyingNetworks.add(network)
          // Capabilities are delivered next. Synchronous queries here can return
          // null on a newly available network and permanently skip recovery.
        }
      }

      override fun onCapabilitiesChanged(network: Network, networkCapabilities: NetworkCapabilities) {
        synchronized(availableUnderlyingNetworks) {
          if (network !in availableUnderlyingNetworks) return
          underlyingNetworkCapabilities[network] = NetworkCapabilities(networkCapabilities)
          selectUnderlyingNetworkLocked()
        }
      }

      override fun onLost(network: Network) {
        synchronized(availableUnderlyingNetworks) {
          availableUnderlyingNetworks.remove(network)
          underlyingNetworkCapabilities.remove(network)
          selectUnderlyingNetworkLocked()
        }
      }
    })
  }

  private fun selectUnderlyingNetworkLocked() {
    val selected = availableUnderlyingNetworks
      .mapNotNull { network ->
        underlyingNetworkCapabilities[network]?.let { capabilities -> network to capabilities }
      }
      .filterNot { (_, capabilities) -> capabilities.hasTransport(NetworkCapabilities.TRANSPORT_VPN) }
      .maxByOrNull { (_, capabilities) -> underlyingNetworkPreference(capabilities) }
      ?.first
    val previous = selectedUnderlyingNetwork
    if (selected == previous) {
      return
    }
    selectedUnderlyingNetwork = selected
    routingNetworkGeneration++
    backend.setRoutingUnderlying(routingNetworkGeneration)
    diagnosticNetworkGeneration = UUID.randomUUID().toString()
    Log.i(TAG, "Underlying network selection changed from $previous to $selected")
    networkTransitionTracker.update(selected)?.let { (recoveryFrom, recoveryTo) ->
      scheduleNetworkRecovery(recoveryFrom, recoveryTo)
    }
  }

  private fun scheduleNetworkRecovery(previous: Network, selected: Network) {
    networkRecoveryRequests.trySend(previous to selected)
  }

  /** A fresh, non-VPN network for first-party recovery HTTP; no routing mutation. */
  fun apiRecoveryNetwork(): Network? = connectivityManager.allNetworks
    .mapNotNull { network -> connectivityManager.getNetworkCapabilities(network)?.let { network to it } }
    .filter { (_, capabilities) ->
      capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
        capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN) &&
        !capabilities.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
    }
    .maxByOrNull { (_, capabilities) -> underlyingNetworkPreference(capabilities) }?.first

  private fun selectedUnderlyingNetworkSnapshot(): Network? = synchronized(availableUnderlyingNetworks) {
    selectedUnderlyingNetwork ?: connectivityManager.allNetworks
      .mapNotNull { network ->
        connectivityManager.getNetworkCapabilities(network)?.let { capabilities -> network to capabilities }
      }
      .filter { (_, capabilities) ->
        capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
          capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN) &&
          !capabilities.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
      }
      .maxByOrNull { (_, capabilities) -> underlyingNetworkPreference(capabilities) }
      ?.first
  }

  private fun underlyingNetworkPreference(capabilities: NetworkCapabilities): Int = when {
    capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> 3
    capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> 2
    capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> 1
    else -> 0
  }

  private suspend fun recoverTunnelAfterNetworkChange(previous: Network, selected: Network) = runVpnNetworkRecovery(
    tunnelMutex,
    networkRecoveryWindow,
    NETWORK_RECOVERY_DEBOUNCE_MS,
  ) {
    val configText = lastConfigText ?: return@runVpnNetworkRecovery
    // Parse every candidate before reading or mutating tunnel/backend/blocker state.
    val recoveryCandidates = try {
      VpnConfigActivation.parseRecoveryCandidates(configText)
    } catch (error: AwgConfigValidationException) {
      Log.e(TAG, "VPN network recovery rejected invalid profile: ${error.message}")
      return@runVpnNetworkRecovery
    }
    if (backend.getState(tunnel) != Tunnel.State.UP && !VexLeakBlockerService.isActive() && !backend.hasRoutingCapture()) {
      return@runVpnNetworkRecovery
    }
    transitionState = "connecting"
    Log.i(TAG, "Recovering VPN after underlying network changed from $previous to $selected")
    if (backend.getState(tunnel) == Tunnel.State.UP && !VexLeakBlockerService.isActive()) {
      try {
        when (VpnSocketRebind.recover(
          isCurrentNetwork = { synchronized(availableUnderlyingNetworks) { selectedUnderlyingNetwork == selected } },
          bindSockets = { backend.bindTunnelSocketsToNetwork(selected) },
          waitBeforeRetry = { delay(it) },
          onFailure = { error -> Log.e(TAG, "VPN socket rebind failed; retaining fail-closed TUN for retry", error) },
        )) {
          VpnSocketRebind.Result.REBOUND -> {
            Log.i(TAG, "VPN sockets rebound without replacing the TUN interface")
            return@runVpnNetworkRecovery
          }
          VpnSocketRebind.Result.SUPERSEDED -> return@runVpnNetworkRecovery
          VpnSocketRebind.Result.FAILED -> {
            // Keep the original TUN installed even after exhausted retries.
            // Replacing it cannot guarantee an atomic handoff to the blocker.
            // TODO(vpn-reliability): qualify an atomic fail-closed handoff before
            // persistent binding failures may trigger a full tunnel rebuild.
            Log.w(TAG, "VPN socket rebind retries exhausted; retaining fail-closed TUN")
            return@runVpnNetworkRecovery
          }
        }
      } finally {
        transitionState = null
      }
    }
    val preserveAntiLeak = antiLeakArmed
    if (lastRoutingParameters != null && backend.hasRoutingCapture()) {
      try {
        for (candidate in recoveryCandidates) {
          configureRouting(lastRoutingParameters, preserveAntiLeak)
          if (backend.setState(tunnel, Tunnel.State.UP, candidate.config) == Tunnel.State.UP && awaitHandshake()) {
            admitActivePeer(candidate.config)
            lastConfigText = candidate.text
            return@runVpnNetworkRecovery
          }
          setTunnelDown() // Go retains the capture and blocks foreign traffic.
        }
      } finally {
        antiLeakArmed = preserveAntiLeak
        transitionState = null
      }
      return@runVpnNetworkRecovery
    }
    try {
      // Stop the native VPN service cleanly before the blocker takes ownership.
      // If the blocker revokes it first, Android may deliver a delayed onDestroy
      // that tears down a newly established tunnel several seconds later.
      setTunnelDown()
      if (!VexLeakBlockerService.startAndAwait(appContext, lastRoutedApplications)) {
        throw IllegalStateException("Anti-leak service did not start for network recovery.")
      }
      var recoveredConfig: Config? = null
      var recoveredConfigText: String? = null
      for (candidate in recoveryCandidates) {
        val candidateEndpoint = Regex("(?m)^Endpoint\\s*=\\s*(.+)$")
          .find(candidate.text)?.groupValues?.getOrNull(1)?.trim().orEmpty()
        Log.i(TAG, "Trying VPN network recovery endpoint $candidateEndpoint")
        val candidateConfig = candidate.config
        // Android permits only one active VpnService per user. Hand ownership back
        // from the leak blocker before establishing the real tunnel, otherwise the
        // backend can handshake while the system keeps the blocker routing table.
        if (!VexLeakBlockerService.stopAndAwait(appContext)) {
          throw IllegalStateException("Anti-leak service did not stop before network recovery.")
        }
        val state = backend.setState(tunnel, Tunnel.State.UP, candidateConfig)
        val handshakeVerified = state == Tunnel.State.UP && awaitHandshake()
        Log.i(TAG, "VPN network recovery endpoint $candidateEndpoint verified=$handshakeVerified")
        if (handshakeVerified) {
          recoveredConfig = candidateConfig
          recoveredConfigText = candidate.text
          break
        }
        setTunnelDown()
        if (!VexLeakBlockerService.startAndAwait(appContext, lastRoutedApplications)) {
          throw IllegalStateException("Anti-leak service did not restart between recovery attempts.")
        }
      }
      if (recoveredConfig == null || recoveredConfigText == null) {
        throw IllegalStateException("VPN handshake did not recover after network change.")
      }
      lastConfigText = recoveredConfigText
      admitActivePeer(recoveredConfig)
      VexLeakBlockerService.stopAndAwait(appContext)
      antiLeakArmed = preserveAntiLeak
      Log.i(TAG, "VPN recovered after underlying network change")
    } catch (error: Throwable) {
      setTunnelDown()
      antiLeakArmed = VexLeakBlockerService.startAndAwait(appContext, lastRoutedApplications)
      Log.e(TAG, "VPN network recovery failed: ${error.message}", error)
    } finally {
      transitionState = null
    }
  }

  private suspend fun awaitHandshake(): Boolean {
    repeat(NETWORK_RECOVERY_HANDSHAKE_ATTEMPTS) {
      if (statsOrEmpty().latestHandshakeEpochMillis > 0L) {
        return true
      }
      delay(NETWORK_RECOVERY_HANDSHAKE_POLL_MS)
    }
    return false
  }

  private fun installedSelectedApplications(selectedApplications: List<String>): List<String> {
    val packageName = appContext.packageName
    return selectedApplications
      .asSequence()
      .map(String::trim)
      .filter { it.isNotEmpty() && it != packageName }
      .distinct()
      .filter(::isApplicationInstalled)
      .toList()
  }

  private fun isApplicationInstalled(packageName: String): Boolean {
    return try {
      appContext.packageManager.getApplicationInfo(packageName, 0)
      true
    } catch (_: Throwable) {
      false
    }
  }

  companion object {
    private const val TAG = "WireGuardController"
    private const val NETWORK_RECOVERY_DEBOUNCE_MS = VpnNetworkRecoveryTiming.DEBOUNCE_MS
    private const val NETWORK_RECOVERY_HANDSHAKE_ATTEMPTS = VpnNetworkRecoveryTiming.HANDSHAKE_ATTEMPTS
    private const val NETWORK_RECOVERY_HANDSHAKE_POLL_MS = VpnNetworkRecoveryTiming.HANDSHAKE_POLL_MS
  }

  private fun Tunnel.State.toConnectionState(traffic: VpnTraffic, antiLeakEnabled: Boolean): VpnConnectionState {
    return when (this) {
      Tunnel.State.UP -> connectedState(traffic, antiLeakEnabled)
      Tunnel.State.DOWN -> VpnConnectionState.Disconnected
      Tunnel.State.TOGGLE -> VpnConnectionState.Disconnected
    }
  }

  // Called under tunnelMutex. The check itself runs outside that lock, so
  // cancel, disconnect and handover remain available throughout its deadline.
  private fun connectedState(traffic: VpnTraffic, antiLeakEnabled: Boolean): VpnConnectionState.Connected {
    val peer = activePeerIdentity["generation"].orEmpty()
    val network = routingNetworkGeneration
    val now = SystemClock.elapsedRealtime()
    val proof = dataPlaneVerification.status(peer, network, now)
    val handle = backend.getRoutingDataPlaneHandle()
    if (traffic.latestHandshakeEpochMillis > 0L && handle >= 0) {
      dataPlaneVerification.begin(peer, network, now)?.let { attempt ->
        recoveryScope.launch {
          val started = SystemClock.elapsedRealtime()
          val result = runCatching { org.amnezia.awg.GoBackend.awgRouterVerifyDataPlane(handle) }.getOrDefault(3)
          tunnelMutex.withLock {
            // Re-read both owners and the real UAPI keyset before accepting.
            dataPlaneVerification.status(activePeerIdentity["generation"].orEmpty(), routingNetworkGeneration, SystemClock.elapsedRealtime())
            if (peer != activePeerIdentity["generation"] || network != routingNetworkGeneration || backend.getState(tunnel) != Tunnel.State.UP) return@withLock
            val identityMatches = runCatching { verifyActivePeer(VpnConfigActivation.parse(lastConfigText ?: "")); true }.getOrDefault(false)
            val accepted = dataPlaneVerification.complete(attempt, if (identityMatches) result else 3, SystemClock.elapsedRealtime())
            if (accepted) {
              Log.i(TAG, "vpn_data_plane_result generation=$peer networkGeneration=$network result=$result identityMatches=$identityMatches durationMs=${SystemClock.elapsedRealtime() - started} handshakeEpochMillis=${statsOrEmpty().latestHandshakeEpochMillis}")
            }
          }
        }
      }
    }
    return VpnConnectionState.Connected(traffic,
      if (antiLeakEnabled) LeakProtectionState.Armed else LeakProtectionState.Off,
      proof.verified, proof.reason, peer)
  }

  private fun endpointHost(endpoint: String): String? {
    val value = endpoint.trim()
    if (value.isEmpty()) {
      return null
    }
    if (value.startsWith("[") && value.contains("]")) {
      return value.substringAfter("[").substringBefore("]").trim().ifEmpty { null }
    }
    val lastColon = value.lastIndexOf(':')
    if (lastColon > 0 && value.indexOf(':') == lastColon) {
      return value.substring(0, lastColon).trim().ifEmpty { null }
    }
    return value
  }

}

internal fun buildIcmpEchoRequest(sequence: Int): ByteArray {
  val packet = ByteArray(32)
  packet[0] = 8 // ICMP_ECHO
  packet[6] = ((sequence ushr 8) and 0xff).toByte()
  packet[7] = (sequence and 0xff).toByte()
  for (index in 8 until packet.size) {
    packet[index] = index.toByte()
  }
  val checksum = internetChecksum(packet)
  packet[2] = ((checksum ushr 8) and 0xff).toByte()
  packet[3] = (checksum and 0xff).toByte()
  return packet
}

internal fun isMatchingIcmpEchoReply(packet: ByteArray, size: Int, sequence: Int): Boolean {
  if (size < 8) return false
  val offsets = if ((packet[0].toInt() ushr 4) == 4) {
    intArrayOf((packet[0].toInt() and 0x0f) * 4, 0)
  } else {
    intArrayOf(0)
  }
  return offsets.any { offset ->
    size >= offset + 8 &&
      packet[offset].toInt() and 0xff == 0 &&
      packet[offset + 1].toInt() and 0xff == 0 &&
      packet[offset + 6].toInt() and 0xff == (sequence ushr 8) and 0xff &&
      packet[offset + 7].toInt() and 0xff == sequence and 0xff
  }
}

internal fun internetChecksum(bytes: ByteArray): Int {
  var sum = 0L
  var index = 0
  while (index + 1 < bytes.size) {
    sum += ((bytes[index].toInt() and 0xff) shl 8) or (bytes[index + 1].toInt() and 0xff)
    index += 2
  }
  if (index < bytes.size) {
    sum += (bytes[index].toInt() and 0xff) shl 8
  }
  while (sum ushr 16 != 0L) {
    sum = (sum and 0xffff) + (sum ushr 16)
  }
  return sum.inv().toInt() and 0xffff
}

private inline fun <T> List<T>.indexOfFirstAfter(startIndex: Int, predicate: (T) -> Boolean): Int {
  for (index in startIndex until size) {
    if (predicate(this[index])) {
      return index
    }
  }
  return -1
}

internal fun shouldProtectAfterNativeTunnelLoss(
  antiLeakArmed: Boolean,
  hasRetainedConfig: Boolean,
  leakBlockerActive: Boolean,
  currentState: Tunnel.State,
): Boolean = antiLeakArmed && hasRetainedConfig && !leakBlockerActive && currentState == Tunnel.State.DOWN

internal fun shouldReuseActiveVpnTunnel(
  isTunnelUp: Boolean,
  lastConfigText: String?,
  requestedConfigText: String,
  antiLeakArmed: Boolean,
  antiLeakEnabled: Boolean,
  leakBlockerActive: Boolean,
): Boolean {
  return isTunnelUp &&
    !leakBlockerActive &&
    antiLeakArmed == antiLeakEnabled &&
    lastConfigText == requestedConfigText
}

sealed interface VpnConnectionState {
  data object Disconnected : VpnConnectionState
  data object Blocking : VpnConnectionState
  data class Transition(val state: String, val leakProtection: LeakProtectionState) : VpnConnectionState
  data class Connected(val traffic: VpnTraffic, val leakProtection: LeakProtectionState,
    val dataPlaneVerified: Boolean = false, val verificationReason: String? = "data_plane_pending",
    val dataPlaneGeneration: String = "") : VpnConnectionState
}

enum class LeakProtectionState(val wireValue: String) {
  Off("off"),
  Armed("armed"),
}

data class VpnTraffic(
  val rxBytes: Long = 0,
  val txBytes: Long = 0,
  val latestHandshakeEpochMillis: Long = 0,
)

class VpnPermissionRequiredException : Exception("Android VPN permission is required.")
