package __PACKAGE__.sms.processing

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import __PACKAGE__.sms.parser.ParsedBankTransaction
import __PACKAGE__.sms.receiver.SmsAccountCandidate
import __PACKAGE__.sms.receiver.SmsAccountMatcher
import __PACKAGE__.sms.receiver.SmsDatabaseReadiness
import __PACKAGE__.sms.receiver.buildTransactionDatetime

class DeferredSmsQueueTest {
  @Test
  fun persistsOnlyParsedFieldsAndDeduplicatesByFingerprint() {
    val persistence = InMemoryDeferredSmsPersistence()
    val queue = DeferredSmsQueue(persistence)
    val transaction = deferredSms(2_000L, "fingerprint-1", merchant = "Coffee shop")

    assertEquals(DeferredSmsEnqueueResult.ENQUEUED, queue.enqueue(transaction))
    assertEquals(
        DeferredSmsEnqueueResult.DUPLICATE,
        queue.enqueue(transaction.copy(receivedAt = 3_000L)),
    )
    assertEquals(1, queue.entries().size)
    assertFalse(persistence.values.values.any { it.contains("raw SMS message") })
    assertEquals(transaction, queue.entries().single().transaction)
  }

  @Test
  fun masksReferencesBeforePersistenceAndClearsAllDeferredItems() {
    val persistence = InMemoryDeferredSmsPersistence()
    val queue = DeferredSmsQueue(persistence) { "a".repeat(64) }
    val transaction =
            deferredSms(2_000L, "fingerprint-reference").copy(
                    parsed =
                            deferredSms(2_000L, "fingerprint-reference").parsed.copy(
                                    referenceId = "ABC123456"
                            )
            )

    assertEquals(DeferredSmsEnqueueResult.ENQUEUED, queue.enqueue(transaction))
    assertTrue(persistence.values.values.none { it.contains("ABC123456") })
    assertEquals("XXXX3456", queue.entries().single().transaction?.parsed?.referenceId)

    assertTrue(queue.clear())
    assertTrue(queue.entries().isEmpty())
  }

  @Test
  fun recoversMultipleEntriesAndRetriesFailuresWithoutBlockingOthers() {
    val persistence = InMemoryDeferredSmsPersistence()
    val originalQueue = DeferredSmsQueue(persistence)
    val failed = deferredSms(1_000L, "fingerprint-failed")
    val succeeding = deferredSms(2_000L, "fingerprint-succeeding")
    originalQueue.enqueue(failed)
    originalQueue.enqueue(succeeding)

    val recoveredQueue = DeferredSmsQueue(persistence)
    val firstPass =
            recoveredQueue.replay { transaction ->
              if (transaction == failed) DeferredSmsReplayResult.KEEP
              else DeferredSmsReplayResult.PROCESSED
            }

    assertEquals(1, firstPass.processed)
    assertEquals(1, firstPass.retained)
    assertEquals(listOf(failed), recoveredQueue.entries().mapNotNull { it.transaction })

    val retryPass =
            recoveredQueue.replay { DeferredSmsReplayResult.PROCESSED }
    assertEquals(1, retryPass.processed)
    assertTrue(recoveredQueue.entries().isEmpty())
  }

  @Test
  fun confirmedDuplicatesAreRemovedAndReadinessRequiresExactSchemaVersion() {
      val persistence = InMemoryDeferredSmsPersistence()
      val queue = DeferredSmsQueue(persistence)
      queue.enqueue(deferredSms(1_000L, "fingerprint-duplicate"))
  
      val summary = queue.replay { DeferredSmsReplayResult.DUPLICATE }
  
      assertEquals(1, summary.duplicates)
      assertTrue(queue.entries().isEmpty())
      assertTrue(SmsDatabaseReadiness.isSchemaVersionReady(5, 5, 5))
      assertFalse(SmsDatabaseReadiness.isSchemaVersionReady(5, 4, 4))
      assertFalse(SmsDatabaseReadiness.isSchemaVersionReady(5, 5, 4))
      assertFalse(SmsDatabaseReadiness.isSchemaVersionReady(5, 5, null))
  }

  @Test
  fun leavesAllItemsQueuedWhenDatabaseIsNotReady() {
    val persistence = InMemoryDeferredSmsPersistence()
    val queue = DeferredSmsQueue(persistence)
    queue.enqueue(deferredSms(1_000L, "fingerprint-1"))
    queue.enqueue(deferredSms(2_000L, "fingerprint-2"))

    val summary = queue.replay { DeferredSmsReplayResult.NOT_READY }

    assertEquals(2, summary.retained)
    assertEquals(2, queue.entries().size)
  }

  @Test
  fun limitsQueueToOneHundredTransactions() {
      val queue = DeferredSmsQueue(InMemoryDeferredSmsPersistence())

      repeat(100) { index ->
          assertEquals(
              DeferredSmsEnqueueResult.ENQUEUED,
              queue.enqueue(deferredSms(index.toLong(), "fingerprint-$index")),
          )
      }

      assertEquals(
          DeferredSmsEnqueueResult.QUEUE_FULL,
          queue.enqueue(deferredSms(101L, "fingerprint-101")),
      )

      assertEquals(100, queue.entries().size)
  }

  @Test
  fun recognizesDuplicateEvenWhenQueueIsFull() {
      val queue = DeferredSmsQueue(InMemoryDeferredSmsPersistence())

      repeat(100) { index ->
          queue.enqueue(deferredSms(index.toLong(), "fingerprint-$index"))
      }

      assertEquals(
          DeferredSmsEnqueueResult.DUPLICATE,
          queue.enqueue(deferredSms(200L, "fingerprint-0")),
      )
  }

  @Test
  fun removesMalformedRecordsAndProcessesValidRecords() {
      val persistence = InMemoryDeferredSmsPersistence()
      val queue = DeferredSmsQueue(persistence)

      persistence.values["deferred_sms:malformed"] = "invalid-record"
      queue.enqueue(deferredSms(1_000L, "fingerprint-valid"))

      val summary = queue.replay { DeferredSmsReplayResult.PROCESSED }

      assertEquals(1, summary.processed)
      assertEquals(0, summary.malformedRemoveFailures)
      assertEquals(0, summary.retained)
      assertTrue(queue.entries().isEmpty())
  }

  @Test
  fun retainsMalformedRecordWhenRemovalFails() {
      val persistence = InMemoryDeferredSmsPersistence()
      val queue = DeferredSmsQueue(persistence)
      val malformedKey = "deferred_sms:malformed"

      persistence.values[malformedKey] = "invalid-record"
      persistence.failedRemovals.add(malformedKey)

      val summary = queue.replay { DeferredSmsReplayResult.PROCESSED }

      assertEquals(1, summary.malformedRemoveFailures)
      assertEquals(1, summary.retained)
      assertEquals("invalid-record", persistence.values[malformedKey])
  }

  @Test
  fun buildsTransactionDatetimeWithSeconds() {
      assertEquals(
          "2026-03-10T10:30:00",
          buildTransactionDatetime("2026-03-10", "10:30"),
      )
  }

  @Test
  fun preservesTransactionDatetimeWhenSecondsArePresent() {
      assertEquals(
          "2026-03-10T10:30:45",
          buildTransactionDatetime("2026-03-10", "10:30:45"),
      )
  }

  @Test
  fun defaultsMissingTransactionTimeToMidnight() {
      assertEquals(
          "2026-03-10T00:00:00",
          buildTransactionDatetime("2026-03-10", ""),
      )
  }

  @Test
  fun discardsCustomRuleTextBeforePersistence() {
    val persistence = InMemoryDeferredSmsPersistence()
    val queue = DeferredSmsQueue(persistence) { "a".repeat(64) }
    val base = deferredSms(4_000L, "fp-rule", merchant = "Merchant")
    val sensitiveMatchText = "Rs 500 spent at SpecialCoffeeKeyword UTR ABC123456 OTP 1234"
    val withMatchText =
            base.copy(
                    parsed = base.parsed.copy(referenceId = "ABC123456"),
                    matchText = sensitiveMatchText,
            )

    assertEquals(DeferredSmsEnqueueResult.ENQUEUED, queue.enqueue(withMatchText))
    assertFalse(persistence.values.values.any { it.contains(sensitiveMatchText) })
    assertFalse(persistence.values.values.any { it.contains("ABC123456") })
    val replayed = queue.entries().single().transaction
    assertEquals(null, replayed?.matchText)
    assertEquals("Merchant", replayed?.parsed?.merchant)
    assertEquals("XXXX3456", replayed?.parsed?.referenceId)
  }

  @Test
  fun retainsReferenceWhenNativeFingerprintingFailsAndContinuesOtherEntries() {
    val persistence = InMemoryDeferredSmsPersistence()
    val queue = DeferredSmsQueue(persistence) { "a".repeat(64) }
    val withoutReference = deferredSms(2_000L, "fp-without-reference")
    assertEquals(DeferredSmsEnqueueResult.ENQUEUED, queue.enqueue(withoutReference))

    val retryKey = "deferred_sms:retry-reference"
    val rawMatchText = "Rs 125 spent at Shop UTR ABC123456"
    val record =
            listOf(
                            "1",
                            "1000",
                            "fp-retry-reference",
                            "expense",
                            "12500",
                            "2026-03-10",
                            "10%3A20%3A30",
                            "0",
                            "1upi",
                            "0",
                            "1ABC123456",
                            "85",
                            "0",
                            "1${java.net.URLEncoder.encode(rawMatchText, "UTF-8")}",
                            "0",
                            "0",
                            "0",
                            "0",
                    )
                    .joinToString("\t")
    persistence.put(retryKey, record)

    val replayed = mutableListOf<String>()
    val failingQueue = DeferredSmsQueue(persistence) {
      throw IllegalStateException("Keystore unavailable")
    }
    val summary =
            failingQueue.replay { transaction ->
              replayed += transaction.parsed.fingerprint
              DeferredSmsReplayResult.PROCESSED
            }

    assertEquals(listOf("fp-without-reference"), replayed)
    assertEquals(1, summary.retained)
    assertEquals(1, summary.fingerprintFailures)
    val protectedRetry = persistence.values[retryKey]!!.split("\t")
    assertEquals("1", protectedRetry[0])
    assertEquals(18, protectedRetry.size)
    assertEquals("1ABC123456", protectedRetry[10])
    assertEquals("0", protectedRetry[13])
    assertFalse(persistence.values[retryKey]!!.contains(rawMatchText))

    val recoveredQueue = DeferredSmsQueue(persistence) { "c".repeat(64) }
    val recovered =
            recoveredQueue.entries().single { it.key == retryKey }.transaction
    assertEquals("XXXX3456", recovered?.parsed?.referenceId)
    assertEquals("c".repeat(64), recovered?.referenceHmac)
    assertEquals(null, recovered?.matchText)
    assertFalse(persistence.values[retryKey]!!.contains("ABC123456"))
  }

  @Test
  fun doesNotReplayOrDeleteRecordWhenEncryptionPersistenceFails() {
    val persistence = InMemoryDeferredSmsPersistence()
    val retryKey = "deferred_sms:write-failure"
    val record =
            listOf(
                            "1",
                            "1000",
                            "fp-write-failure",
                            "expense",
                            "12500",
                            "2026-03-10",
                            "10%3A20%3A30",
                            "1ABCD.EFGHIJ1",
                            "1upi",
                            "0",
                            "1ABC123456",
                            "85",
                            "0",
                            "1${java.net.URLEncoder.encode("SMS body UTR ABC123456", "UTF-8")}",
                            "0",
                            "0",
                            "0",
                            "0",
                    )
                    .joinToString("\t")
    persistence.put(retryKey, record)
    persistence.failedWrites.add(retryKey)

    val replayed = mutableListOf<String>()
    val queue = DeferredSmsQueue(persistence) { "d".repeat(64) }
    val summary =
            queue.replay { transaction ->
              replayed += transaction.parsed.fingerprint
              DeferredSmsReplayResult.PROCESSED
            }

    assertTrue(replayed.isEmpty())
    assertEquals(1, summary.retained)
    assertEquals(1, summary.persistenceFailures)
    assertEquals(record, persistence.values[retryKey])

    persistence.failedWrites.remove(retryKey)
    val recovered = DeferredSmsQueue(persistence) { "d".repeat(64) }
            .entries()
            .single { it.key == retryKey }
            .transaction
    assertEquals("XXXX3456", recovered?.parsed?.referenceId)
    assertEquals("d".repeat(64), recovered?.referenceHmac)
    assertEquals(null, recovered?.matchText)
    assertNull(recovered?.parsed?.merchant)
    assertFalse(persistence.values[retryKey]!!.contains("ABC123456"))
  }

  @Test
  fun preservesNormalizedInstitutionCodeOnReplay() {
    val persistence = InMemoryDeferredSmsPersistence()
    val queue = DeferredSmsQueue(persistence)

    val hdfcDeferred =
            deferredSms(6_000L, "fp-hdfc").copy(
                    parsed =
                            deferredSms(6_000L, "fp-hdfc").parsed.copy(
                                    institutionCode = " hdfc "
                            )
            )
    val sbiDeferred =
            deferredSms(7_000L, "fp-sbi").copy(
                    parsed =
                            deferredSms(7_000L, "fp-sbi").parsed.copy(
                                    institutionCode = "SBI"
                            )
            )

    assertEquals(DeferredSmsEnqueueResult.ENQUEUED, queue.enqueue(hdfcDeferred))
    assertEquals(DeferredSmsEnqueueResult.ENQUEUED, queue.enqueue(sbiDeferred))

    val noInstitution =
            listOf(
                            "1",
                            "8000",
                            "fp-no-inst",
                            "expense",
                            "30000",
                            "2026-03-10",
                            "10%3A20%3A30",
                            "0",
                            "1upi",
                            "0",
                            "0",
                            "85",
                            "0",
                            "0",
                            "0",
                            "0",
                            "0",
                            "0",
                        )
                    .joinToString("\t")
    persistence.put("deferred_sms:no-inst", noInstitution)

    val replayed = mutableListOf<DeferredSmsTransaction>()
    val summary =
            queue.replay { tx ->
              replayed += tx
              DeferredSmsReplayResult.PROCESSED
            }

    assertEquals(3, summary.processed)
    val replayedHdfc = replayed.find { it.parsed.fingerprint == "fp-hdfc" }!!
    val replayedSbi = replayed.find { it.parsed.fingerprint == "fp-sbi" }!!
    val replayedNoInst = replayed.find { it.parsed.fingerprint == "fp-no-inst" }!!

    assertEquals("HDFC", replayedHdfc.parsed.institutionCode)
    assertEquals("SBI", replayedSbi.parsed.institutionCode)
    assertEquals(null, replayedNoInst.parsed.institutionCode)

    // Replayed HDFC SMS must select HDFC account even when SBI is shared default
    val hdfcAccount = SmsAccountCandidate("acc-hdfc", "HDFC Bank", "bank", false, "HDFC", "1234")
    val sbiAccount = SmsAccountCandidate("acc-sbi", "SBI Bank", "bank", false, "SBI", "9999")
    val matchedId =
            SmsAccountMatcher.suggestAccountId(
                    accounts = listOf(hdfcAccount, sbiAccount),
                    type = replayedHdfc.parsed.type,
                    paymentMethod = replayedHdfc.parsed.paymentMethod,
                    maskedAccount = replayedHdfc.parsed.maskedAccount,
                    institutionCode = replayedHdfc.parsed.institutionCode,
                    defaultAccountId = sbiAccount.id,
            )
    assertEquals(hdfcAccount.id, matchedId)
  }

  @Test
  fun writesRecordsWithReferenceHmac() {
    val persistence = InMemoryDeferredSmsPersistence()
    val queue = DeferredSmsQueue(persistence) { "b".repeat(64) }
    val current =
            deferredSms(8_000L, "fp-current").copy(
                    parsed = deferredSms(8_000L, "fp-current").parsed.copy(
                            referenceId = "ABC123456",
                    ),
                    referenceHmac = "a".repeat(64),
            )

    assertEquals(DeferredSmsEnqueueResult.ENQUEUED, queue.enqueue(current))
    val currentRecord = persistence.values.values.single().split("\t")
    assertEquals("1", currentRecord.first())
    assertEquals(18, currentRecord.size)
    assertEquals("b".repeat(64), queue.entries().single().transaction?.referenceHmac)
    assertEquals("XXXX3456", queue.entries().single().transaction?.parsed?.referenceId)
    val queueWithoutFingerprinting =
            DeferredSmsQueue(persistence) { throw IllegalStateException("Should not be called") }
    assertEquals(
            "b".repeat(64),
            queueWithoutFingerprinting.entries().single().transaction?.referenceHmac,
    )
  }

  private fun deferredSms(
          receivedAt: Long,
          fingerprint: String,
          merchant: String? = null,
  ): DeferredSmsTransaction =
          DeferredSmsTransaction(
                  receivedAt,
                  ParsedBankTransaction(
                          type = "expense",
                          amountPaise = 12_500L,
                          localDate = "2026-03-10",
                          localTime = "10:20:30",
                          merchant = merchant,
                          paymentMethod = "upi",
                          maskedAccount = null,
                          referenceId = null,
                          confidence = 85,
                          fingerprint = fingerprint,
                  ),
          )

  private class InMemoryDeferredSmsPersistence : DeferredSmsPersistence {
    val values = linkedMapOf<String, String>()
    val failedRemovals = mutableSetOf<String>()
    val failedWrites = mutableSetOf<String>()

    override fun get(key: String): String? = values[key]

    override fun put(key: String, value: String): Boolean {
      if (key in failedWrites) return false
      values[key] = value
      return true
    }

    override fun remove(key: String): Boolean {
        if (key in failedRemovals) return false
        return values.remove(key) != null
    }

    override fun keys(prefix: String): List<String> = values.keys.filter { it.startsWith(prefix) }
  }
}
