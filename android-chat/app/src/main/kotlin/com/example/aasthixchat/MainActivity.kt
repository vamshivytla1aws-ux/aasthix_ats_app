package com.example.aasthixchat

import android.Manifest
import android.annotation.SuppressLint
import android.app.DownloadManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.zIndex
import androidx.compose.ui.graphics.Color as ComposeColor
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import java.util.concurrent.TimeUnit

class MainActivity : ComponentActivity() {
  companion object {
    const val EXTRA_CONVERSATION_ID = "conversation_id"
    private const val TARGET_ORIGIN = "https://app.aasthix.com"
    private const val CHAT_ENTRY_URL = "$TARGET_ORIGIN/chat-app"
    private const val CHAT_SIGN_IN_URL = "$TARGET_ORIGIN/login?next=%2Fchat-app"
    private const val STARTUP_TIMEOUT_MS = 20_000L
    private const val VISIBILITY_CHECK_MS = 1_000L
    private val VISIBLE_SCREEN_SCRIPT = """
      (function () {
        var chat = location.pathname === '/chat-app';
        var selector = chat
          ? '[data-chat-visible], [data-chat-recovery], [role="status"] h1'
          : 'form input, [data-chat-recovery], [role="alert"]';
        return Array.prototype.some.call(document.querySelectorAll(selector), function (el) {
          var rect = el.getBoundingClientRect();
          var style = getComputedStyle(el);
          if (!(rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0 &&
            rect.top < innerHeight && rect.left < innerWidth && style.visibility === 'visible')) {
            return false;
          }
          var parent = el.parentElement;
          while (parent) {
            var ps = getComputedStyle(parent);
            if ((ps.overflowY === 'hidden' || ps.overflowY === 'auto' || ps.overflowY === 'scroll' || ps.overflowY === 'clip') &&
              parent.clientHeight <= 0) {
              return false;
            }
            parent = parent.parentElement;
          }
          return true;
        });
      })()
    """.trimIndent()
    private val IN_APP_PREFIXES = listOf(
      "/chat-app",
      "/login",
      "/employee/login",
      "/signup",
      "/invite/accept",
    )
  }

  private var webView: WebView? = null
  private var fileUploadCallback: ValueCallback<Array<Uri>>? = null
  private var loading by mutableStateOf(true)
  private var loadProblem by mutableStateOf<String?>(null)
  private var webViewGeneration by mutableStateOf(0)
  private var rendererAvailable by mutableStateOf(true)
  private var entryUrl = CHAT_ENTRY_URL
  private val uiHandler = Handler(Looper.getMainLooper())
  private var navigation = 0
  private var resumed = false
  private var lastVisibleAt = 0L
  private var visualCallbackPending = false
  private val checkVisibility = Runnable {
    webView?.let { checkScreen(it, navigation) }
  }
  private val startupTimeout = Runnable {
    showLoadProblem("Chat didn’t finish opening. Check your connection, then retry.")
  }

  private val fileChooserLauncher =
    registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
      val callback = fileUploadCallback
      fileUploadCallback = null
      if (callback == null) return@registerForActivityResult
      val uris = WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
      callback.onReceiveValue(uris)
    }

  private val notificationPermissionLauncher =
    registerForActivityResult(ActivityResultContracts.RequestPermission()) { _ -> }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)

    val darkBg = Color.parseColor("#0F141C")
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(darkBg),
      navigationBarStyle = SystemBarStyle.dark(darkBg),
    )

    ChatNotificationWorker.ensureChannel(this)
    requestNotificationPermissionIfNeeded()
    scheduleNotificationPolling()
    intent?.getIntExtra(EXTRA_CONVERSATION_ID, 0)?.takeIf { it > 0 }?.let { convId ->
      entryUrl = "$CHAT_ENTRY_URL?conversation=$convId"
    }

    onBackPressedDispatcher.addCallback(
      this,
      object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
          val wv = webView
          if (wv != null && wv.canGoBack()) {
            wv.goBack()
          } else {
            isEnabled = false
            onBackPressedDispatcher.onBackPressed()
          }
        }
      },
    )

    setContent {
      var showOptions by remember { mutableStateOf(false) }
      Column(
        modifier = Modifier
          .fillMaxSize()
          .background(ComposeColor(0xFF0F141C))
          .systemBarsPadding()
          .imePadding(),
      ) {
        Row(
          modifier = Modifier.fillMaxWidth().height(40.dp).padding(horizontal = 12.dp),
          horizontalArrangement = Arrangement.SpaceBetween,
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Text("Aasthix Chat", color = ComposeColor(0xFFE8EEF5), fontSize = 15.sp, fontWeight = FontWeight.Bold)
          Box {
            TextButton(onClick = { showOptions = true }) {
              Text("Options", color = ComposeColor(0xFF5EEAD4), fontSize = 13.sp)
            }
            DropdownMenu(expanded = showOptions, onDismissRequest = { showOptions = false }) {
              DropdownMenuItem(text = { Text("Reload chat") }, onClick = {
                showOptions = false
                openChat(CHAT_ENTRY_URL)
              })
              DropdownMenuItem(text = { Text("Open chat in browser") }, onClick = {
                showOptions = false
                openExternalUri(Uri.parse(CHAT_ENTRY_URL))
              })
            }
          }
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
        if (rendererAvailable) key(webViewGeneration) {
          AndroidView(
            modifier = Modifier.fillMaxSize(),
            factory = { ctx ->
              createConfiguredWebView(ctx).also { created ->
                webView = created
                created.post {
                  if (webView === created) created.loadUrl(entryUrl)
                }
              }
            },
            update = { view ->
              val lp = view.layoutParams
              if (lp == null || lp.width != ViewGroup.LayoutParams.MATCH_PARENT || lp.height != ViewGroup.LayoutParams.MATCH_PARENT) {
                view.layoutParams = ViewGroup.LayoutParams(
                  ViewGroup.LayoutParams.MATCH_PARENT,
                  ViewGroup.LayoutParams.MATCH_PARENT,
                )
              }
            },
            onRelease = { released ->
              if (webView === released) webView = null
              released.destroy()
            },
          )
        }

        if (loading || loadProblem != null) {
          Column(
            modifier = Modifier
              .fillMaxSize()
              .zIndex(1f)
              .background(ComposeColor(0xFF0F141C))
              .padding(24.dp),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally,
          ) {
            Image(
              painter = painterResource(R.drawable.chat_brand_mark),
              contentDescription = null,
              modifier = Modifier.size(84.dp),
            )
            if (loadProblem == null) {
              CircularProgressIndicator(color = ComposeColor(0xFF14B8A6))
              Spacer(modifier = Modifier.height(18.dp))
            }
            Text(
              text = if (loadProblem == null) "Opening Aasthix Chat…" else "Aasthix Chat couldn’t open",
              color = ComposeColor(0xFFE8EEF5),
              fontSize = 20.sp,
              fontWeight = FontWeight.Bold,
            )
            loadProblem?.let { problem ->
              Spacer(modifier = Modifier.height(8.dp))
              Text(problem, color = ComposeColor(0xFF94A3B8), fontSize = 14.sp)
            }
            Spacer(modifier = Modifier.height(20.dp))
            Button(
              onClick = { openChat(CHAT_ENTRY_URL) },
              colors = ButtonDefaults.buttonColors(
                containerColor = ComposeColor(0xFF14B8A6),
                contentColor = ComposeColor.White,
              ),
            ) {
              Text("Retry")
            }
            if (loadProblem != null) {
              Button(onClick = { openChat(CHAT_SIGN_IN_URL) }) { Text("Sign in again") }
              Button(onClick = { openExternalUri(Uri.parse(CHAT_ENTRY_URL)) }) { Text("Open chat in browser") }
            }
          }
        }
        }
      }
    }
  }

  private fun openChat(url: String) {
    entryUrl = url
    loadProblem = null
    loading = true
    watchStartup()
    val currentView = webView
    if (currentView == null) {
      webViewGeneration++
      rendererAvailable = true
    } else {
      currentView.stopLoading()
      currentView.loadUrl(url)
    }
  }

  private fun showLoadProblem(message: String) {
    uiHandler.removeCallbacks(startupTimeout)
    uiHandler.removeCallbacks(checkVisibility)
    navigation++
    loadProblem = message
    loading = false
  }

  private fun watchStartup() {
    lastVisibleAt = SystemClock.elapsedRealtime()
    visualCallbackPending = false
    uiHandler.removeCallbacks(startupTimeout)
    if (resumed) uiHandler.postDelayed(startupTimeout, STARTUP_TIMEOUT_MS)
    scheduleScreenCheck()
  }

  private fun scheduleScreenCheck(delay: Long = VISIBILITY_CHECK_MS) {
    uiHandler.removeCallbacks(checkVisibility)
    if (resumed && loadProblem == null) uiHandler.postDelayed(checkVisibility, delay)
  }

  private fun checkScreen(view: WebView, expectedNavigation: Int) {
    if (!resumed || view !== webView || navigation != expectedNavigation || loadProblem != null) return
    if (!loading && SystemClock.elapsedRealtime() - lastVisibleAt >= STARTUP_TIMEOUT_MS) {
      showLoadProblem("The chat screen stopped responding. Retry or open chat in your browser.")
      return
    }
    if (view.url?.let { isAllowedInAppUri(Uri.parse(it)) } != true) {
      scheduleScreenCheck()
      return
    }
    scheduleScreenCheck()
    view.evaluateJavascript(VISIBLE_SCREEN_SCRIPT) { rendered ->
      if (!resumed || view !== webView || navigation != expectedNavigation || loadProblem != null) return@evaluateJavascript
      if (rendered == "true") {
        lastVisibleAt = SystemClock.elapsedRealtime()
        if (loading && !visualCallbackPending) {
          visualCallbackPending = true
          view.postVisualStateCallback(expectedNavigation.toLong(), object : WebView.VisualStateCallback() {
            override fun onComplete(requestId: Long) {
              if (!resumed || view !== webView || navigation.toLong() != requestId || loadProblem != null) return
              uiHandler.removeCallbacks(startupTimeout)
              loading = false
            }
          })
        }
      }
    }
  }

  override fun onResume() {
    super.onResume()
    resumed = true
    if (loadProblem != null) return
    if (loading) watchStartup() else {
      lastVisibleAt = SystemClock.elapsedRealtime()
      scheduleScreenCheck(0)
    }
  }

  override fun onPause() {
    resumed = false
    uiHandler.removeCallbacks(startupTimeout)
    uiHandler.removeCallbacks(checkVisibility)
    super.onPause()
  }

  override fun onDestroy() {
    uiHandler.removeCallbacksAndMessages(null)
    webView = null
    super.onDestroy()
  }

  @SuppressLint("SetJavaScriptEnabled")
  private fun createConfiguredWebView(ctx: Context): WebView {
    return WebView(ctx).apply {
      layoutParams = ViewGroup.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT,
      )
      setBackgroundColor(Color.parseColor("#0F141C"))

      val cookieManager = CookieManager.getInstance()
      cookieManager.setAcceptCookie(true)
      cookieManager.setAcceptThirdPartyCookies(this, false)

      settings.apply {
        javaScriptEnabled = true
        domStorageEnabled = true
        allowFileAccess = false
        userAgentString += " AasthixAndroid/1.0.6"
        mediaPlaybackRequiresUserGesture = false
        mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        useWideViewPort = true
        loadWithOverviewMode = true
      }

      addJavascriptInterface(AndroidChatBridge(), "atsAndroid")

      webViewClient = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
          if (request == null) return false
          if (!request.isForMainFrame) return !isAppOrigin(request.url)
          val uri = request.url
          if (isAppOrigin(uri) && (uri.path == "/login" || uri.path == "/employee/login") &&
            uri.getQueryParameter("next").isNullOrEmpty()
          ) {
            view?.loadUrl(uri.buildUpon().appendQueryParameter("next", "/chat-app").build().toString())
            return true
          }
          // Older web deployments can send a completed sign-in to the main workspace.
          if (isAppOrigin(uri) && (uri.path == "/dashboard" || uri.path == "/hrms")) {
            view?.loadUrl(CHAT_ENTRY_URL)
            return true
          }
          if (isAppOrigin(uri) && uri.path?.startsWith("/uploads/chat/") == true) {
            enqueueAttachmentDownload(uri, view?.settings?.userAgentString, null, null)
            return true
          }
          return if (isAllowedInAppUri(uri)) {
            false
          } else {
            if (request.hasGesture()) openExternalUri(uri)
            else showLoadProblem("Chat received an unexpected redirect. Reopen Chat or sign in again.")
            true
          }
        }

        override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
          if (view !== webView) return
          navigation++
          loadProblem = null
          loading = true
          watchStartup()
        }

        override fun onPageFinished(view: WebView?, url: String?) {
          if (view == null || view !== webView || url != view.url) return
          scheduleScreenCheck(0)
          CookieManager.getInstance().flush()
        }

        override fun onReceivedError(
          view: WebView?,
          request: WebResourceRequest?,
          error: WebResourceError?,
        ) {
          super.onReceivedError(view, request, error)
          if (view === webView && request?.isForMainFrame == true) {
            showLoadProblem("Check your connection and try again.")
          }
        }

        override fun onReceivedHttpError(view: WebView?, request: WebResourceRequest?, response: WebResourceResponse?) {
          if (view !== webView || request?.isForMainFrame != true) return
          when (response?.statusCode) {
            401 -> showLoadProblem("Your session has expired. Sign in again.")
            403 -> showLoadProblem("This account can’t open Chat. Sign in again or contact your workspace administrator.")
            else -> showLoadProblem("The service returned an error. Try opening Chat again.")
          }
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
          if (view === webView) {
            webView = null
            fileUploadCallback = null
            showLoadProblem("The app’s browser stopped. Retry to reopen Chat.")
            // Immediately remove the failed WebView. Retry creates a new renderer.
            rendererAvailable = false
          }
          return true
        }
      }

      webChromeClient = object : WebChromeClient() {
        override fun onShowFileChooser(
          webView: WebView?,
          filePathCallback: ValueCallback<Array<Uri>>?,
          fileChooserParams: FileChooserParams?,
        ): Boolean {
          fileUploadCallback?.onReceiveValue(null)
          fileUploadCallback = filePathCallback
          val intent = fileChooserParams?.createIntent() ?: Intent(Intent.ACTION_GET_CONTENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
          }
          return try {
            fileChooserLauncher.launch(intent)
            true
          } catch (_: Exception) {
            fileUploadCallback = null
            false
          }
        }
      }

      setDownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
        enqueueAttachmentDownload(Uri.parse(url), userAgent, contentDisposition, mimeType)
      }
    }
  }

  private fun enqueueAttachmentDownload(
    parsed: Uri,
    userAgent: String?,
    contentDisposition: String?,
    mimeType: String?,
  ) {
    try {
      val url = parsed.toString()
      val req = DownloadManager.Request(parsed).apply {
        if (!mimeType.isNullOrBlank()) setMimeType(mimeType)
        val cookies = if (isAppOrigin(parsed)) CookieManager.getInstance().getCookie(url) else null
        if (!cookies.isNullOrBlank()) addRequestHeader("cookie", cookies)
        if (!userAgent.isNullOrBlank()) addRequestHeader("User-Agent", userAgent)
        val guessed = URLUtil.guessFileName(url, contentDisposition, mimeType)
        val queryName = parsed.getQueryParameter("name")?.trim()
          ?.replace(Regex("[<>:\"/\\\\|?*\\u0000-\\u001f]"), "_")
          ?.trim()
        val looksGenerated = Regex("^\\d{10,}-[0-9a-f]{8,}\\.", RegexOption.IGNORE_CASE).containsMatchIn(guessed)
        val filename = if (!queryName.isNullOrEmpty() && (contentDisposition.isNullOrBlank() || looksGenerated)) {
          val ext = guessed.substringAfterLast('.', "")
          if (ext.isNotEmpty() && !queryName.endsWith(".$ext", ignoreCase = true)) "$queryName.$ext" else queryName
        } else {
          guessed
        }
        setTitle(filename)
        setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
        setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, filename)
      }
      val dm = getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
      dm.enqueue(req)
    } catch (_: Exception) {
      openExternalUri(parsed)
    }
  }

  private fun isAppOrigin(uri: Uri): Boolean =
    uri.scheme == "https" && uri.host == "app.aasthix.com" && (uri.port == -1 || uri.port == 443)

  private fun isAllowedInAppUri(uri: Uri): Boolean {
    if (!isAppOrigin(uri)) return false
    val path = uri.path ?: "/"
    return IN_APP_PREFIXES.any { path == it || path.startsWith("$it/") }
  }

  private fun openExternalUri(uri: Uri) {
    if (uri.scheme !in listOf("https", "http", "mailto", "tel")) return
    try {
      startActivity(Intent(Intent.ACTION_VIEW, uri))
    } catch (_: Exception) {}
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    val convId = intent.getIntExtra(EXTRA_CONVERSATION_ID, 0)
    if (convId > 0) {
      openChat("$CHAT_ENTRY_URL?conversation=$convId")
    }
  }

  private fun scheduleNotificationPolling() {
    val constraints = Constraints.Builder()
      .setRequiredNetworkType(NetworkType.CONNECTED)
      .build()
    val work = PeriodicWorkRequestBuilder<ChatNotificationWorker>(15, TimeUnit.MINUTES)
      .setConstraints(constraints)
      .build()
    WorkManager.getInstance(this).enqueueUniquePeriodicWork(
      ChatNotificationWorker.WORK_NAME,
      ExistingPeriodicWorkPolicy.KEEP,
      work,
    )
  }

  private fun requestNotificationPermissionIfNeeded() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      val granted = ContextCompat.checkSelfPermission(
        this,
        Manifest.permission.POST_NOTIFICATIONS,
      ) == PackageManager.PERMISSION_GRANTED
      if (!granted) {
        notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
      }
    }
  }

  inner class AndroidChatBridge {
    @JavascriptInterface
    fun notify(title: String, body: String, conversationId: Int) {
      ChatNotificationWorker.showChatNotification(this@MainActivity, title, body, conversationId)
    }

    @JavascriptInterface
    fun notifyWithId(title: String, body: String, conversationId: Int, messageId: Long) {
      if (messageId > 0L) {
        val prefs = getSharedPreferences(ChatNotificationWorker.PREFS_NAME, Context.MODE_PRIVATE)
        val prev = prefs.getLong(ChatNotificationWorker.KEY_LAST_MSG_ID, 0L)
        if (messageId > prev) {
          prefs.edit().putLong(ChatNotificationWorker.KEY_LAST_MSG_ID, messageId).apply()
        }
      }
      ChatNotificationWorker.showChatNotification(this@MainActivity, title, body, conversationId)
    }
  }
}
