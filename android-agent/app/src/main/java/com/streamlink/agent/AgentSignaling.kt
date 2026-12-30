package com.streamlink.agent

import io.socket.client.Ack
import io.socket.client.IO
import io.socket.client.Socket
import org.json.JSONArray
import org.json.JSONObject
import org.webrtc.IceCandidate
import org.webrtc.SessionDescription
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

class AgentSignaling(private val serverUrl: String, private val listener: Listener) {

    interface Listener {
        fun onConnected()
        fun onDisconnected()
        fun onStartShareRequested(requesterName: String, quality: String)
        fun onViewerConnected(viewerId: String, deviceType: String, quality: String)
        fun onRemoteAnswer(senderId: String, sdp: SessionDescription)
        fun onRemoteIce(senderId: String, candidate: IceCandidate)
        fun onViewerDisconnected(viewerId: String)
        fun onQualityPreference(quality: String)
        fun onRelayInput(senderId: String, eventData: JSONObject)
    }

    private var socket: Socket? = null
    private var keepAlive: Thread? = null
    @Volatile var roomId: String? = null
        private set

    fun connect() {
        thread {
            // Pre-wake sleeping Render / cloud host before Socket.IO connects
            try {
                val c = (URL("$serverUrl/health").openConnection() as HttpURLConnection).apply {
                    connectTimeout = 8000; readTimeout = 8000; requestMethod = "GET"
                }
                c.responseCode
                c.disconnect()
            } catch (_: Exception) {}

            val opts = IO.Options().apply {
                transports = arrayOf("polling", "websocket")
                timeout = 45000
                reconnection = true
                reconnectionAttempts = Int.MAX_VALUE
                reconnectionDelay = 2000
            }
            val s = IO.socket(serverUrl, opts)
            socket = s

            s.on(Socket.EVENT_CONNECT) { listener.onConnected(); startKeepAlive() }
            s.on(Socket.EVENT_DISCONNECT) { listener.onDisconnected(); stopKeepAlive() }
            s.on("fleet-start-share") { a ->
                val o = a.getOrNull(0) as? JSONObject
                listener.onStartShareRequested(
                    o?.optString("requesterName", "Remote") ?: "Remote",
                    o?.optString("quality", "720p") ?: "720p"
                )
            }
            s.on("viewer-connected") { a ->
                val o = a.getOrNull(0) as? JSONObject ?: return@on
                listener.onViewerConnected(
                    o.optString("viewerId"),
                    o.optString("deviceType", "Remote"),
                    o.optString("quality", "720p")
                )
            }
            s.on("signal-answer") { a ->
                val o = a.getOrNull(0) as? JSONObject ?: return@on
                val sender = o.optString("senderId")
                val ans = o.optJSONObject("answer") ?: return@on
                listener.onRemoteAnswer(sender, SessionDescription(SessionDescription.Type.ANSWER, ans.optString("sdp")))
            }
            s.on("signal-ice") { a ->
                val o = a.getOrNull(0) as? JSONObject ?: return@on
                val sender = o.optString("senderId")
                val c = o.optJSONObject("candidate") ?: return@on
                if (c.has("candidate") && !c.isNull("candidate")) {
                    listener.onRemoteIce(
                        sender,
                        IceCandidate(if (c.isNull("sdpMid")) "" else c.optString("sdpMid", ""), c.optInt("sdpMLineIndex", 0), c.getString("candidate"))
                    )
                }
            }
            s.on("viewer-disconnected") { a ->
                val o = a.getOrNull(0) as? JSONObject
                listener.onViewerDisconnected(o?.optString("viewerId") ?: "")
            }
            s.on("quality-preference") { a ->
                val o = a.getOrNull(0) as? JSONObject ?: return@on
                listener.onQualityPreference(o.optString("quality", "720p"))
            }
            s.on("remote-input-event") { a ->
                val o = a.getOrNull(0) as? JSONObject ?: return@on
                val ed = o.optJSONObject("eventData") ?: return@on
                listener.onRelayInput(o.optString("senderId"), ed)
            }
            s.connect()
        }
    }

    fun registerFleet(fleetKey: String, deviceId: String, deviceName: String, osVersion: String, resolution: String, sharing: Boolean, hasAcc: Boolean, hasShizuku: Boolean = false) {
        val caps = JSONArray().put("host").put("agent").put("clipboard").put("file-transfer")
        if (hasAcc) caps.put("accessibility")
        if (hasShizuku) caps.put("shizuku")
        val displays = JSONArray().put(JSONObject().put("index", 0).put("label", "Phone Screen ($resolution)"))
        val payload = JSONObject()
            .put("fleetKey", fleetKey)
            .put("deviceId", deviceId)
            .put("deviceName", deviceName)
            .put("platform", "android")
            .put("role", "agent")
            .put("sharing", sharing)
            .put("roomId", deviceId)
            .put("osVersion", osVersion)
            .put("capabilities", caps)
            .put("displays", displays)
        socket?.emit("fleet-register", payload)
    }

    fun updateFleetSharing(sharing: Boolean, deviceId: String) {
        socket?.emit("fleet-update", JSONObject().put("deviceId", deviceId).put("sharing", sharing).put("roomId", deviceId))
    }

    fun createRoom(deviceName: String, requestedId: String, cb: (Boolean, String?) -> Unit) {
        val payload = JSONObject()
            .put("deviceType", "Android Agent Service")
            .put("deviceName", deviceName)
            .put("roomId", requestedId)
        socket?.emit("create-room", payload, Ack { res ->
            val r = res.getOrNull(0) as? JSONObject
            if (r?.optBoolean("success") == true) {
                roomId = r.getString("roomId")
                cb(true, roomId)
            } else cb(false, null)
        })
    }

    fun stopHosting() {
        val rid = roomId ?: return
        socket?.emit("stop-hosting", JSONObject().put("roomId", rid).put("reason", "AGENT_STOPPED"))
        roomId = null
    }

    fun sendOffer(targetId: String, sdp: SessionDescription) {
        socket?.emit("signal-offer", JSONObject().put("targetId", targetId).put("offer", JSONObject().put("type", sdp.type.canonicalForm()).put("sdp", sdp.description)))
    }

    fun sendIce(targetId: String, c: IceCandidate) {
        socket?.emit("signal-ice", JSONObject().put("targetId", targetId).put("candidate", JSONObject().put("candidate", c.sdp).put("sdpMid", c.sdpMid).put("sdpMLineIndex", c.sdpMLineIndex)))
    }

    private fun startKeepAlive() {
        stopKeepAlive()
        keepAlive = Thread {
            try {
                while (!Thread.currentThread().isInterrupted) {
                    Thread.sleep(15000)
                    socket?.emit("keep-alive-ping")
                }
            } catch (_: InterruptedException) {}
        }.also { it.isDaemon = true; it.start() }
    }

    private fun stopKeepAlive() { keepAlive?.interrupt(); keepAlive = null }

    fun disconnect() {
        stopKeepAlive()
        socket?.disconnect()
        socket?.off()
        socket = null
    }
}
