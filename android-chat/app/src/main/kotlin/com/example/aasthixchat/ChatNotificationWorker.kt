package com.example.aasthixchat

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.webkit.CookieManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.work.Worker
import androidx.work.WorkerParameters
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * Periodic background poller so Android users still receive chat notifications
 * when the WebView is frozen or the app is closed (no Firebase project required).
 * Note: Android enforces a 15-minute minimum interval for PeriodicWorkRequest.
 */
class ChatNotificationWorker(
  appContext: Context,
  workerParams: WorkerParameters,
) : Worker(appContext, workerParams) {

  companion object {
    const val WORK_NAME = "aasthix_chat_poll"
    const val PREFS_NAME = "aasthix_chat_notif_prefs"
    const val KEY_LAST_MSG_ID = "last_notified_message_id"
    const val KEY_USER_ID = "current_user_id"
    const val NOTIFICATION_CHANNEL_ID = "aasthix_chat_messages"
    private const val ORIGIN = "https://app.aasthix.com"

    fun showChatNotification(
      context: Context,
      title: String,
      body: String,
      conversationId: Int,
    ) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        val granted = ContextCompat.checkSelfPermission(
          context,
          Manifest.permission.POST_NOTIFICATIONS,
        ) == PackageManager.PERMISSION_GRANTED
        if (!granted) return
      }

      ensureChannel(context)

      val intent = Intent(context, MainActivity::class.java).apply {
        flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        if (conversationId > 0) {
          putExtra(MainActivity.EXTRA_CONVERSATION_ID, conversationId)
        }
      }
      val pendingIntent = PendingIntent.getActivity(
        context,
        if (conversationId > 0) conversationId else 1001,
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )

      val notification = NotificationCompat.Builder(context, NOTIFICATION_CHANNEL_ID)
        .setSmallIcon(R.drawable.ic_stat_chat)
        .setColor(0xFF2563EB.toInt())
        .setContentTitle(title.ifBlank { "Aasthix Chat" })
        .setContentText(body.ifBlank { "New message" })
        .setStyle(NotificationCompat.BigTextStyle().bigText(body.ifBlank { "New message" }))
        .setPriority(NotificationCompat.PRIORITY_HIGH)
        .setDefaults(NotificationCompat.DEFAULT_ALL)
        .setAutoCancel(true)
        .setContentIntent(pendingIntent)
        .build()

      val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      nm.notify(
        if (conversationId > 0) conversationId else (System.currentTimeMillis() and 0x7FFFFFFF).toInt(),
        notification,
      )
    }

    fun ensureChannel(context: Context) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val channel = NotificationChannel(
          NOTIFICATION_CHANNEL_ID,
          "Chat Messages",
          NotificationManager.IMPORTANCE_HIGH,
        ).apply {
          description = "Notifications for incoming Aasthix Chat messages"
          enableVibration(true)
          setShowBadge(true)
        }
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.createNotificationChannel(channel)
      }
    }
  }

  override fun doWork(): Result {
    val cookie = try {
      CookieManager.getInstance().getCookie(ORIGIN)
    } catch (_: Exception) {
      null
    }
    if (cookie.isNullOrBlank()) return Result.success()

    val prefs = applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    var currentUserId = prefs.getInt(KEY_USER_ID, 0)

    if (currentUserId <= 0) {
      val meBody = fetchJson("$ORIGIN/api/auth/me", cookie) ?: return Result.retry()
      currentUserId = runCatching {
        JSONObject(meBody).optJSONObject("user")?.optInt("id", 0) ?: 0
      }.getOrDefault(0)
      if (currentUserId > 0) {
        prefs.edit().putInt(KEY_USER_ID, currentUserId).apply()
      }
    }

    val convBody = fetchJson("$ORIGIN/api/chat/conversations", cookie) ?: return Result.retry()
    return try {
      val conversations = JSONObject(convBody).optJSONArray("conversations") ?: return Result.success()
      var lastNotified = prefs.getLong(KEY_LAST_MSG_ID, 0L)
      var highestSeen = lastNotified

      for (i in 0 until conversations.length()) {
        val conv = conversations.optJSONObject(i) ?: continue
        val unread = conv.optInt("unread_count", 0)
        val muted = conv.optBoolean("muted", false)
        val lastMsg = conv.optJSONObject("last_message") ?: continue
        val msgId = lastMsg.optLong("id", 0L)
        if (msgId > highestSeen) highestSeen = msgId
        if (lastNotified == 0L || unread <= 0 || muted || msgId <= lastNotified) continue
        val senderId = lastMsg.optInt("sender_id", 0)
        if (currentUserId > 0 && senderId == currentUserId) continue

        val senderName = lastMsg.optString("sender_name").ifBlank { "Aasthix Chat" }
        val convType = conv.optString("type", "direct")
        val groupName = conv.optString("name").takeIf { it.isNotBlank() && it != "null" }
        val notifTitle = if (convType == "group" && groupName != null) "$groupName · $senderName" else senderName
        val content = lastMsg.optString("content").ifBlank { "New message" }
        val convId = conv.optInt("id", 0)
        showChatNotification(applicationContext, notifTitle, content.take(140), convId)
      }

      if (highestSeen > lastNotified) {
        prefs.edit().putLong(KEY_LAST_MSG_ID, highestSeen).apply()
      }
      Result.success()
    } catch (_: Exception) {
      Result.success()
    }
  }

  private fun fetchJson(urlStr: String, cookie: String): String? {
    val conn = (URL(urlStr).openConnection() as? HttpURLConnection) ?: return null
    return try {
      conn.requestMethod = "GET"
      conn.connectTimeout = 10_000
      conn.readTimeout = 10_000
      conn.setRequestProperty("Cookie", cookie)
      conn.setRequestProperty("Accept", "application/json")
      if (conn.responseCode in 200..299) {
        conn.inputStream.bufferedReader().use { it.readText() }
      } else {
        null
      }
    } catch (_: Exception) {
      null
    } finally {
      conn.disconnect()
    }
  }
}
