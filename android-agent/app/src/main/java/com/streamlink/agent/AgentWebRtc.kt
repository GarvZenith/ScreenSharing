package com.streamlink.agent

import android.content.Context
import android.util.Log
import org.json.JSONObject
import org.webrtc.*
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets
import java.util.concurrent.CopyOnWriteArrayList

object AgentWebRtcCore {
    lateinit var eglBase: EglBase
        private set
    lateinit var factory: PeerConnectionFactory
        private set
    private var initialized = false
    @Volatile private var cachedIce: List<PeerConnection.IceServer>? = null
    @Volatile private var cachedTs = 0L

    private val fallback = listOf(
        PeerConnection.IceServer.builder("stun:stun.l.google.com:19302").createIceServer(),
        PeerConnection.IceServer.builder("stun:stun1.l.google.com:19302").createIceServer(),
        PeerConnection.IceServer.builder("turn:openrelay.metered.ca:80").setUsername("openrelayproject").setPassword("openrelayproject").createIceServer(),
        PeerConnection.IceServer.builder("turn:openrelay.metered.ca:443").setUsername("openrelayproject").setPassword("openrelayproject").createIceServer()
    )

    fun init(ctx: Context) {
        if (initialized) return
        PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(ctx.applicationContext).createInitializationOptions())
        eglBase = EglBase.create()
        factory = PeerConnectionFactory.builder()
            .setVideoEncoderFactory(DefaultVideoEncoderFactory(eglBase.eglBaseContext, true, true))
            .setVideoDecoderFactory(DefaultVideoDecoderFactory(eglBase.eglBaseContext))
            .createPeerConnectionFactory()
        initialized = true
    }

    fun loadIceServers(serverUrl: String): List<PeerConnection.IceServer> {
        val now = System.currentTimeMillis()
        val cached = cachedIce
        if (cached != null && now - cachedTs < 600_000L) return cached
        return try {
            val conn = (URL("$serverUrl/api/turn").openConnection() as HttpURLConnection).apply {
                connectTimeout = 4000; readTimeout = 4000
            }
            val body = conn.inputStream.bufferedReader().readText()
            conn.disconnect()
            val arr = org.json.JSONArray(body)
            val list = ArrayList<PeerConnection.IceServer>()
            for (i in 0 until arr.length()) {
                val o = arr.getJSONObject(i)
                val b = PeerConnection.IceServer.builder(o.getString("urls"))
                if (o.has("username")) b.setUsername(o.getString("username"))
                if (o.has("credential")) b.setPassword(o.getString("credential"))
                list.add(b.createIceServer())
            }
            if (list.isNotEmpty()) { cachedIce = list; cachedTs = now; list } else fallback
        } catch (_: Exception) { fallback }
    }
}

class AgentWebRtcClient(
    private val remoteId: String,
    iceServers: List<PeerConnection.IceServer>,
    private val signaling: AgentSignaling,
    private val localVideoTrack: VideoTrack?,
    private val onInputEvent: (JSONObject) -> Unit,
    private val onFileChannel: ((DataChannel) -> Unit)? = null,
    private val onConnectionState: (String) -> Unit,
    private val onInputChannelOpen: (() -> Unit)? = null
) {
    private var pc: PeerConnection? = null
    private var inputChannel: DataChannel? = null
    private val queuedIce = CopyOnWriteArrayList<IceCandidate>()
    @Volatile private var remoteSdpSet = false
    private var maxBitrateBps = AgentConfig.MAX_BITRATE_BPS
    private var maxFps = AgentConfig.CAPTURE_FPS

    init {
        val rtcCfg = PeerConnection.RTCConfiguration(iceServers).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY
            bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE
        }
        pc = AgentWebRtcCore.factory.createPeerConnection(rtcCfg, object : PeerConnection.Observer {
            override fun onIceCandidate(c: IceCandidate) { signaling.sendIce(remoteId, c) }
            override fun onConnectionChange(newState: PeerConnection.PeerConnectionState) { onConnectionState(newState.name) }
            override fun onDataChannel(dc: DataChannel) { hookDataChannel(dc) }
            override fun onSignalingChange(s: PeerConnection.SignalingState) {}
            override fun onIceConnectionChange(s: PeerConnection.IceConnectionState) {}
            override fun onIceConnectionReceivingChange(b: Boolean) {}
            override fun onIceGatheringChange(s: PeerConnection.IceGatheringState) {}
            override fun onIceCandidatesRemoved(c: Array<out IceCandidate>) {}
            override fun onAddStream(s: MediaStream) {}
            override fun onRemoveStream(s: MediaStream) {}
            override fun onRenegotiationNeeded() {}
            override fun onAddTrack(r: RtpReceiver, s: Array<out MediaStream>) {}
        })
        if (localVideoTrack != null) {
            pc?.addTrack(localVideoTrack, listOf("stream0"))
            applyBitrate()
        }
        val dc = pc?.createDataChannel("remote-input", DataChannel.Init().apply { ordered = true })
        if (dc != null) hookDataChannel(dc)
        val fc = pc?.createDataChannel("file", DataChannel.Init().apply { ordered = true })
        if (fc != null) onFileChannel?.invoke(fc)
    }

    private fun hookDataChannel(dc: DataChannel) {
        if (dc.label() == "file") {
            onFileChannel?.invoke(dc)
            return
        }
        if (dc.label() != "remote-input") return
        inputChannel = dc
        dc.registerObserver(object : DataChannel.Observer {
            override fun onBufferedAmountChange(p: Long) {}
            override fun onStateChange() {
                if (dc.state() == DataChannel.State.OPEN) onInputChannelOpen?.invoke()
            }
            override fun onMessage(buf: DataChannel.Buffer) {
                if (buf.binary) return
                val bytes = ByteArray(buf.data.remaining())
                buf.data.get(bytes)
                try { onInputEvent(JSONObject(String(bytes, StandardCharsets.UTF_8))) } catch (_: Exception) {}
            }
        })
    }

    fun sendInput(event: JSONObject) {
        val dc = inputChannel
        if (dc != null && dc.state() == DataChannel.State.OPEN) {
            val bytes = event.toString().toByteArray(StandardCharsets.UTF_8)
            dc.send(DataChannel.Buffer(java.nio.ByteBuffer.wrap(bytes), false))
        }
    }

    private fun tuneOfferSdp(sdp: String): String {
        val lines = sdp.split("\r\n")
        var section = ""
        val out = ArrayList<String>(lines.size)
        for (line in lines) {
            var next = line
            if (next.startsWith("m=")) {
                section = when {
                    next.startsWith("m=video") -> "video"
                    next.startsWith("m=audio") -> "audio"
                    else -> ""
                }
            }
            if (section == "video" && next.startsWith("a=fmtp:")) {
                if (!next.contains("x-google-min-bitrate")) next += ";x-google-min-bitrate=1200"
                if (!next.contains("x-google-start-bitrate")) next += ";x-google-start-bitrate=3500"
                if (!next.contains("x-google-max-bitrate")) next += ";x-google-max-bitrate=8000"
            } else if (section == "audio" && next.startsWith("a=fmtp:")) {
                if (!next.contains("stereo=")) next += ";stereo=1;sprop-stereo=1"
                if (!next.contains("maxaveragebitrate=")) next += ";maxaveragebitrate=128000"
            }
            out.add(next)
        }
        return out.joinToString("\r\n")
    }

    fun startOffer(quality: String) {
        setTargetQuality(quality)
        val p = pc ?: return
        try {
            val caps = AgentWebRtcCore.factory.getRtpSenderCapabilities(MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO)
            val codecs = caps.codecs ?: emptyList()
            val h264 = codecs.filter { it.mimeType.equals("video/H264", ignoreCase = true) }
            if (h264.isNotEmpty()) {
                val ordered = h264 + codecs.filterNot { it.mimeType.equals("video/H264", ignoreCase = true) }
                p.transceivers.firstOrNull {
                    it.mediaType == MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO || it.sender.track()?.kind() == "video"
                }?.setCodecPreferences(ordered)
            }
        } catch (_: Exception) {}
        p.createOffer(object : SdpObserver {
            override fun onCreateSuccess(rawSdp: SessionDescription) {
                val tuned = SessionDescription(rawSdp.type, tuneOfferSdp(rawSdp.description))
                p.setLocalDescription(NoopSdp(), tuned)
                signaling.sendOffer(remoteId, tuned)
            }
            override fun onSetSuccess() {}
            override fun onCreateFailure(e: String) { Log.e("AgentWebRtc", "Offer err: $e") }
            override fun onSetFailure(e: String) {}
        }, MediaConstraints())
    }

    fun onRemoteAnswer(sdp: SessionDescription) {
        val p = pc ?: return
        p.setRemoteDescription(object : SdpObserver {
            override fun onSetSuccess() {
                remoteSdpSet = true
                queuedIce.forEach { try { p.addIceCandidate(it) } catch (_: Exception) {} }
                queuedIce.clear()
                applyBitrate()
            }
            override fun onCreateSuccess(p0: SessionDescription?) {}
            override fun onCreateFailure(p0: String?) {}
            override fun onSetFailure(e: String) { Log.e("AgentWebRtc", "SetRemote err: $e") }
        }, sdp)
    }

    fun onRemoteIce(c: IceCandidate) {
        val p = pc
        if (p == null || !remoteSdpSet) queuedIce.add(c)
        else try { p.addIceCandidate(c) } catch (_: Exception) {}
    }

    fun setTargetQuality(q: String) {
        when (q) {
            "1080p" -> { maxBitrateBps = 8_000_000; maxFps = 30 }
            "low-latency" -> { maxBitrateBps = 2_000_000; maxFps = 30 }
            else -> { maxBitrateBps = 5_000_000; maxFps = AgentConfig.CAPTURE_FPS }
        }
        applyBitrate()
    }

    private fun applyBitrate() {
        val sender = pc?.senders?.firstOrNull { it.track()?.kind() == "video" } ?: return
        try {
            val params = sender.parameters
            params.degradationPreference = RtpParameters.DegradationPreference.MAINTAIN_RESOLUTION
            params.encodings.forEach { enc ->
                enc.scaleResolutionDownBy = 1.0
                enc.maxBitrateBps = maxBitrateBps
                enc.minBitrateBps = 700_000
                enc.maxFramerate = maxFps
            }
            sender.parameters = params
        } catch (_: Exception) {}
    }

    fun close() {
        remoteSdpSet = false
        queuedIce.clear()
        try { pc?.close() } catch (_: Exception) {}
        try { pc?.dispose() } catch (_: Exception) {}
        pc = null
    }

    private open class NoopSdp : SdpObserver {
        override fun onCreateSuccess(p0: SessionDescription?) {}
        override fun onSetSuccess() {}
        override fun onCreateFailure(p0: String?) {}
        override fun onSetFailure(p0: String?) {}
    }
}
