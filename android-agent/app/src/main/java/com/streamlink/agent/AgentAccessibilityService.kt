package com.streamlink.agent

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.graphics.Path
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo

class AgentAccessibilityService : AccessibilityService() {

    private val mainHandler = Handler(Looper.getMainLooper())

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {}
    override fun onInterrupt() {}

    override fun onDestroy() {
        if (instance === this) instance = null
        super.onDestroy()
    }

    fun tap(x: Float, y: Float) {
        val sx = x.coerceAtLeast(1f)
        val sy = y.coerceAtLeast(1f)
        val p = Path().apply { moveTo(sx, sy); lineTo(sx, sy + 1f) }
        dispatch(p, 0L, 50L)
    }

    fun swipe(x1: Float, y1: Float, x2: Float, y2: Float, durMs: Long = 220L) {
        val p = Path().apply { moveTo(x1.coerceAtLeast(1f), y1.coerceAtLeast(1f)); lineTo(x2.coerceAtLeast(1f), y2.coerceAtLeast(1f)) }
        dispatch(p, 0L, durMs.coerceIn(40L, 2000L))
    }

    private fun dispatch(path: Path, startMs: Long, durMs: Long) {
        val stroke = GestureDescription.StrokeDescription(path, startMs, durMs)
        val gesture = GestureDescription.Builder().addStroke(stroke).build()
        mainHandler.post {
            try { dispatchGesture(gesture, null, mainHandler) } catch (_: Exception) {}
        }
    }

    fun setText(text: String) {
        mainHandler.post {
            val root = rootInActiveWindow ?: return@post
            val focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: findEditable(root) ?: return@post
            val cur = focused.text?.toString() ?: ""
            val args = Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, cur + text) }
            focused.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
        }
    }

    fun backspace() {
        mainHandler.post {
            val root = rootInActiveWindow ?: return@post
            val focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: findEditable(root) ?: return@post
            val cur = focused.text?.toString() ?: ""
            if (cur.isNotEmpty()) {
                val args = Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, cur.dropLast(1)) }
                focused.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
            }
        }
    }

    private fun findEditable(node: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        if (node.isEditable && node.isFocusable) return node
        for (i in 0 until node.childCount) {
            val c = node.getChild(i) ?: continue
            val hit = findEditable(c)
            if (hit != null) return hit
        }
        return null
    }

    fun nav(action: String) {
        when (action) {
            "back" -> performGlobalAction(GLOBAL_ACTION_BACK)
            "home" -> performGlobalAction(GLOBAL_ACTION_HOME)
            "recents" -> performGlobalAction(GLOBAL_ACTION_RECENTS)
            "notifications" -> performGlobalAction(GLOBAL_ACTION_NOTIFICATIONS)
            "lock" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) performGlobalAction(GLOBAL_ACTION_LOCK_SCREEN)
        }
    }

    companion object {
        @Volatile var instance: AgentAccessibilityService? = null
        fun isRunning(): Boolean = instance != null
    }
}
