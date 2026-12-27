package com.streamlink.agent

import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.hypot

class AgentInputController(
    @Volatile var screenW: Int,
    @Volatile var screenH: Int
) {
    private var startX = 0f
    private var startY = 0f
    private var lastX = 0f
    private var lastY = 0f
    private var moved = false
    private var downTime = 0L
    private var cursorX = screenW / 2f
    private var cursorY = screenH / 2f
    private var lastScrollTime = 0L

    fun handle(e: JSONObject) {
        when (e.optString("type")) {
            "mousemove_rel" -> {
                cursorX = (cursorX + e.optDouble("dx", 0.0).toFloat()).coerceIn(0f, maxOf(1f, screenW.toFloat()))
                cursorY = (cursorY + e.optDouble("dy", 0.0).toFloat()).coerceIn(0f, maxOf(1f, screenH.toFloat()))
            }
            "mousedown", "touchstart" -> {
                val x = px(e); val y = py(e)
                moved = false; startX = x; startY = y; lastX = x; lastY = y
                downTime = System.currentTimeMillis()
            }
            "mousemove", "touchmove" -> {
                val x = px(e); val y = py(e)
                if (hypot((x - startX).toDouble(), (y - startY).toDouble()) > 25f) moved = true
                lastX = x; lastY = y
            }
            "mouseup", "touchend" -> {
                val x = px(e); val y = py(e)
                val dt = System.currentTimeMillis() - downTime
                if (!moved && dt < 450L) {
                    AgentAccessibilityService.instance?.tap(x, y)
                } else if (!moved) {
                    // Long-press hold on touch
                    AgentAccessibilityService.instance?.swipe(startX, startY, startX, startY + 1f, dt.coerceIn(500L, 1200L))
                } else {
                    AgentAccessibilityService.instance?.swipe(startX, startY, x, y, dt.coerceIn(100L, 900L))
                }
            }
            "click", "dblclick" -> AgentAccessibilityService.instance?.tap(px(e), py(e))
            "scroll" -> {
                val dy = e.optDouble("deltaY", 0.0)
                val now = System.currentTimeMillis()
                if (abs(dy) >= 2.0 && now - lastScrollTime >= 140L) {
                    lastScrollTime = now
                    val cx = screenW / 2f; val cy = screenH / 2f
                    val dist = (screenH * 0.25f).coerceIn(220f, 520f)
                    AgentAccessibilityService.instance?.swipe(cx, cy, cx, if (dy > 0) cy - dist else cy + dist, 200L)
                }
            }
            "text" -> {
                val txt = e.optString("text")
                if (txt.isNotEmpty()) AgentAccessibilityService.instance?.setText(txt)
            }
            "keydown" -> {
                when (e.optString("key")) {
                    "Backspace" -> AgentAccessibilityService.instance?.backspace()
                    "Escape", "BrowserBack" -> AgentAccessibilityService.instance?.nav("back")
                    else -> {
                        val k = e.optString("key")
                        if (k.length == 1 && !e.optBoolean("ctrlKey") && !e.optBoolean("altKey")) {
                            AgentAccessibilityService.instance?.setText(k)
                        }
                    }
                }
            }
            "nav" -> AgentAccessibilityService.instance?.nav(e.optString("action"))
        }
    }

    private fun px(e: JSONObject): Float {
        if (!e.has("xPercent")) return cursorX
        val v = (e.optDouble("xPercent", 0.0).coerceIn(0.0, 1.0) * screenW).toFloat()
        cursorX = v
        return v
    }

    private fun py(e: JSONObject): Float {
        if (!e.has("yPercent")) return cursorY
        val v = (e.optDouble("yPercent", 0.0).coerceIn(0.0, 1.0) * screenH).toFloat()
        cursorY = v
        return v
    }
}
