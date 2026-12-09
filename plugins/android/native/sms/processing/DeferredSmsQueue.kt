package __PACKAGE__.sms.processing

import java.net.URLDecoder
import java.net.URLEncoder
import java.security.MessageDigest
import __PACKAGE__.sms.parser.ParsedBankTransaction

internal data class DeferredSmsTransaction(
        val receivedAt: Long,
        val parsed: ParsedBankTransaction,
        val matchText: String? = null,
        val referenceHmac: String? = null,
)

internal data class DeferredSmsQueueEntry(
        val key: String,
        val transaction: DeferredSmsTransaction?,
)

internal interface DeferredSmsPersistence {
  fun get(key: String): String?

  fun put(key: String, value: String): Boolean

  fun remove(key: String): Boolean

  fun keys(prefix: String): List<String>
}

internal enum class DeferredSmsReplayResult {
  PROCESSED,
  DUPLICATE,
  NOT_READY,
  KEEP,
}

internal enum class DeferredSmsEnqueueResult {
    ENQUEUED,
    DUPLICATE,
    QUEUE_FULL,
    FAILED,
}

internal data class DeferredSmsReplaySummary(
    val processed: Int,
    val duplicates: Int,
    val retained: Int,
    val removeFailures: Int,
    val malformedRemoveFailures: Int,
)

internal fun maskSmsReferenceId(value: String?): String? =
        value?.let { "XXXX${it.takeLast(4)}" }

internal class DeferredSmsQueue(private val persistence: DeferredSmsPersistence) {
  fun enqueue(transaction: DeferredSmsTransaction): DeferredSmsEnqueueResult =
    synchronized(LOCK) {
        val key = keyFor(transaction.parsed.fingerprint)

        try {
            val existing = persistence.get(key)
            if (existing != null) {
                val decoded = decodeOrNull(existing)
                if (decoded != null) {
                    sanitize(key, decoded)
                    return@synchronized DeferredSmsEnqueueResult.DUPLICATE
                }
            }

            val validCount = persistence.keys(KEY_PREFIX).count { queueKey ->
                val decoded = persistence.get(queueKey)?.let(::decodeOrNull)
                if (decoded == null) {
                    false
                } else {
                    sanitize(queueKey, decoded)
                    true
                }
            }

            if (validCount >= MAX_QUEUE_SIZE) {
                return@synchronized DeferredSmsEnqueueResult.QUEUE_FULL
            }

            if (!persistence.put(key, encode(transaction))) {
                return@synchronized DeferredSmsEnqueueResult.FAILED
            }

            DeferredSmsEnqueueResult.ENQUEUED
        } catch (_: RuntimeException) {
            DeferredSmsEnqueueResult.FAILED
        }
    }

  fun entries(): List<DeferredSmsQueueEntry> = synchronized(LOCK) {
    persistence.keys(KEY_PREFIX)
            .sorted()
            .map { key ->
              val encoded = persistence.get(key)
              val transaction = encoded?.let(::decodeOrNull)
              val sanitized = transaction?.let { sanitize(key, it) }
              DeferredSmsQueueEntry(key, sanitized)
            }
            .sortedWith(
                    compareBy<DeferredSmsQueueEntry> {
                      it.transaction?.receivedAt ?: Long.MAX_VALUE
                    }.thenBy { it.key },
            )
  }

  fun remove(entry: DeferredSmsQueueEntry): Boolean = synchronized(LOCK) {
    persistence.remove(entry.key)
  }

  fun clear(): Boolean = synchronized(LOCK) {
    try {
      var succeeded = true
      persistence.keys(KEY_PREFIX).forEach { key ->
        try {
          if (!persistence.remove(key)) succeeded = false
        } catch (_: RuntimeException) {
          succeeded = false
        }
      }
      succeeded
    } catch (_: RuntimeException) {
      false
    }
  }

  fun replay(
          process: (DeferredSmsTransaction) -> DeferredSmsReplayResult,
  ): DeferredSmsReplaySummary {
    var malformedRemoveFailures = 0
    var processed = 0
    var duplicates = 0
    var retained = 0
    var removeFailures = 0

    val queuedEntries = entries()
    for ((index, entry) in queuedEntries.withIndex()) {
      val transaction = entry.transaction
      if (transaction == null) {
          if (!removeSafely(entry)) {
              malformedRemoveFailures += 1
              retained += 1
          }
          continue
      }

      val result = process(transaction)
      when (result) {
        DeferredSmsReplayResult.NOT_READY -> {
          retained += queuedEntries.size - index
          break
        }
        DeferredSmsReplayResult.KEEP -> retained += 1
        DeferredSmsReplayResult.PROCESSED,
        DeferredSmsReplayResult.DUPLICATE -> {
          if (!removeSafely(entry)) {
            removeFailures += 1
            retained += 1
          } else if (result == DeferredSmsReplayResult.DUPLICATE) {
            duplicates += 1
          } else {
            processed += 1
          }
        }
      }
    }

    return DeferredSmsReplaySummary(
          processed,
          duplicates,
          retained,
          removeFailures,
          malformedRemoveFailures,
      )
  }

  private fun encode(transaction: DeferredSmsTransaction): String {
    val parsed = transaction.parsed
    return listOf(
                    FORMAT_VERSION,
                    transaction.receivedAt.toString(),
                    encodeRequired(parsed.fingerprint),
                    encodeRequired(parsed.type),
                    parsed.amountPaise.toString(),
                    encodeRequired(parsed.localDate),
                    encodeRequired(parsed.localTime),
                    encodeNullable(parsed.merchant),
                    encodeNullable(parsed.paymentMethod),
                    encodeNullable(parsed.maskedAccount),
                    encodeNullable(maskSmsReferenceId(parsed.referenceId)),
                    parsed.confidence.toString(),
                    encodeNullable(parsed.secondaryMaskedAccount),
                    encodeNullable(null),
                    encodeNullable(normalizeInstitutionCode(parsed.institutionCode)),
                    encodeNullable(parsed.smsReferenceHash),
                    encodeNullable(transaction.referenceHmac),
            )
            .joinToString(FIELD_SEPARATOR)
  }

  private fun sanitize(
          key: String,
          transaction: DeferredSmsTransaction,
  ): DeferredSmsTransaction {
    val referenceId = maskSmsReferenceId(transaction.parsed.referenceId)
    val sanitized = transaction.copy(
            parsed = transaction.parsed.copy(referenceId = referenceId),
            matchText = null,
    )
    check(persistence.put(key, encode(sanitized))) {
      "Could not sanitize deferred SMS reference data"
    }
    return sanitized
  }

  private fun decode(encoded: String): DeferredSmsTransaction {
    val fields = encoded.split(FIELD_SEPARATOR)
    val isLegacyV1 = fields.size == LEGACY_FIELD_COUNT && fields[0] == LEGACY_FORMAT_VERSION
    val isV2 = fields.size == V2_FIELD_COUNT && fields[0] == V2_FORMAT_VERSION
    val isV3 = fields.size == V3_FIELD_COUNT && fields[0] == V3_FORMAT_VERSION
    val isV4 = fields.size == V4_FIELD_COUNT && fields[0] == V4_FORMAT_VERSION
    val isV5 = fields.size == V5_FIELD_COUNT && fields[0] == V5_FORMAT_VERSION
    val isV6 = fields.size == V6_FIELD_COUNT && fields[0] == V6_FORMAT_VERSION
    val isV7 = fields.size == FIELD_COUNT && fields[0] == FORMAT_VERSION
    require(isLegacyV1 || isV2 || isV3 || isV4 || isV5 || isV6 || isV7) {
      "Unsupported deferred SMS record"
    }
    val hasV2Fields = isV2 || isV3 || isV4 || isV5 || isV6 || isV7
    val hasV3Fields = isV3 || isV4 || isV5 || isV6 || isV7
    val parsed =
            ParsedBankTransaction(
                    type = decodeRequired(fields[3]),
                    amountPaise = fields[4].toLong(),
                    localDate = decodeRequired(fields[5]),
                    localTime = decodeRequired(fields[6]),
                    merchant = decodeNullable(fields[7]),
                    paymentMethod = decodeNullable(fields[8]),
                    maskedAccount = decodeNullable(fields[9]),
                    referenceId = decodeNullable(fields[10]),
                    confidence = fields[11].toInt(),
                    fingerprint = decodeRequired(fields[2]),
                    secondaryMaskedAccount = if (hasV2Fields) decodeNullable(fields[12]) else null,
                    institutionCode =
                            if (hasV3Fields) normalizeInstitutionCode(decodeNullable(fields[14]))
                            else null,
                    smsReferenceHash =
                            if (isV4 || isV6 || isV7) decodeNullable(fields[15]) else null,
            )
    val matchText = if (hasV2Fields) decodeNullable(fields[13]) else null
    val referenceHmac = if (isV7) decodeNullable(fields[16]) else null
    return DeferredSmsTransaction(fields[1].toLong(), parsed, matchText, referenceHmac)
  }

  private fun decodeOrNull(encoded: String): DeferredSmsTransaction? =
    try {
        decode(encoded)
    } catch (_: RuntimeException) {
        null
    }

  private fun removeSafely(entry: DeferredSmsQueueEntry): Boolean =
          try {
            remove(entry)
          } catch (_: RuntimeException) {
            false
          }

  private fun encodeRequired(value: String): String = URLEncoder.encode(value, UTF_8)

  private fun decodeRequired(value: String): String = URLDecoder.decode(value, UTF_8)

  private fun encodeNullable(value: String?): String =
          value?.let { "1${encodeRequired(it)}" } ?: "0"

  private fun decodeNullable(value: String): String? =
          when {
            value == "0" -> null
            value.startsWith("1") -> decodeRequired(value.substring(1))
            else -> throw IllegalArgumentException("Invalid deferred SMS field")
          }

  private fun normalizeInstitutionCode(value: String?): String? {
    val trimmed = value?.trim().orEmpty()
    return if (trimmed.isEmpty()) null else trimmed.uppercase(java.util.Locale.ROOT)
  }

  private fun keyFor(fingerprint: String): String {
    val digest = MessageDigest.getInstance("SHA-256").digest(fingerprint.toByteArray(Charsets.UTF_8))
    val suffix = digest.joinToString("") { byte ->
      (byte.toInt() and 0xff).toString(16).padStart(2, '0')
    }
    return KEY_PREFIX + suffix
  }

  companion object {
    private const val KEY_PREFIX = "deferred_sms:"
    private const val LEGACY_FORMAT_VERSION = "1"
    private const val LEGACY_FIELD_COUNT = 12
    private const val V2_FORMAT_VERSION = "2"
    private const val V2_FIELD_COUNT = 14
    private const val V3_FORMAT_VERSION = "3"
    private const val V3_FIELD_COUNT = 15
    private const val V4_FORMAT_VERSION = "4"
    private const val V4_FIELD_COUNT = 16
    private const val V5_FORMAT_VERSION = "5"
    private const val V5_FIELD_COUNT = 15
    private const val V6_FORMAT_VERSION = "6"
    private const val V6_FIELD_COUNT = 16
    private const val FORMAT_VERSION = "7"
    private const val FIELD_SEPARATOR = "\t"
    private const val FIELD_COUNT = 17
    private const val UTF_8 = "UTF-8"
    private const val MAX_QUEUE_SIZE = 100
    private val LOCK = Any()
  }
}
