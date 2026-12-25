package com.streamlink.agent

import org.junit.Assert.assertEquals
import org.junit.Test

class AgentUnitTest {
    @Test
    fun alignedDimensionsSwapLandscapeCaps() {
        val (w, h) = AgentDimensionHelper.computeAlignedSize(2400, 1080, 720, 1560)
        assertEquals(0, w % 16)
        assertEquals(0, h % 16)
        assert(w > h)
    }
}
