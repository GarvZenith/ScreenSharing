package com.streamlink.agent

import android.view.KeyEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AgentUnitTest {
    @Test
    fun alignedDimensionsSwapLandscapeCaps() {
        val (w, h) = AgentDimensionHelper.computeAlignedSize(2400, 1080, 720, 1560)
        assertEquals(0, w % 16)
        assertEquals(0, h % 16)
        assertTrue(w > h)
    }

    @Test
    fun alignedDimensionsPortraitMinimum16() {
        val (w, h) = AgentDimensionHelper.computeAlignedSize(1080, 2400, 720, 1600)
        assertEquals(0, w % 16)
        assertEquals(0, h % 16)
        assertTrue(h > w)
    }

    @Test
    fun agentInputControllerMapsKeyboardCodes() {
        val ctrl = AgentInputController(1080, 2400)
        val m = AgentInputController::class.java.getDeclaredMethod("keyCode", String::class.java, String::class.java)
        m.isAccessible = true
        assertEquals(KeyEvent.KEYCODE_ENTER, m.invoke(ctrl, "Enter", "Enter"))
        assertEquals(KeyEvent.KEYCODE_DEL, m.invoke(ctrl, "Backspace", "Backspace"))
        assertEquals(KeyEvent.KEYCODE_DPAD_UP, m.invoke(ctrl, "ArrowUp", "ArrowUp"))
        assertEquals(KeyEvent.KEYCODE_MOVE_HOME, m.invoke(ctrl, "Home", "Home"))
        assertNull(m.invoke(ctrl, "KeyA", "a"))
    }
}
