package com.streamlink.agent

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.view.Surface
import org.webrtc.CapturerObserver
import org.webrtc.SurfaceTextureHelper
import org.webrtc.ThreadUtils
import org.webrtc.VideoCapturer

object AgentDimensionHelper {
    fun computeAlignedSize(screenW: Int, screenH: Int, maxW: Int, maxH: Int): Pair<Int, Int> {
        val sw = maxOf(16, screenW)
        val sh = maxOf(16, screenH)
        val capW = if (sw > sh && maxW < maxH) maxH else maxW
        val capH = if (sw > sh && maxW < maxH) maxW else maxH
        val scale = minOf(capW.toFloat() / sw, capH.toFloat() / sh, 1f)
        val w = maxOf(16, ((sw * scale).toInt() / 16) * 16)
        val h = maxOf(16, ((sh * scale).toInt() / 16) * 16)
        return Pair(w, h)
    }
}

class SafeScreenCapturer(
    private val permissionData: Intent,
    private val densityDpi: Int,
    private val onProjectionStopped: () -> Unit
) : VideoCapturer {
    private var surfaceTextureHelper: SurfaceTextureHelper? = null
    private var capturerObserver: CapturerObserver? = null
    private var mediaProjectionManager: MediaProjectionManager? = null
    private var mediaProjection: MediaProjection? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var captureSurface: Surface? = null
    @Volatile private var isDisposed = false
    @Volatile private var minFrameIntervalNs = 30_000_000L
    private var lastFrameNs = 0L

    private val projectionCallback = object : MediaProjection.Callback() {
        override fun onStop() { onProjectionStopped() }
    }

    override fun initialize(helper: SurfaceTextureHelper, context: Context, observer: CapturerObserver) {
        surfaceTextureHelper = helper
        capturerObserver = observer
        mediaProjectionManager = context.getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
    }

    override fun startCapture(width: Int, height: Int, framerate: Int) {
        if (isDisposed) return
        minFrameIntervalNs = if (framerate > 0) (850_000_000L / framerate) else 28_000_000L
        val helper = surfaceTextureHelper ?: return
        val mp = mediaProjectionManager?.getMediaProjection(Activity.RESULT_OK, permissionData)
        if (mp == null) {
            capturerObserver?.onCapturerStarted(false)
            onProjectionStopped()
            return
        }
        mediaProjection = mp
        mp.registerCallback(projectionCallback, helper.handler)
        helper.setTextureSize(width, height)
        val surf = Surface(helper.surfaceTexture)
        captureSurface = surf
        virtualDisplay = mp.createVirtualDisplay(
            "StreamLinkAgentCapture", width, height, densityDpi,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, surf, null, null
        )
        helper.startListening { frame ->
            val now = System.nanoTime()
            if (now - lastFrameNs < minFrameIntervalNs) return@startListening
            lastFrameNs = now
            capturerObserver?.onFrameCaptured(frame)
        }
        capturerObserver?.onCapturerStarted(true)
    }

    override fun changeCaptureFormat(width: Int, height: Int, framerate: Int) {
        if (isDisposed) return
        minFrameIntervalNs = if (framerate > 0) (850_000_000L / framerate) else 28_000_000L
        val helper = surfaceTextureHelper ?: return
        helper.handler.post {
            if (isDisposed) return@post
            try {
                helper.setTextureSize(width, height)
                virtualDisplay?.resize(width, height, densityDpi)
            } catch (_: Exception) {}
        }
    }

    override fun stopCapture() {
        val helper = surfaceTextureHelper ?: return
        ThreadUtils.invokeAtFrontUninterruptibly(helper.handler) {
            helper.stopListening()
            capturerObserver?.onCapturerStopped()
            try { virtualDisplay?.release() } catch (_: Exception) {}
            virtualDisplay = null
            try { captureSurface?.release() } catch (_: Exception) {}
            captureSurface = null
            try { mediaProjection?.unregisterCallback(projectionCallback) } catch (_: Exception) {}
            try { mediaProjection?.stop() } catch (_: Exception) {}
            mediaProjection = null
        }
    }

    override fun dispose() { isDisposed = true }
    override fun isScreencast(): Boolean = true
}
