package __PACKAGE__.sms.receiver

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Test

class BankSmsDatabasePathTest {
  @Test
  fun usesExpoSqliteDefaultDatabaseDirectory() {
    val filesDirectory = File("/data/user/0/__PACKAGE__/files")

    assertEquals(
            File(filesDirectory, "SQLite/khisafe.db"),
            expoSqliteDatabaseFile(filesDirectory, "khisafe.db"),
    )
  }

  @Test
  fun reassemblesMultipartBodyWithoutAddingCharacters() {
    assertEquals(
            "Received Rs.2001.00 credited",
            joinSmsMessageParts(listOf("Received Rs.2001.00 ", "credited")),
    )
  }
}
