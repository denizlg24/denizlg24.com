package expo.modules.sobra

import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import androidx.core.content.FileProvider
import androidx.core.content.pm.PackageInfoCompat
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.net.URL
import javax.net.ssl.HttpsURLConnection

class UpdateProvider : FileProvider()

class SobraUpdaterModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("SobraUpdater")

    AsyncFunction("install") { version: String ->
      require(version.matches(Regex("""\d+\.\d+\.\d+""")))
      val context = requireNotNull(appContext.reactContext)
      val manager = context.packageManager
      val name = context.packageName
      if (!manager.canRequestPackageInstalls()) {
        val settings = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$name"))
        context.startActivity(settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        return@AsyncFunction false
      }

      val directory = File(context.cacheDir, "updates").apply { mkdirs() }
      val file = File(directory, "Sobra-$version.apk")
      directory.listFiles()?.filter { it != file }?.forEach { it.delete() }
      val url = URL("https://github.com/denizlg24/denizlg24.com/releases/download/sobra-android-v$version/Sobra-$version.apk")
      val connection = url.openConnection() as HttpsURLConnection
      try {
        connection.connectTimeout = 15000
        connection.readTimeout = 30000
        check(connection.responseCode == 200)
        connection.inputStream.use { input -> file.outputStream().use { input.copyTo(it) } }
        verify(manager, file, name, version)
      } catch (error: Exception) {
        file.delete()
        throw error
      } finally {
        connection.disconnect()
      }
      val uri = FileProvider.getUriForFile(context, "$name.updates", file)
      val install = Intent(Intent.ACTION_VIEW)
        .setDataAndType(uri, "application/vnd.android.package-archive")
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
      requireNotNull(appContext.currentActivity).startActivity(install)
      true
    }
  }

  // GET_SIGNATURES also works on the oldest supported phones (API 26).
  @Suppress("DEPRECATION")
  private fun verify(manager: PackageManager, file: File, name: String, version: String) {
    val installed = manager.getPackageInfo(name, PackageManager.GET_SIGNATURES)
    val update = requireNotNull(manager.getPackageArchiveInfo(file.path, PackageManager.GET_SIGNATURES))
    check(update.packageName == name && update.versionName == version)
    check(PackageInfoCompat.getLongVersionCode(update) > PackageInfoCompat.getLongVersionCode(installed))
    val signers = requireNotNull(installed.signatures).toSet()
    check(signers.isNotEmpty() && signers == update.signatures?.toSet())
  }
}
