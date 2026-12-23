package fr.marius.equipes

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.util.concurrent.TimeUnit

// Reste connecté au serveur Équipes même quand l'appli est fermée,
// et ouvre l'appli (écran d'appel) quand un appel arrive.
class ConnexionService : Service() {
    private val client = OkHttpClient.Builder().pingInterval(20, TimeUnit.SECONDS).build()
    private var ws: WebSocket? = null
    private val main = Handler(Looper.getMainLooper())
    private var arret = false
    private var essais = 0
    private var wake: android.os.PowerManager.WakeLock? = null

    companion object {
        const val CANAL_SERVICE = "service"
        const val CANAL_APPEL = "appel"
        const val ID_SERVICE = 1
        const val ID_APPEL = 2
        fun demarrer(c: Context) {
            val i = Intent(c, ConnexionService::class.java)
            if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i) else c.startService(i)
        }
    }

    override fun onBind(i: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CANAL_SERVICE, "Connexion Équipes", NotificationManager.IMPORTANCE_MIN))
        val ch = NotificationChannel(CANAL_APPEL, "Appels entrants", NotificationManager.IMPORTANCE_HIGH)
        ch.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
            AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).build())
        ch.enableVibration(true)
        ch.vibrationPattern = longArrayOf(0, 800, 600, 800, 600)
        ch.setBypassDnd(true)
        ch.lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        nm.createNotificationChannel(ch)
        val n = NotificationCompat.Builder(this, CANAL_SERVICE)
            .setSmallIcon(R.mipmap.ic_launcher).setContentTitle("Équipes")
            .setContentText("Prêt à recevoir les appels").setOngoing(true).build()
        if (Build.VERSION.SDK_INT >= 34)
            startForeground(ID_SERVICE, n, android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        else startForeground(ID_SERVICE, n)
        val pm = getSystemService(Context.POWER_SERVICE) as android.os.PowerManager
        wake = pm.newWakeLock(android.os.PowerManager.PARTIAL_WAKE_LOCK, "equipes:ws").also { it.acquire() }
        connecter()
    }

    override fun onStartCommand(i: Intent?, f: Int, id: Int): Int = START_STICKY

    private fun connecter() {
        if (arret) return
        val sp = getSharedPreferences("eq", Context.MODE_PRIVATE)
        val url = sp.getString("server", null); val pre = sp.getString("pre", null); val tok = sp.getString("token", null)
        if (url == null || pre == null || tok == null) { stopSelf(); return }
        try {
            ws = client.newWebSocket(Request.Builder().url(url).build(), object : WebSocketListener() {
                override fun onOpen(w: WebSocket, r: Response) {
                    essais = 0
                    w.send(JSONObject().put("type", "resume").put("pre", pre).put("token", tok).toString())
                }
                override fun onMessage(w: WebSocket, text: String) { recu(text) }
                override fun onFailure(w: WebSocket, t: Throwable, r: Response?) { relancer() }
                override fun onClosed(w: WebSocket, code: Int, reason: String) { relancer() }
            })
        } catch (e: Exception) { relancer() }
    }

    private fun relancer() {
        if (arret) return
        essais++
        main.postDelayed({ connecter() }, minOf(30000L, 2000L * essais))
    }

    private fun recu(text: String) {
        try {
            val m = JSONObject(text)
            if (m.optString("type") == "resume_failed") { arret = true; stopSelf(); return }
            if (m.optString("type") != "rtc") return
            val d = m.optJSONObject("data") ?: return
            when (d.optString("t")) {
                "invite" -> if (!MainActivity.visible) main.post { sonner(m.optString("from"), m.optString("name"), d.optString("kind", "audio")) }
                "cancel", "end" -> main.post { getSystemService(NotificationManager::class.java).cancel(ID_APPEL) }
            }
        } catch (e: Exception) { }
    }

    private fun sonner(from: String, name: String, kind: String) {
        val i = Intent(this, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra("from", from).putExtra("name", name).putExtra("kind", kind).putExtra("ts", System.currentTimeMillis())
        val pi = PendingIntent.getActivity(this, 1, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val n = NotificationCompat.Builder(this, CANAL_APPEL)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(if (name.isEmpty()) from else name)
            .setContentText(if (kind == "video") "Appel vidéo entrant" else "Appel audio entrant")
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setFullScreenIntent(pi, true).setContentIntent(pi)
            .setOngoing(true).setAutoCancel(true).setTimeoutAfter(30000).build()
        n.flags = n.flags or Notification.FLAG_INSISTENT
        getSystemService(NotificationManager::class.java).notify(ID_APPEL, n)
        // ouvre directement l'appli (autorisé quand l'appli a un service au premier plan sur beaucoup de téléphones)
        try { startActivity(i) } catch (e: Exception) { }
    }

    override fun onDestroy() {
        arret = true
        ws?.cancel()
        wake?.let { if (it.isHeld) it.release() }
        super.onDestroy()
    }
}
