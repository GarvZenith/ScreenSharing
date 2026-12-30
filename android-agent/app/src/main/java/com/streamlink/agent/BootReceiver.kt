package com.streamlink.agent

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val act = intent?.action ?: return
        if (act == Intent.ACTION_BOOT_COMPLETED ||
            act == Intent.ACTION_LOCKED_BOOT_COMPLETED ||
            act == "android.intent.action.QUICKBOOT_POWERON" ||
            act == Intent.ACTION_MY_PACKAGE_REPLACED
        ) {
            val svc = Intent(context, AgentForegroundService::class.java)
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(svc)
                else context.startService(svc)
            } catch (_: Exception) {}
        }
    }
}
