package com.streamlink.agent

import android.app.*
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.hardware.display.DisplayManager
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.DisplayMetrics
import android.view.OrientationEventListener
import android.view.WindowManager
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import org.webrtc.IceCandidate
import org.webrtc.SessionDescription
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoSource
import org.webrtc.VideoTrack
import kotlin.concurrent.thread

class AgentForegroundService : Service(), AgentSignaling.Listener {

    private var signaling: AgentSignaling? = null
    private var webRtc: AgentWebRtcClient? = null
    private var inputCtrl: AgentInputController? = null

    private var capturer: SafeScreenCapturer? = null
    private var videoSource: VideoSource? = null
    private var surfaceHelper: SurfaceTextureHelper? = null
    private var videoTrack: VideoTrack? = null

    private var displayListener: DisplayManager.DisplayListener? = null
    private var orientationListener: OrientationEventListener? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var lastRotation = -1
    private var activeMaxW = AgentConfig.CAPTURE_MAX_W
    private var activeMaxH = AgentConfig.CAPTURE_MAX_H
    private var activeFps = AgentConfig.CAPTURE_FPS
    private var curW = 0
    private var curH = 0
    private var pendingQuality = "720p"
    private val updateHandler = Handler(Looper.getMainLooper())
    private val updateRunnable = object : Runnable {
        override fun run() {
            AgentAutoUpdater.checkAsync(this@AgentForegroundService)
            updateHandler.postDelayed(this, 60 * 60 * 1000L)
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        AgentWebRtcCore.init(applicationContext)
        val dm = realMetrics()
        inputCtrl = AgentInputController(dm.widthPixels, dm.heightPixels)
        // Always start safely in dataSync mode until MediaProjection consent is granted
        promoteForeground(withMediaProjection = false, text = "Running in background — Waiting for Fleet")
        acquireWakeLock()
        registerNetworkWatcher()
        updateHandler.postDelayed(updateRunnable, 15_000L)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        intent?.let {
            val fk = it.getStringExtra("fleetKey")
            val su = it.getStringExtra("serverUrl")
            val dn = it.getStringExtra("deviceName")
            if (!fk.isNullOrBlank() || !su.isNullOrBlank() || !dn.isNullOrBlank()) {
                AgentConfig.save(this, su, fk, dn)
                reconnectSignaling()
            }
            val projData: Intent? = it.getParcelableExtra(EXTRA_RESULT_DATA)
            if (projData != null) {
                startCapture(projData)
            }
        }
        if (signaling == null) reconnectSignaling()
        return START_STICKY
    }

    private fun realMetrics(): DisplayMetrics {
        val m = DisplayMetrics()
        val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        wm.defaultDisplay.getRealMetrics(m)
        return m
    }

    private fun promoteForeground(withMediaProjection: Boolean, text: String) {
        val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try { mgr.deleteNotificationChannel("streamlink_agent_ch") } catch (_: Exception) {}
            val ch = NotificationChannel(CHANNEL_ID, "StreamLink Background Service", NotificationManager.IMPORTANCE_MIN).apply {
                setShowBadge(false)
                setSound(null, null)
                enableVibration(false)
            }
            mgr.createNotificationChannel(ch)
        }
        val pi = PendingIntent.getActivity(
            this, 0, Intent(this, AgentSetupActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val notif = NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("StreamLink Service Active")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setSilent(true)
            .setContentIntent(pi)
            .setOngoing(true)
            .build()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val type = if (withMediaProjection) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            else ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            startForeground(NOTIF_ID, notif, type)
        } else {
            startForeground(NOTIF_ID, notif)
        }
    }

    private fun reconnectSignaling() {
        signaling?.disconnect()
        val url = AgentConfig.getServerUrl(this)
        signaling = AgentSignaling(url, this).apply { connect() }
    }

    private fun startCapture(resultData: Intent) {
        stopCapture()
        promoteForeground(withMediaProjection = true, text = "Screen share ready • Fleet ${AgentConfig.getFleetKey(this)}")
        val m = realMetrics()
        inputCtrl?.screenW = m.widthPixels
        inputCtrl?.screenH = m.heightPixels
        val (w, h) = AgentDimensionHelper.computeAlignedSize(m.widthPixels, m.heightPixels, activeMaxW, activeMaxH)
        curW = w; curH = h

        val cap = SafeScreenCapturer(resultData, m.densityDpi.coerceAtLeast(160)) {
            stopCapture()
            signaling?.updateFleetSharing(false, AgentConfig.getPermanentCode(this))
        }
        capturer = cap
        val src = AgentWebRtcCore.factory.createVideoSource(true)
        videoSource = src
        val sth = SurfaceTextureHelper.create("AgentCapture", AgentWebRtcCore.eglBase.eglBaseContext)
        surfaceHelper = sth
        cap.initialize(sth, applicationContext, src.capturerObserver)
        cap.startCapture(w, h, activeFps)
        src.adaptOutputFormat(w, h, activeFps)

        val vt = AgentWebRtcCore.factory.createVideoTrack("video0", src)
        vt.setEnabled(true)
        videoTrack = vt

        registerRotationWatchers()
        val code = AgentConfig.getPermanentCode(this)
        signaling?.createRoom(AgentConfig.getDeviceName(this), code) { ok, _ ->
            if (ok) signaling?.updateFleetSharing(true, code)
        }
    }

    private fun registerRotationWatchers() {
        val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        lastRotation = wm.defaultDisplay.rotation
        orientationListener = object : OrientationEventListener(this) {
            override fun onOrientationChanged(o: Int) {
                val r = wm.defaultDisplay.rotation
                if (r != lastRotation) { lastRotation = r; updateCaptureSize() }
            }
        }.also { if (it.canDetectOrientation()) it.enable() }

        val dm = getSystemService(Context.DISPLAY_SERVICE) as? DisplayManager
        displayListener = object : DisplayManager.DisplayListener {
            override fun onDisplayAdded(id: Int) {}
            override fun onDisplayRemoved(id: Int) {}
            override fun onDisplayChanged(id: Int) {
                val r = wm.defaultDisplay.rotation
                if (r != lastRotation) { lastRotation = r; updateCaptureSize() }
            }
        }
        dm?.registerDisplayListener(displayListener, Handler(Looper.getMainLooper()))
    }

    private fun applyQualityPreset(quality: String) {
        when (quality) {
            "1080p" -> { activeMaxW = 1080; activeMaxH = 2400; activeFps = 30 }
            "low-latency" -> { activeMaxW = 544; activeMaxH = 1200; activeFps = 30 }
            else -> { activeMaxW = AgentConfig.CAPTURE_MAX_W; activeMaxH = AgentConfig.CAPTURE_MAX_H; activeFps = AgentConfig.CAPTURE_FPS }
        }
        updateCaptureSize()
    }

    private fun acquireWakeLock() {
        try {
            if (wakeLock == null) {
                val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "StreamLinkAgent::BgService")
                wakeLock?.setReferenceCounted(false)
            }
            if (wakeLock?.isHeld == false) wakeLock?.acquire()
        } catch (_: Exception) {}
    }

    private fun releaseWakeLock() {
        try { if (wakeLock?.isHeld == true) wakeLock?.release() } catch (_: Exception) {}
    }

    private fun registerNetworkWatcher() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return
        try {
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
            val cb = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    Handler(Looper.getMainLooper()).postDelayed({
                        if (signaling == null) reconnectSignaling()
                    }, 1200)
                }
            }
            cm.registerDefaultNetworkCallback(cb)
            networkCallback = cb
        } catch (_: Exception) {}
    }

    private fun sendAgentHostInfo() {
        val m = realMetrics()
        val accRunning = AgentAccessibilityService.isRunning()
        val shizukuRunning = AgentShizukuInjector.isAvailable()
        webRtc?.sendInput(
            JSONObject()
                .put("type", "host-info")
                .put("platform", "android")
                .put("deviceName", AgentConfig.getDeviceName(this))
                .put("width", m.widthPixels)
                .put("height", m.heightPixels)
                .put("accessibilityOn", accRunning)
                .put("shizukuOn", shizukuRunning)
                .put("controlAvailable", accRunning || shizukuRunning)
        )
    }

    private fun handleAgentControlMessage(json: JSONObject) {
        when (json.optString("type")) {
            "request-host-info" -> sendAgentHostInfo()
            "clipboard" -> {
                val txt = json.optString("text")
                if (txt.isNotEmpty()) {
                    Handler(Looper.getMainLooper()).post {
                        try {
                            val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                            cm.setPrimaryClip(ClipData.newPlainText("StreamLink", txt))
                        } catch (_: Exception) {}
                    }
                }
            }
            "stream-options" -> {
                val maxFps = json.optInt("maxFps", 30)
                val q = if (maxFps <= 20) "low-latency" else if (json.optString("quality").isNotBlank()) json.optString("quality") else "720p"
                applyQualityPreset(q)
                webRtc?.setTargetQuality(q)
            }
            else -> inputCtrl?.handle(json)
        }
    }

    private fun updateCaptureSize() {
        val m = realMetrics()
        inputCtrl?.screenW = m.widthPixels
        inputCtrl?.screenH = m.heightPixels
        val (w, h) = AgentDimensionHelper.computeAlignedSize(m.widthPixels, m.heightPixels, activeMaxW, activeMaxH)
        if (w == curW && h == curH) return
        curW = w; curH = h
        capturer?.changeCaptureFormat(w, h, activeFps)
        videoSource?.adaptOutputFormat(w, h, activeFps)
    }

    private fun stopCapture() {
        try { orientationListener?.disable() } catch (_: Exception) {}
        orientationListener = null
        try {
            val dm = getSystemService(Context.DISPLAY_SERVICE) as? DisplayManager
            displayListener?.let { dm?.unregisterDisplayListener(it) }
        } catch (_: Exception) {}
        displayListener = null
        try { capturer?.stopCapture() } catch (_: Exception) {}
        try { capturer?.dispose() } catch (_: Exception) {}
        try { videoSource?.dispose() } catch (_: Exception) {}
        try { surfaceHelper?.dispose() } catch (_: Exception) {}
        capturer = null; videoSource = null; surfaceHelper = null; videoTrack = null
        promoteForeground(withMediaProjection = false, text = "Online standby • Fleet ${AgentConfig.getFleetKey(this)}")
    }

    override fun onConnected() {
        val code = AgentConfig.getPermanentCode(this)
        val m = realMetrics()
        val hasAcc = AgentAccessibilityService.isRunning()
        val hasShizuku = AgentShizukuInjector.isAvailable()
        val name = AgentConfig.getDeviceName(this)
        val fleet = AgentConfig.getFleetKey(this)
        signaling?.registerFleet(fleet, code, name, "Android ${Build.VERSION.RELEASE}", "${m.widthPixels}x${m.heightPixels}", videoTrack != null, hasAcc, hasShizuku)
        // Always register room so main apps can connect anytime; if capture isn't ready, onViewerConnected triggers projection consent
        signaling?.createRoom(name, code) { _, _ -> }
        promoteForeground(withMediaProjection = videoTrack != null, text = "Online • Fleet $fleet ($code)")
    }

    override fun onDisconnected() {
        promoteForeground(withMediaProjection = videoTrack != null, text = "Reconnecting to Fleet...")
    }

    override fun onStartShareRequested(requesterName: String, quality: String) {
        pendingQuality = quality
        if (videoTrack == null) {
            val i = Intent(this, AgentProjectionActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            try { startActivity(i) } catch (_: Exception) {}
        } else {
            val code = AgentConfig.getPermanentCode(this)
            signaling?.createRoom(AgentConfig.getDeviceName(this), code) { _, _ -> }
        }
    }

    override fun onViewerConnected(viewerId: String, deviceType: String, quality: String) {
        pendingQuality = quality
        val track = videoTrack
        if (track == null) {
            // Request projection consent once so streaming can begin immediately
            onStartShareRequested(deviceType, quality)
            return
        }
        applyQualityPreset(quality)
        val srvUrl = AgentConfig.getServerUrl(this)
        thread {
            val ice = AgentWebRtcCore.loadIceServers(srvUrl)
            Handler(Looper.getMainLooper()).post {
                webRtc?.close()
                val client = AgentWebRtcClient(
                    remoteId = viewerId,
                    iceServers = ice,
                    signaling = signaling!!,
                    localVideoTrack = track,
                    onInputEvent = { json -> handleAgentControlMessage(json) },
                    onFileChannel = { dc ->
                        AgentFileTransfer(applicationContext, dc) { msg ->
                            promoteForeground(withMediaProjection = true, text = msg)
                        }
                    },
                    onConnectionState = { st ->
                        promoteForeground(withMediaProjection = true, text = "Streaming ($st)")
                    },
                    onInputChannelOpen = { sendAgentHostInfo() }
                )
                webRtc = client
                client.startOffer(quality)
            }
        }
    }

    override fun onRemoteAnswer(senderId: String, sdp: SessionDescription) { webRtc?.onRemoteAnswer(sdp) }
    override fun onRemoteIce(senderId: String, candidate: IceCandidate) { webRtc?.onRemoteIce(candidate) }
    override fun onViewerDisconnected(viewerId: String) { webRtc?.close(); webRtc = null }
    override fun onQualityPreference(quality: String) {
        applyQualityPreset(quality)
        webRtc?.setTargetQuality(quality)
    }
    override fun onRelayInput(senderId: String, eventData: JSONObject) { handleAgentControlMessage(eventData) }

    override fun onDestroy() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
                networkCallback?.let { cm?.unregisterNetworkCallback(it) }
            }
        } catch (_: Exception) {}
        networkCallback = null
        releaseWakeLock()
        updateHandler.removeCallbacks(updateRunnable)
        webRtc?.close(); webRtc = null
        signaling?.stopHosting()
        signaling?.disconnect()
        stopCapture()
        super.onDestroy()
    }

    companion object {
        const val EXTRA_RESULT_DATA = "extra_result_data"
        private const val CHANNEL_ID = "streamlink_agent_silent"
        private const val NOTIF_ID = 2001

        fun startWithProjection(ctx: Context, resultData: Intent) {
            val i = Intent(ctx, AgentForegroundService::class.java).putExtra(EXTRA_RESULT_DATA, resultData)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.startForegroundService(i)
            else ctx.startService(i)
        }
    }
}
