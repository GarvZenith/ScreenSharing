package com.streamlink.agent

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread

/**
 * Background auto-updater for StreamLink Android Agent APK.
 * Checks ${serverUrl}/api/version ("agent") with fallback to GitHub Releases.
 * - If Shizuku is granted, silently installs via `pm install -r` (MY_PACKAGE_REPLACED restarts service).
 * - Otherwise downloads the APK cleanly and posts a tap-to-install notification via FileProvider.
 */
object AgentAutoUpdater {
    private const val TAG = "AgentUpdater"
    private const val CHANNEL_ID = "streamlink_agent_updates"
    private const val NOTIF_ID = 4202
    private const val GITHUB_LATEST_API = "https://api.github.com/repos/GarvZenith/ScreenSharing/releases/latest"
    private val checking = AtomicBoolean(false)

    data class UpdateInfo(val versionCode: Int, val versionName: String, val downloadUrl: String)

    fun getCurrentVersionCode(ctx: Context): Int = try {
        val pi = ctx.packageManager.getPackageInfo(ctx.packageName, 0)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) pi.longVersionCode.toInt()
        else @Suppress("DEPRECATION") pi.versionCode
    } catch (_: Exception) { 0 }

    private fun httpGetString(urlStr: String, timeoutMs: Int = 12000): String {
        val conn = URL(urlStr).openConnection() as HttpURLConnection
        conn.connectTimeout = timeoutMs
        conn.readTimeout = timeoutMs
        conn.instanceFollowRedirects = true
        conn.setRequestProperty("User-Agent", "StreamLink-Agent-Updater/1.2")
        try {
            val code = conn.responseCode
            if (code !in 200..299) throw RuntimeException("HTTP $code")
            return conn.inputStream.bufferedReader().use { it.readText() }
        } finally {
            conn.disconnect()
        }
    }

    private fun fetchLatestInfo(ctx: Context): UpdateInfo? {
        val serverUrl = AgentConfig.getServerUrl(ctx)
        // 1. Primary: signaling server /api/version -> agent
        try {
            val obj = JSONObject(httpGetString("$serverUrl/api/version"))
            val agent = obj.optJSONObject("agent")
            if (agent != null) {
                val vc = agent.optInt("versionCode", 0)
                val vn = agent.optString("versionName", "")
                val url = agent.optString("downloadUrl", "")
                if (vc > 0 && url.startsWith("http")) {
                    return UpdateInfo(vc, vn, url)
                }
            }
        } catch (e: Exception) {
            Log.d(TAG, "Server version check failed: ${e.message}")
        }

        // 2. Fallback: GitHub Releases latest -> streamlink-agent.apk
        try {
            val rel = JSONObject(httpGetString(GITHUB_LATEST_API))
            val tag = rel.optString("tag_name", "").removePrefix("v")
            val assets = rel.optJSONArray("assets") ?: return null
            for (i in 0 until assets.length()) {
                val a = assets.getJSONObject(i)
                if (a.optString("name").equals("streamlink-agent.apk", ignoreCase = true)) {
                    val dl = a.optString("browser_download_url", "")
                    if (dl.startsWith("http")) {
                        // Treat tag numeric bump as higher versionCode than current
                        val cur = getCurrentVersionCode(ctx)
                        return UpdateInfo(cur + 1, tag, dl)
                    }
                }
            }
        } catch (e: Exception) {
            Log.d(TAG, "GitHub release check failed: ${e.message}")
        }
        return null
    }

    private fun isValidApkZip(file: File): Boolean {
        if (!file.exists() || file.length() < 512 * 1024L) return false
        return try {
            val buf = ByteArray(2)
            file.inputStream().use { it.read(buf) == 2 && buf[0] == 'P'.code.toByte() && buf[1] == 'K'.code.toByte() }
        } catch (_: Exception) { false }
    }

    private fun downloadApk(ctx: Context, urlStr: String, versionName: String): File? {
        val dir = File(ctx.cacheDir, "updates").apply { mkdirs() }
        val safeVer = versionName.replace(Regex("[^A-Za-z0-9._-]"), "_")
        val dest = File(dir, "streamlink-agent-$safeVer.apk")
        val conn = URL(urlStr).openConnection() as HttpURLConnection
        conn.connectTimeout = 15000
        conn.readTimeout = 60000
        conn.instanceFollowRedirects = true
        conn.setRequestProperty("User-Agent", "StreamLink-Agent-Updater/1.2")
        try {
            if (conn.responseCode !in 200..299) return null
            conn.inputStream.use { input ->
                FileOutputStream(dest).use { output -> input.copyTo(output) }
            }
            return if (isValidApkZip(dest)) dest else { dest.delete(); null }
        } catch (e: Exception) {
            Log.w(TAG, "APK download failed: ${e.message}")
            dest.delete()
            return null
        } finally {
            conn.disconnect()
        }
    }

    private fun postInstallNotification(ctx: Context, apkFile: File, versionName: String) {
        val mgr = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val ch = NotificationChannel(CHANNEL_ID, "StreamLink Updates", NotificationManager.IMPORTANCE_HIGH)
            mgr.createNotificationChannel(ch)
        }
        val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", apkFile)
        val installIntent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        val pi = PendingIntent.getActivity(
            ctx, 0, installIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val notif = NotificationCompat.Builder(ctx, CHANNEL_ID)
            .setContentTitle("StreamLink Service Update Ready (v$versionName)")
            .setContentText("Tap to install the latest background service update.")
            .setSmallIcon(android.R.drawable.stat_sys_download_done)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(pi)
            .build()
        mgr.notify(NOTIF_ID, notif)
    }

    fun checkAsync(ctx: Context) {
        if (!checking.compareAndSet(false, true)) return
        val appCtx = ctx.applicationContext
        thread(name = "AgentAutoUpdater") {
            try {
                val curCode = getCurrentVersionCode(appCtx)
                val info = fetchLatestInfo(appCtx) ?: return@thread
                if (info.versionCode <= curCode) return@thread
                Log.i(TAG, "Update found: v${info.versionName} (code ${info.versionCode} > $curCode)")
                val apk = downloadApk(appCtx, info.downloadUrl, info.versionName) ?: return@thread

                // Prefer silent install via Shizuku when permission is already granted
                if (AgentShizukuInjector.isAvailable()) {
                    try {
                        val safePath = apk.absolutePath.replace("'", "'\\''")
                        AgentShizukuInjector.rawCommand("pm install -r '$safePath'")
                        Log.i(TAG, "Triggered silent Shizuku pm install for v${info.versionName}")
                        return@thread
                    } catch (e: Exception) {
                        Log.w(TAG, "Silent Shizuku install failed, falling back to notification: ${e.message}")
                    }
                }
                postInstallNotification(appCtx, apk, info.versionName)
            } catch (e: Exception) {
                Log.w(TAG, "Update check error: ${e.message}")
            } finally {
                checking.set(false)
            }
        }
    }
}
