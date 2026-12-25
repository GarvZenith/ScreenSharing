package com.streamlink.agent

import android.content.Context
import android.os.Build
import android.provider.Settings
import kotlin.math.abs

object AgentConfig {
    const val DEFAULT_SERVER_URL = "https://streamlink-server.onrender.com"
    const val DEFAULT_FLEET_KEY = "STREAMLINK-HOME"
    private const val PREFS = "streamlink_agent_prefs"
    private const val KEY_SERVER = "server_url"
    private const val KEY_FLEET = "fleet_key"
    private const val KEY_NAME = "device_name"

    const val CAPTURE_MAX_W = 544
    const val CAPTURE_MAX_H = 1200
    const val CAPTURE_FPS = 30
    const val MAX_BITRATE_BPS = 1_500_000

    fun getServerUrl(ctx: Context): String {
        val raw = ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getString(KEY_SERVER, DEFAULT_SERVER_URL)?.trim()?.trimEnd('/')
        return if (!raw.isNullOrEmpty()) raw else DEFAULT_SERVER_URL
    }

    fun getFleetKey(ctx: Context): String {
        val raw = ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getString(KEY_FLEET, DEFAULT_FLEET_KEY)?.trim()?.uppercase()
        return if (!raw.isNullOrEmpty()) raw else DEFAULT_FLEET_KEY
    }

    fun getDeviceName(ctx: Context): String {
        val raw = ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getString(KEY_NAME, "${Build.MODEL} (Service)")?.trim()
        return if (!raw.isNullOrEmpty()) raw else "${Build.MODEL} (Service)"
    }

    fun save(ctx: Context, serverUrl: String? = null, fleetKey: String? = null, deviceName: String? = null) {
        val ed = ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
        if (!serverUrl.isNullOrBlank()) {
            val s = serverUrl.trim().trimEnd('/')
            if (s.startsWith("http://") || s.startsWith("https://")) ed.putString(KEY_SERVER, s)
        }
        if (!fleetKey.isNullOrBlank()) ed.putString(KEY_FLEET, fleetKey.trim().uppercase())
        if (!deviceName.isNullOrBlank()) ed.putString(KEY_NAME, deviceName.trim())
        ed.apply()
    }

    fun getPermanentCode(ctx: Context): String {
        val aid = try {
            Settings.Secure.getString(ctx.contentResolver, Settings.Secure.ANDROID_ID)
        } catch (_: Exception) { null } ?: "agent_fallback"
        val sig = "${aid}_${Build.BOARD}_${Build.BRAND}_streamlink_agent"
        val code = 100000 + (abs(sig.hashCode()) % 900000)
        return code.toString()
    }
}
