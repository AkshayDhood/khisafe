package __PACKAGE__.database

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.system.Os
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.io.FileOutputStream
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal data class DatabaseKeyMaterial(val version: Int, val bytes: ByteArray)

internal data class DatabaseKeyRotation(val oldVersion: Int, val newVersion: Int)

internal class DatabaseKeyStore(
        context: Context,
        private val databaseName: String,
        private val namespace: String = "khisafe",
) {
  private val directory = File(context.noBackupFilesDir, "khisafe-database-keys")
  private val activeVersionFile = File(directory, "${fileToken(databaseName)}.active")
  private val rotationFile = File(directory, "${fileToken(databaseName)}.rotation")
  private val initializedFile = File(directory, "${fileToken(databaseName)}.initialized")

  fun loadOrCreate(allowCreate: Boolean): DatabaseKeyMaterial {
    val activeVersion = readActiveVersion()
    if (activeVersion != null) return loadVersion(activeVersion)

    if (rotationFile.exists() || initializedFile.exists()) {
      throw KhisafeDatabaseException(
              "DATABASE_KEY_CORRUPT",
              "The encrypted database key metadata is incomplete.",
      )
    }
    val orphanedVersions = envelopeVersions()
    if (orphanedVersions.isNotEmpty()) {
      if (!allowCreate || orphanedVersions.size != 1) {
        throw KhisafeDatabaseException(
                "DATABASE_KEY_CORRUPT",
                "The encrypted database key metadata is incomplete.",
        )
      }
      return loadVersion(orphanedVersions.single()).also { writeActiveVersion(it.version) }
    }
    if (!allowCreate) {
      throw KhisafeDatabaseException(
              "DATABASE_KEY_MISSING",
              "The encrypted database key is missing.",
      )
    }

    val material = createVersion(1)
    writeActiveVersion(material.version)
    return material
  }

  fun loadVersion(version: Int): DatabaseKeyMaterial {
    val envelopeFile = envelopeFile(version)
    if (!envelopeFile.isFile) {
      throw KhisafeDatabaseException(
              "DATABASE_KEY_MISSING",
              "The encrypted database key is missing.",
      )
    }
    val envelope =
            try {
              DataInputStream(envelopeFile.inputStream().buffered()).use { input ->
                require(input.readInt() == ENVELOPE_MAGIC)
                require(input.readInt() == version)
                val nonceLength = input.readInt()
                require(nonceLength == GCM_NONCE_BYTES)
                val nonce = ByteArray(nonceLength).also(input::readFully)
                val ciphertextLength = input.readInt()
                require(ciphertextLength in MIN_CIPHERTEXT_BYTES..MAX_CIPHERTEXT_BYTES)
                val ciphertext = ByteArray(ciphertextLength).also(input::readFully)
                require(input.read() == -1)
                nonce to ciphertext
              }
            } catch (error: Exception) {
              throw KhisafeDatabaseException(
                      "DATABASE_KEY_CORRUPT",
                      "The encrypted database key metadata is invalid.",
                      error,
              )
            }

    val wrappingKey = getWrappingKey(version)
    val plaintext =
            try {
              Cipher.getInstance(TRANSFORMATION).run {
                init(Cipher.DECRYPT_MODE, wrappingKey, GCMParameterSpec(GCM_TAG_BITS, envelope.first))
                updateAAD(aad(version))
                doFinal(envelope.second)
              }
            } catch (error: Exception) {
              throw KhisafeDatabaseException(
                      "DATABASE_KEY_CORRUPT",
                      "The encrypted database key could not be authenticated.",
                      error,
              )
            }

    if (!isValidDatabaseKey(plaintext)) {
      plaintext.fill(0)
      throw KhisafeDatabaseException(
              "DATABASE_KEY_CORRUPT",
              "The encrypted database key has an invalid format.",
      )
    }
    return DatabaseKeyMaterial(version, plaintext)
  }

  fun createNextVersion(currentVersion: Int): DatabaseKeyMaterial =
          createVersion(currentVersion + 1)

  fun rotation(): DatabaseKeyRotation? {
    if (!rotationFile.isFile) return null
    return try {
      DataInputStream(rotationFile.inputStream().buffered()).use { input ->
        val oldVersion = input.readInt()
        val newVersion = input.readInt()
        require(oldVersion > 0 && newVersion == oldVersion + 1 && input.read() == -1)
        DatabaseKeyRotation(oldVersion, newVersion)
      }
    } catch (error: Exception) {
      throw KhisafeDatabaseException(
              "DATABASE_KEY_CORRUPT",
              "The database key rotation record is invalid.",
              error,
      )
    }
  }

  fun beginRotation(rotation: DatabaseKeyRotation) {
    writeAtomically(rotationFile) { output ->
      DataOutputStream(output).apply {
        writeInt(rotation.oldVersion)
        writeInt(rotation.newVersion)
        flush()
      }
    }
  }

  fun completeRotation(rotation: DatabaseKeyRotation) {
    writeActiveVersion(rotation.newVersion)
    rotationFile.deleteChecked()
    deleteVersion(rotation.oldVersion)
  }

  fun abortRotation(rotation: DatabaseKeyRotation) {
    writeActiveVersion(rotation.oldVersion)
    rotationFile.deleteChecked()
    deleteVersion(rotation.newVersion)
  }

  fun markInitialized() {
    if (!initializedFile.exists()) {
      writeAtomically(initializedFile) { output ->
        output.write(INITIALIZED_MARKER)
      }
    }
  }

  fun isInitialized(): Boolean = initializedFile.isFile

  internal fun deleteForTesting() {
    (1..10).forEach { version ->
      envelopeFile(version).delete()
      androidKeyStore().deleteEntry(wrappingKeyAlias(version))
    }
    activeVersionFile.delete()
    rotationFile.delete()
    initializedFile.delete()
  }

  fun deleteVersion(version: Int) {
    envelopeFile(version).deleteChecked()
    val keyStore = androidKeyStore()
    keyStore.deleteEntry(wrappingKeyAlias(version))
  }

  private fun envelopeVersions(): List<Int> {
    val prefix = "${fileToken(databaseName)}.v"
    return directory.listFiles()
            ?.mapNotNull { file ->
              if (!file.name.startsWith(prefix) || !file.name.endsWith(".envelope")) {
                null
              } else {
                file.name.removePrefix(prefix).removeSuffix(".envelope").toIntOrNull()
              }
            }
            .orEmpty()
  }

  private fun createVersion(version: Int): DatabaseKeyMaterial {
    ensureDirectory()
    val key = randomDatabaseKey()
    val wrappingKey = getOrCreateWrappingKey(version)
    try {
      val cipher = Cipher.getInstance(TRANSFORMATION)
      cipher.init(Cipher.ENCRYPT_MODE, wrappingKey)
      cipher.updateAAD(aad(version))
      val encrypted = cipher.doFinal(key)
      writeAtomically(envelopeFile(version)) { stream ->
        DataOutputStream(stream).apply {
          writeInt(ENVELOPE_MAGIC)
          writeInt(version)
          writeInt(cipher.iv.size)
          write(cipher.iv)
          writeInt(encrypted.size)
          write(encrypted)
          flush()
        }
      }
      return DatabaseKeyMaterial(version, key)
    } catch (error: Exception) {
      key.fill(0)
      throw KhisafeDatabaseException(
              "DATABASE_KEY_CREATE_FAILED",
              "A secure database key could not be created.",
              error,
      )
    }
  }

  private fun getWrappingKey(version: Int): SecretKey =
          try {
            androidKeyStore().getKey(wrappingKeyAlias(version), null) as? SecretKey
                    ?: throw KhisafeDatabaseException(
                            "DATABASE_KEY_MISSING",
                            "The Android Keystore database key is missing.",
                    )
          } catch (error: KhisafeDatabaseException) {
            throw error
          } catch (error: Exception) {
            throw KhisafeDatabaseException(
                    "DATABASE_KEY_UNAVAILABLE",
                    "The Android Keystore database key is unavailable.",
                    error,
            )
          }

  private fun getOrCreateWrappingKey(version: Int): SecretKey {
    val keyStore = androidKeyStore()
    val alias = wrappingKeyAlias(version)
    (keyStore.getKey(alias, null) as? SecretKey)?.let { return it }

    return try {
      KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE).run {
        init(
                KeyGenParameterSpec.Builder(
                                alias,
                                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
                        )
                        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                        .setKeySize(256)
                        .setRandomizedEncryptionRequired(true)
                        .build(),
        )
        generateKey()
      }
    } catch (error: Exception) {
      throw KhisafeDatabaseException(
              "DATABASE_KEY_CREATE_FAILED",
              "The Android Keystore wrapping key could not be created.",
              error,
      )
    }
  }

  private fun androidKeyStore(): KeyStore =
          try {
            KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
          } catch (error: Exception) {
            throw KhisafeDatabaseException(
                    "DATABASE_KEY_UNAVAILABLE",
                    "Android Keystore is unavailable.",
                    error,
            )
          }

  private fun writeActiveVersion(version: Int) {
    writeAtomically(activeVersionFile) { output ->
      DataOutputStream(output).apply {
        writeInt(version)
        flush()
      }
    }
  }

  private fun readActiveVersion(): Int? {
    if (!activeVersionFile.exists()) return null
    return try {
      DataInputStream(activeVersionFile.inputStream().buffered()).use {
        it.readInt().also { version -> require(version > 0 && it.read() == -1) }
      }
    } catch (error: Exception) {
      throw KhisafeDatabaseException(
              "DATABASE_KEY_CORRUPT",
              "The active database key version is invalid.",
              error,
      )
    }
  }

  private fun envelopeFile(version: Int): File =
          File(directory, "${fileToken(databaseName)}.v$version.envelope")

  private fun wrappingKeyAlias(version: Int): String =
          "$namespace.${fileToken(databaseName)}.database-wrap.v$version"

  private fun aad(version: Int): ByteArray =
          "$AAD_PREFIX|$databaseName|$version".toByteArray(StandardCharsets.UTF_8)

  private fun ensureDirectory() {
    if (!directory.exists() && !directory.mkdirs()) {
      throw KhisafeDatabaseException(
              "DATABASE_KEY_STORAGE_FAILED",
              "The database key could not be stored securely.",
      )
    }
  }

  private fun writeAtomically(file: File, write: (FileOutputStream) -> Unit) {
    ensureDirectory()
    val temporary = File(directory, "${file.name}.tmp")
    try {
      FileOutputStream(temporary).use { stream ->
        write(stream)
        stream.fd.sync()
      }
      Os.rename(temporary.absolutePath, file.absolutePath)
    } catch (error: KhisafeDatabaseException) {
      temporary.delete()
      throw error
    } catch (error: Exception) {
      temporary.delete()
      throw KhisafeDatabaseException(
              "DATABASE_KEY_STORAGE_FAILED",
              "The database key metadata could not be saved.",
              error,
      )
    }
  }

  private fun File.deleteChecked() {
    if (exists() && !delete()) {
      throw KhisafeDatabaseException(
              "DATABASE_KEY_STORAGE_FAILED",
              "Obsolete database key metadata could not be removed.",
      )
    }
  }

  private fun randomDatabaseKey(): ByteArray {
    val random = ByteArray(RANDOM_KEY_BYTES)
    SecureRandom().nextBytes(random)
    val encoded =
            random.joinToString("") {
              (it.toInt() and 0xff).toString(16).padStart(2, '0')
            }
    random.fill(0)
    return encoded.toByteArray(StandardCharsets.US_ASCII)
  }

  private fun isValidDatabaseKey(key: ByteArray): Boolean =
          key.size == DATABASE_KEY_HEX_BYTES &&
                  key.all { it in '0'.code.toByte()..'9'.code.toByte() ||
                          it in 'a'.code.toByte()..'f'.code.toByte() }

  private fun fileToken(value: String): String =
          value.map { if (it.isLetterOrDigit()) it else '_' }.joinToString("")

  companion object {
    private const val ANDROID_KEYSTORE = "AndroidKeyStore"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val AAD_PREFIX = "khisafe-sqlcipher-database-key"
    private const val ENVELOPE_MAGIC = 0x504B4559
    private const val GCM_NONCE_BYTES = 12
    private const val GCM_TAG_BITS = 128
    private const val MIN_CIPHERTEXT_BYTES = 16
    private const val MAX_CIPHERTEXT_BYTES = 128
    private const val RANDOM_KEY_BYTES = 32
    private const val DATABASE_KEY_HEX_BYTES = RANDOM_KEY_BYTES * 2
    private val INITIALIZED_MARKER = "KHISAFE-SQLCIPHER-READY-1".toByteArray(StandardCharsets.US_ASCII)
  }
}

internal class KhisafeDatabaseException(
        val code: String,
        message: String,
        cause: Throwable? = null,
) : IllegalStateException(message, cause)