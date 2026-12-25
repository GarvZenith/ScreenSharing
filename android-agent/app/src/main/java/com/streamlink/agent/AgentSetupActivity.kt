package com.streamlink.agent

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.widget.*
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat

class AgentSetupActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val root = ScrollView(this).apply { setBackgroundColor(0xFF090E1A.toInt()) }
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 64, 48, 48)
        }
        root.addView(box)

        val title = TextView(this).apply {
            text = "StreamLink Background Service"
            textSize = 20f
            setTextColor(0xFF38BDF8.toInt())
        }
        val codeView = TextView(this).apply {
            text = "Device ID: ${AgentConfig.getPermanentCode(this@AgentSetupActivity)}"
            textSize = 15f
            setTextColor(0xFFF1F5F9.toInt())
            setPadding(0, 16, 0, 24)
        }
        val etFleet = EditText(this).apply {
            hint = "Fleet Key (e.g. STREAMLINK-HOME)"
            setText(AgentConfig.getFleetKey(this@AgentSetupActivity))
            setTextColor(0xFFFFFFFF.toInt())
            setHintTextColor(0xFF94A3B8.toInt())
        }
        val etServer = EditText(this).apply {
            hint = "Server URL"
            setText(AgentConfig.getServerUrl(this@AgentSetupActivity))
            setTextColor(0xFFFFFFFF.toInt())
            setHintTextColor(0xFF94A3B8.toInt())
        }
        val btnStartSvc = Button(this).apply {
            text = "Save & Start Background Service"
            setOnClickListener {
                AgentConfig.save(
                    this@AgentSetupActivity,
                    serverUrl = etServer.text.toString(),
                    fleetKey = etFleet.text.toString()
                )
                val svc = Intent(this@AgentSetupActivity, AgentForegroundService::class.java)
                    .putExtra("fleetKey", AgentConfig.getFleetKey(this@AgentSetupActivity))
                    .putExtra("serverUrl", AgentConfig.getServerUrl(this@AgentSetupActivity))
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) startForegroundService(svc) else startService(svc)
                Toast.makeText(this@AgentSetupActivity, "Background service active in Fleet ${AgentConfig.getFleetKey(this@AgentSetupActivity)}", Toast.LENGTH_SHORT).show()
            }
        }
        val btnProj = Button(this).apply {
            text = "Grant Screen Projection Permission"
            setOnClickListener { startActivity(Intent(this@AgentSetupActivity, AgentProjectionActivity::class.java)) }
        }
        val btnAcc = Button(this).apply {
            text = "Enable Accessibility Service"
            setOnClickListener { startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) }
        }
        val btnBat = Button(this).apply {
            text = "Ignore Battery Optimization"
            setOnClickListener {
                val pm = getSystemService(POWER_SERVICE) as PowerManager
                if (!pm.isIgnoringBatteryOptimizations(packageName)) {
                    startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
                }
            }
        }

        listOf(title, codeView, etFleet, etServer, btnStartSvc, btnProj, btnAcc, btnBat).forEach { box.addView(it) }
        setContentView(root)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 101)
        }

        val svc = Intent(this, AgentForegroundService::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) startForegroundService(svc) else startService(svc)
    }
}
