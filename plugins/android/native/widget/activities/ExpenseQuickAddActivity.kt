package __PACKAGE__.widget.activities

import android.app.Activity
import android.app.KeyguardManager
import android.content.ContentValues
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.text.InputType
import android.view.ViewGroup
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import __PACKAGE__.database.KhisafeDatabaseManager
import __PACKAGE__.sms.receiver.SmsDatabaseReadiness
import __PACKAGE__.widget.providers.ExpenseWidgetProvider
import java.math.BigDecimal
import java.math.RoundingMode
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.Executors

class ExpenseQuickAddActivity : Activity() {
  private val dbExecutor = Executors.newSingleThreadExecutor()
  private val categories = mutableListOf<PickerItem>()
  private val accounts = mutableListOf<AccountItem>()
  private lateinit var amountInput: EditText
  private lateinit var categorySpinner: Spinner
  private lateinit var accountSpinner: Spinner
  private lateinit var paymentSpinner: Spinner
  private lateinit var saveButton: Button
  private var isSaving = false

  override fun onDestroy() {
    dbExecutor.shutdown()
    super.onDestroy()
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (biometricLockEnabled()) {
      val keyguard = getSystemService(KEYGUARD_SERVICE) as KeyguardManager
      val intent =
              keyguard.createConfirmDeviceCredentialIntent(
                      "Unlock Khisafe",
                      "Confirm your identity to add an expense",
              )
      if (intent == null) {
        finish()
        return
      }
      startActivityForResult(intent, CONFIRM_CREDENTIAL_REQUEST)
      return
    }
    initialize()
  }

  override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
    super.onActivityResult(requestCode, resultCode, data)
    if (requestCode == CONFIRM_CREDENTIAL_REQUEST && resultCode == RESULT_OK) {
      initialize()
    } else {
      finish()
    }
  }

  private fun initialize() {
    dbExecutor.execute {
      try {
        readPickerItems()
        runOnUiThread {
          if (!isFinishing && !isDestroyed) {
            showForm()
          }
        }
      } catch (error: Exception) {
        runOnUiThread {
          if (!isFinishing && !isDestroyed) {
            Toast.makeText(
                    this,
                    "Open Khisafe once, then try the widget again.",
                    Toast.LENGTH_LONG,
            ).show()
            finish()
          }
        }
      }
    }
  }

  private fun readPickerItems() {
    KhisafeDatabaseManager.get(this).withDatabase { db ->
      if (!SmsDatabaseReadiness.isReady(this, db)) {
        throw IllegalStateException("Expense database has not been initialized")
      }
      db.rawQuery(
                      "SELECT id, name FROM categories WHERE kind = 'expense' AND is_archived = 0 ORDER BY sort_order, name",
                      null,
              )
              .use { cursor ->
                while (cursor.moveToNext()) categories.add(
                        PickerItem(cursor.getString(0), cursor.getString(1))
                )
              }
      db.rawQuery(
                      "SELECT id, name, type FROM accounts WHERE is_archived = 0 ORDER BY name COLLATE NOCASE",
                      null,
              )
              .use { cursor ->
                while (cursor.moveToNext()) accounts.add(
                        AccountItem(cursor.getString(0), cursor.getString(1), cursor.getString(2))
                )
              }
      if (categories.isEmpty()) throw IllegalStateException("No active expense categories")
      if (accounts.isEmpty()) throw IllegalStateException("No active accounts")
    }
  }

  private fun biometricLockEnabled(): Boolean =
          KhisafeDatabaseManager.get(this).withDatabase { db ->
      if (!SmsDatabaseReadiness.isReady(this, db)) return@withDatabase false
      db.rawQuery(
                      "SELECT value FROM app_settings WHERE key = ?",
                      arrayOf("biometric_lock_enabled"),
              )
              .use { cursor -> cursor.moveToFirst() && cursor.getString(0) == "1" }
          }

  private fun showForm() {
    val root =
            LinearLayout(this).apply {
              orientation = LinearLayout.VERTICAL
              setPadding(dp(22), dp(18), dp(22), dp(22))
              setBackgroundColor(Color.rgb(247, 249, 248))
            }
    root.addView(
            TextView(this).apply {
              text = "Quick add expense"
              textSize = 23f
              setTextColor(Color.rgb(24, 35, 33))
              setPadding(0, 0, 0, dp(4))
            },
            matchWidth()
    )
    root.addView(
            TextView(this).apply {
              text = "Saved directly to your local expense ledger"
              textSize = 13f
              setTextColor(Color.rgb(99, 116, 109))
              setPadding(0, 0, 0, dp(18))
            },
            matchWidth()
    )

    amountInput =
            EditText(this).apply {
              hint = "Amount in ₹"
              inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL
              textSize = 18f
              setSingleLine(true)
            }
    root.addView(amountInput, matchWidth())

    addLabel(root, "Category")
    categorySpinner = spinner(categories.map { it.name })
    root.addView(categorySpinner, matchWidth())

    addLabel(root, "Account")
    accountSpinner = spinner(accounts.map { it.name })
    root.addView(accountSpinner, matchWidth())

    addLabel(root, "Payment method")
    val paymentMethods =
            listOf(
                    PickerItem("cash", "Cash"),
                    PickerItem("upi", "UPI"),
                    PickerItem("debit_card", "Debit card"),
                    PickerItem("credit_card", "Credit card"),
                    PickerItem("bank_transfer", "Bank transfer"),
                    PickerItem("other", "Other"),
            )
    paymentSpinner = spinner(paymentMethods.map { it.name })
    root.addView(paymentSpinner, matchWidth())

    saveButton =
            Button(this).apply {
              text = "Save expense"
              isAllCaps = false
              setTextColor(Color.WHITE)
              setBackgroundColor(Color.rgb(14, 118, 104))
              setOnClickListener { saveExpense(paymentMethods) }
            }
    val saveParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(50))
    saveParams.topMargin = dp(18)
    root.addView(saveButton, saveParams)
    setContentView(root)
  }

  private fun saveExpense(paymentMethods: List<PickerItem>) {
    if (isSaving) return
    val paise =
            try {
              val normalized = amountInput.text.toString().trim().replace(",", "")
              val exact =
                      BigDecimal(normalized)
                              .setScale(2, RoundingMode.UNNECESSARY)
                              .movePointRight(2)
                              .longValueExact()
              if (exact <= 0L || exact > MAX_SAFE_PAISE)
                      throw NumberFormatException("Amount is out of range")
              exact
            } catch (_: NumberFormatException) {
              Toast.makeText(
                              this,
                              "Enter a valid amount with up to 2 decimal places.",
                              Toast.LENGTH_LONG
                      )
                      .show()
              return
            } catch (_: ArithmeticException) {
              Toast.makeText(
                              this,
                              "Enter a valid amount with up to 2 decimal places.",
                              Toast.LENGTH_LONG
                      )
                      .show()
              return
            }

    val category = categories.getOrNull(categorySpinner.selectedItemPosition)
    val account = accounts.getOrNull(accountSpinner.selectedItemPosition)
    if (category == null || account == null) {
      Toast.makeText(this, "Choose an active category and account.", Toast.LENGTH_LONG).show()
      return
    }
    val selectedPayment =
            paymentMethods.getOrNull(paymentSpinner.selectedItemPosition) ?: paymentMethods[0]
    val paymentMethod = if (account.type == "credit_card") "credit_card" else selectedPayment.id

    isSaving = true
    saveButton.isEnabled = false
    dbExecutor.execute {
      try {
        KhisafeDatabaseManager.get(this).withExclusiveTransaction { db ->
          if (!SmsDatabaseReadiness.isReady(this, db)) {
            throw IllegalStateException("Expense database has not been initialized")
          }
          val transactionId = UUID.randomUUID().toString()
          val activeCategory =
                  db.rawQuery(
                                  "SELECT 1 FROM categories WHERE id = ? AND kind = 'expense' AND is_archived = 0",
                                  arrayOf(category.id),
                          )
                          .use { it.moveToFirst() }
          val activeAccount =
                  db.rawQuery(
                                  "SELECT 1 FROM accounts WHERE id = ? AND is_archived = 0",
                                  arrayOf(account.id),
                          )
                          .use { it.moveToFirst() }
          if (!activeCategory || !activeAccount)
                  throw IllegalStateException("Selected item is no longer active")

          val now = isoTimestamp()
          val transactionDate = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
          val localTime = SimpleDateFormat("HH:mm:ss", Locale.US).format(Date())
          val values =
                  ContentValues().apply {
                    put("id", transactionId)
                    put("type", "expense")
                    put("amount_paise", paise)
                    put("category_id", category.id)
                    put("account_id", account.id)
                    putNull("counterparty_account_id")
                    put("payment_method", paymentMethod)
                    put("local_date", transactionDate)
                    put("local_time", localTime)
                    put("transaction_datetime", "${transactionDate}T${localTime}")
                    putNull("note")
                    putNull("merchant")
                    putNull("linked_transaction_id")
                    put("created_at", now)
                    put("updated_at", now)
                  }
          db.insertOrThrow("transactions", null, values)
        }
        ExpenseWidgetProvider.refreshAll(this)
        runOnUiThread {
          if (!isFinishing && !isDestroyed) {
            Toast.makeText(this, "Expense saved.", Toast.LENGTH_SHORT).show()
            finish()
          }
        }
      } catch (error: Exception) {
        runOnUiThread {
          if (!isFinishing && !isDestroyed) {
            isSaving = false
            saveButton.isEnabled = true
            Toast.makeText(
                    this,
                    "Could not save expense. Reopen the app and try again.",
                    Toast.LENGTH_LONG,
            ).show()
          }
        }
      }
    }
  }

  private fun spinner(labels: List<String>): Spinner =
          Spinner(this).apply {
            adapter =
                    ArrayAdapter(
                            this@ExpenseQuickAddActivity,
                            android.R.layout.simple_spinner_dropdown_item,
                            labels
                    )
          }

  private fun addLabel(root: LinearLayout, text: String) {
    root.addView(
            TextView(this).apply {
              this.text = text
              textSize = 13f
              setTextColor(Color.rgb(24, 35, 33))
              setPadding(0, dp(12), 0, dp(3))
            },
            matchWidth()
    )
  }

  private fun matchWidth() =
          LinearLayout.LayoutParams(
                  ViewGroup.LayoutParams.MATCH_PARENT,
                  ViewGroup.LayoutParams.WRAP_CONTENT
          )

  private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

  private fun isoTimestamp(): String {
    val formatter = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
    formatter.timeZone = java.util.TimeZone.getTimeZone("UTC")
    return formatter.format(Date())
  }

  private data class PickerItem(val id: String, val name: String)
  private data class AccountItem(val id: String, val name: String, val type: String)

  companion object {
    private const val MAX_SAFE_PAISE = 9007199254740991L
    private const val CONFIRM_CREDENTIAL_REQUEST = 7101
  }
}
