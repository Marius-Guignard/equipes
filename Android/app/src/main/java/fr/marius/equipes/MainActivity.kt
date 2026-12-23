package fr.marius.equipes

import android.Manifest
import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.Intent
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import android.webkit.JavascriptInterface
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.os.Environment
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader

// Équipes pour Android : la même appli que sur l'ordinateur, dans une fenêtre web,
// qui se connecte au serveur d'Équipes (sur ton PC, même wifi, ou en ligne plus tard).
class MainActivity : AppCompatActivity() {
    companion object {
        @Volatile var visible = false
        // l'écran est chargé depuis le site (à jour à chaque « Publier Équipes »)…
        const val REMOTE = "https://marius-guignard.github.io/equipes/Android/app/src/main/assets/renderer/index.html"
        // …et, hors connexion, depuis la copie rangée dans l'appli
        const val LOCAL = "https://appassets.androidplatform.net/assets/renderer/index.html"
    }
    private var pageChargee = false

    inner class Bridge {
        @JavascriptInterface fun save(server: String, pre: String, token: String) {
            getSharedPreferences("eq", Context.MODE_PRIVATE).edit()
                .putString("server", server).putString("pre", pre).putString("token", token).apply()
            ConnexionService.demarrer(this@MainActivity)
        }
        @JavascriptInterface fun clear() {
            getSharedPreferences("eq", Context.MODE_PRIVATE).edit().clear().apply()
            stopService(Intent(this@MainActivity, ConnexionService::class.java))
        }
    }

    private fun injecterAppel(i: Intent?) {
        val from = i?.getStringExtra("from") ?: return
        val name = i.getStringExtra("name") ?: from
        val kind = i.getStringExtra("kind") ?: "audio"
        val ts = i.getLongExtra("ts", System.currentTimeMillis())
        val js = "window.__inv={from:${org.json.JSONObject.quote(from)},name:${org.json.JSONObject.quote(name)},kind:${org.json.JSONObject.quote(kind)},ts:$ts};"
        web.evaluateJavascript(js, null)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        // la page est déjà ouverte : on la recharge pour qu'elle se reconnecte et sonne
        web.reload()
    }

    override fun onStart() { super.onStart(); visible = true }
    override fun onStop() { super.onStop(); visible = false }

    private lateinit var web: WebView
    private var pendingPermission: PermissionRequest? = null
    private var fileCallback: ValueCallback<Array<Uri>>? = null

    private val askPermissions =
        registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { res ->
            val req = pendingPermission ?: return@registerForActivityResult
            pendingPermission = null
            val ok = ArrayList<String>()
            for (r in req.resources) {
                if (r == PermissionRequest.RESOURCE_AUDIO_CAPTURE && res[Manifest.permission.RECORD_AUDIO] == true) ok.add(r)
                if (r == PermissionRequest.RESOURCE_VIDEO_CAPTURE && res[Manifest.permission.CAMERA] == true) ok.add(r)
            }
            if (ok.isEmpty()) req.deny() else req.grant(ok.toTypedArray())
        }

    private val pickFile =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
            val cb = fileCallback ?: return@registerForActivityResult
            fileCallback = null
            val data = r.data
            val uris: Array<Uri>? = when {
                r.resultCode != RESULT_OK || data == null -> null
                data.clipData != null -> Array(data.clipData!!.itemCount) { data.clipData!!.getItemAt(it).uri }
                data.data != null -> arrayOf(data.data!!)
                else -> null
            }
            cb.onReceiveValue(uris)
        }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val loader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        web = WebView(this)
        val root = FrameLayout(this)
        root.addView(web, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setContentView(root)
        // laisse la place à la barre du haut et à la barre de navigation
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val b = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime())
            v.setPadding(b.left, b.top, b.right, b.bottom)
            insets
        }

        web.addJavascriptInterface(Bridge(), "AndroidBridge")
        // relance le service d'appels si on est déjà connecté
        try {
            val sp0 = getSharedPreferences("eq", Context.MODE_PRIVATE)
            if (sp0.getString("token", null) != null) ConnexionService.demarrer(this)
        } catch (e: Exception) { }
        // Android 14+ : autorisation des appels plein écran
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                val nm0 = getSystemService(android.app.NotificationManager::class.java)
                if (!nm0.canUseFullScreenIntent())
                    startActivity(Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:$packageName")))
            }
        } catch (e: Exception) { }
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 7)
        try {
            val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
            if (!pm.isIgnoringBatteryOptimizations(packageName))
                startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
        } catch (e: Exception) { }
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            // la page est en https (interne), le serveur d'Équipes en ws:// sur le réseau local
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
        }
        CookieManager.getInstance().setAcceptCookie(true)

        web.webChromeClient = object : WebChromeClient() {
            // micro et caméra pour les appels
            override fun onPermissionRequest(request: PermissionRequest) {
                runOnUiThread {
                    val need = ArrayList<String>()
                    for (r in request.resources) {
                        if (r == PermissionRequest.RESOURCE_AUDIO_CAPTURE &&
                            checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) need.add(Manifest.permission.RECORD_AUDIO)
                        if (r == PermissionRequest.RESOURCE_VIDEO_CAPTURE &&
                            checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) need.add(Manifest.permission.CAMERA)
                    }
                    if (need.isEmpty()) {
                        request.grant(request.resources.filter {
                            it == PermissionRequest.RESOURCE_AUDIO_CAPTURE || it == PermissionRequest.RESOURCE_VIDEO_CAPTURE
                        }.toTypedArray())
                    } else {
                        pendingPermission = request
                        askPermissions.launch(need.toTypedArray())
                    }
                }
            }

            // fichiers joints et sonneries MP3
            override fun onShowFileChooser(
                view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams
            ): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = callback
                return try {
                    pickFile.launch(params.createIntent()); true
                } catch (e: Exception) {
                    fileCallback = null; false
                }
            }
        }

        // téléchargement d'un fichier reçu
        web.setDownloadListener { url, ua, disp, mime, _ ->
            try {
                val name = URLUtil.guessFileName(url, disp, mime)
                val rq = DownloadManager.Request(Uri.parse(url))
                    .setMimeType(mime)
                    .addRequestHeader("User-Agent", ua)
                    .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                    .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
                (getSystemService(DOWNLOAD_SERVICE) as DownloadManager).enqueue(rq)
            } catch (e: Exception) {
                startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
            }
        }

        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                loader.shouldInterceptRequest(request.url)
            override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                injecterAppel(intent)
            }
            override fun onPageFinished(view: WebView, url: String?) { pageChargee = true }
            // pas de réseau, ou le site ne répond pas : on ouvre la copie de l'appli
            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: android.webkit.WebResourceError) {
                if (request.isForMainFrame && request.url.toString().startsWith("https://marius-guignard.github.io/")) view.loadUrl(LOCAL)
            }
            override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, resp: WebResourceResponse) {
                if (request.isForMainFrame && resp.statusCode >= 400 && request.url.toString().startsWith("https://marius-guignard.github.io/")) view.loadUrl(LOCAL)
            }
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val h = request.url.host ?: return true
                if (h == "appassets.androidplatform.net" || h == "marius-guignard.github.io") return false
                try { startActivity(Intent(Intent.ACTION_VIEW, request.url)) } catch (e: Exception) { }
                return true
            }
        }
        if (savedInstanceState != null) web.restoreState(savedInstanceState)
        else {
            web.loadUrl(REMOTE)
            // site trop lent : au bout de 10 secondes, on ouvre la copie de l'appli
            android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({ if (!pageChargee) web.loadUrl(LOCAL) }, 10000)
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (web.canGoBack()) web.goBack() else super.onBackPressed()
    }
}
