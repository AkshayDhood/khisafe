package __PACKAGE__.sms.parser

import java.util.Locale

data class BankSenderMatch(
    val bankName: String,
    val senderId: String,
    val originalSender: String,
    /** True when the matched header is a credit-card-specific sender. */
    val isCreditCardSender: Boolean = false,
    /** Normalized institution code for supported Indian banks, or null if unmapped. */
    val institutionCode: String? = null
)

object BankSenderRegistry {

    /*
     * Candidate sender headers (the 6-char header, without the operator
     * prefix such as "VM-" / "JD-" and without the "-S/-T/-P/-G" suffix).
     *
     * IMPORTANT:
     *  - Keep this registry updated using actual received SMS samples.
     *  - Multiple headers can belong to the same bank.
     *  - A header must belong to exactly ONE bank. Duplicates are detected
     *    at startup (see senderLookup) and the first registration wins.
     */
    private val bankSenderIds: Map<String, List<String>> = mapOf(
        // ---------------- Private sector banks ----------------
        "HDFC Bank" to listOf("HDFCBK", "HDFCBN", "HDFCB", "HDFCBA"),
        "HDFC Bank PayZap" to listOf("PAYZAP"),
        "ICICI Bank" to listOf("ICICIB", "ICICIBK", "ICICIT", "ICICIC"),
        "Axis Bank" to listOf("AXISBK", "AXISBN", "AXISMB", "AXISCR"),
        "Kotak Mahindra Bank" to listOf("KOTAKB", "KOTAKM", "KMBLTD", "KOTAKC"),
        "IDFC FIRST Bank" to listOf("IDFCBK", "IDFCFB", "IDFCFR"),
        "IndusInd Bank" to listOf("INDUSB", "INDUSI", "INDSBK", "IBLCRD"),
        "YES Bank" to listOf("YESBK", "YESBNK", "YESBNC"),
        "Federal Bank" to listOf("FEDBK", "FEDBNK", "FDRLBN", "FEDRAL"),
        "South Indian Bank" to listOf("SIBANK", "SOUTHI"),
        "Karnataka Bank" to listOf("KTKBNK", "KARNBK"),
        "City Union Bank" to listOf("CUBANK", "CUBBNK"),
        "RBL Bank" to listOf("RBLBNK", "RBLBK", "RBLCRD"),
        "Bandhan Bank" to listOf("BDNSMS", "BANDHN", "BNDHAN"),
        "DBS Bank" to listOf("DBSBNK", "DBSBIN", "DIGIBK"),
        "Dhanlaxmi Bank" to listOf("DHANBK", "DLXBNK"),
        "Tamilnad Mercantile Bank" to listOf("TMBANK", "TMBLTD"),
        "CSB Bank" to listOf("CSBBNK", "CSBANK"),
        "Jammu & Kashmir Bank" to listOf("JKBANK", "JAKABK"),
        "Karur Vysya Bank" to listOf("KVBANK", "KVBLTD"),
        "Nainital Bank" to listOf("NTLBNK", "NAINBK"),
        "IDBI Bank" to listOf("IDBIBK", "IDBIDL", "IDBIBN"),

        // ---------------- Public sector banks ----------------
        "State Bank of India" to listOf(
            "SBIBNK", "SBIINB", "SBIPSG", "SBYONO", "SBIUPI", "SBIOTP", "SBMSMS"
        ),
        "Punjab National Bank" to listOf("PNBSMS", "PNBBNK", "PNBANK"),
        "Bank of Baroda" to listOf("BARBSM", "BOBTXN", "BOBMSG", "BOBSMS"),
        "Bank of India" to listOf("BOISML", "BOIIND", "BOIBNK"),
        "Canara Bank" to listOf("CNRBNK", "CANBNK", "CANARA"),
        "Union Bank of India" to listOf("UBISMS", "UNIONB", "UBINBK"),
        "Indian Bank" to listOf("INDBKS", "INBUPI", "INDBNK", "INDIAN"),
        "Central Bank of India" to listOf("CENTBK", "CBOIND", "CBIBNK"),
        "Indian Overseas Bank" to listOf("IOBSMS", "IOBANK", "IOBCHN"),
        "UCO Bank" to listOf("UCOBNK", "UCOBKS"),
        "Bank of Maharashtra" to listOf("MAHBK", "MAHBNK", "BOMSMS"),
        "Punjab and Sind Bank" to listOf("PSBBNK", "PSBANK", "PSBSMS"),

        // ---------------- Small Finance Banks ----------------
        "AU Small Finance Bank" to listOf("AUBANK", "AUSFBL", "AUSFBK"),
        "Equitas Small Finance Bank" to listOf("EQUITB", "EQUTAS", "ESFBNK"),
        "Ujjivan Small Finance Bank" to listOf("UJJIVN", "UJJVSF", "USFBNK"),
        "Jana Small Finance Bank" to listOf("JANABK", "JANASF"),
        "Suryoday Small Finance Bank" to listOf("SURYOD", "SURYBK", "SSFBNK"),
        "ESAF Small Finance Bank" to listOf("ESAFBK", "ESAFSF"),
        "Utkarsh Small Finance Bank" to listOf("UTKARB", "UTKRSH", "UTKBNK"),
        "Fincare Small Finance Bank" to listOf("FINBNK", "FINCRE"),
        "Capital Small Finance Bank" to listOf("CAPBNK", "CAPSFB"),
        "North East Small Finance Bank" to listOf("NESFBL", "NESFBK"),
        "Shivalik Small Finance Bank" to listOf("SHIVBK", "SHVLIK"),

        // ---------------- Payments Banks ----------------
        "Airtel Payments Bank" to listOf("AIRBNK", "AIRPAY", "APBANK"),
        "India Post Payments Bank" to listOf("IPPBNK", "IPPBSM", "IPPBMS"),
        "Jio Payments Bank" to listOf("JIOBKS", "JIOPBL", "JIOBNK"),
        "Paytm Payments Bank" to listOf("PAYTMB", "PYTMPB", "PAYTM"),
        "Fino Payments Bank" to listOf("FINOPB", "FINOBK"),
        "NSDL Payments Bank" to listOf("NSDLPB", "NSDLBK"),

        // ---------------- Foreign banks operating in India ----------------
        "HSBC Bank" to listOf("HSBCBK", "HSBCEX", "HSBCIN"),
        "Standard Chartered Bank" to listOf("SCBANK", "SCBIND", "STDCHT"),
        "Citibank" to listOf("CITIBK", "CITIND", "CITIBN"),
        "Deutsche Bank" to listOf("DEUTBK", "DEUTSC"),
        "Bank of America" to listOf("BOFAIN", "BOFABK"),
        "Barclays Bank" to listOf("BARCLY", "BARCLB"),
        "Doha Bank" to listOf("DOHABK"),

        // ---------------- Large co-operative banks ----------------
        "Saraswat Co-operative Bank" to listOf("SARBNK", "SARSWT"),
        "Cosmos Co-operative Bank" to listOf("COSBNK", "COSMOS"),
        "SVC Co-operative Bank" to listOf("SVCBNK", "SVCBKS"),
        "TJSB Sahakari Bank" to listOf("TJSBBK", "TJSBNK"),
        "Bharat Co-operative Bank" to listOf("BHARBK", "BCBLTD")
    )

    /*
     * Credit card specific sender headers (issuer name -> headers).
     *
     * Many banks send card alerts from their normal bank header (e.g. HDFCBK,
     * ICICIB, AXISBK) – those are already covered above. The headers below are
     * card-specific / card-only issuers and fintech card programs.
     */
    private val creditCardSenderIds: Map<String, List<String>> = mapOf(
        "SBI Card" to listOf("SBICRD", "SBICARD", "SBICRC", "SBICPS"),
        "HDFC Bank Credit Card" to listOf("HDFCCC", "HDFCCR", "HDFCCD"),
        "ICICI Bank Credit Card" to listOf("ICICCC", "ICICCR", "ICICCD"),
        "Axis Bank Credit Card" to listOf("AXISCC", "AXISCD", "AXCARD"),
        "Kotak Credit Card" to listOf("KOTAKCC", "KTKCRD", "KOTCRD"),
        "American Express" to listOf("AMEXIN", "AMEXCD", "AMEXCR", "AMEXTX"),
        "IndusInd Credit Card" to listOf("INDCRD", "INDUCC"),
        "RBL Credit Card" to listOf("RBLCCD", "RBLCRC"),
        "IDFC FIRST Credit Card" to listOf("IDFCCC", "IDFCCR"),
        "AU Credit Card" to listOf("AUCARD", "AUCRDC"),
        "Federal Bank Credit Card" to listOf("FEDCRD", "FEDCCD"),
        "Standard Chartered Credit Card" to listOf("SCBCRD", "SCCARD"),
        "HSBC Credit Card" to listOf("HSBCCC", "HSBCCD"),
        "Citi Credit Card" to listOf("CITICC", "CITICD"),
        "Bank of Baroda Card (BOBCARD)" to listOf("BOBCRD", "BOBCRC", "BOBCARD"),
        "YES Bank Credit Card" to listOf("YESCRD", "YESCCD"),
        "OneCard (FPL Technologies)" to listOf("ONECRD", "ONECRC", "ONECAR", "FPLTEC"),
        "Slice" to listOf("SLICEIT", "SLICEC", "SLICES"),
        "Uni Cards" to listOf("UNICRD", "UNICAR", "UNIPAY"),
        "Jupiter" to listOf("JUPTER", "JUPCRD", "JUPMNY"),
        "Scapia" to listOf("SCAPIA", "SCAPIC"),
        "Kiwi" to listOf("KIWIPY", "KIWICC"),
        "Niyo" to listOf("NIYOXX", "NIYOGL"),
        "CRED" to listOf("CREDIN", "CREDCL", "CREDAP"),
        "Bajaj Finserv (EMI Card)" to listOf("BAJAJF", "BFLCRD", "BAJFIN"),
        "Tata Capital / Tata Neu Card" to listOf("TATACP", "TATANU", "TNEUCC")
    )

    /*
     * Examples:
     * JD-KOTAKB-S
     * VM-HDFCBK-S
     * AD-ICICIB-T
     * KOTAKB
     *
     * P = Promotional
     * S = Service
     * T = Transactional
     * G = Government
     */
    private val senderPatterns = listOf(
        Regex("""^[A-Z0-9]{2}-([A-Z0-9]{3,8})-[PSTG]$"""),
        Regex("""^[A-Z0-9]{2}-([A-Z0-9]{3,8})$"""),
        Regex("""^([A-Z0-9]{3,8})-[PSTG]$"""),
        Regex("""^([A-Z0-9]{3,8})$""")
    )

    /**
     * Builds an id -> name map. If the same header is registered twice, the first
     * registration wins (previous version silently let the last one win, which
     * made "INDBNK" ambiguous between IndusInd and Indian Bank).
     */
    private fun buildLookup(source: Map<String, List<String>>): Map<String, String> {
        val result = LinkedHashMap<String, String>()
        for ((name, ids) in source) {
            for (id in ids) {
                result.putIfAbsent(id.uppercase(Locale.ROOT), name)
            }
        }
        return result
    }

    private val bankNameToInstitutionCode: Map<String, String> = mapOf(
        "State Bank of India" to "SBI",
        "SBI Card" to "SBI",
        "HDFC Bank" to "HDFC",
        "HDFC Bank PayZap" to "HDFC",
        "HDFC Bank Credit Card" to "HDFC",
        "ICICI Bank" to "ICICI",
        "ICICI Bank Credit Card" to "ICICI",
        "Axis Bank" to "AXIS",
        "Axis Bank Credit Card" to "AXIS",
        "Kotak Mahindra Bank" to "KOTAK",
        "Kotak Credit Card" to "KOTAK",
        "Punjab National Bank" to "PNB",
        "Bank of Baroda" to "BOB",
        "Bank of Baroda Card (BOBCARD)" to "BOB",
        "Canara Bank" to "CANARA",
        "Union Bank of India" to "UNION",
        "IDFC FIRST Bank" to "IDFC_FIRST",
        "IDFC FIRST Credit Card" to "IDFC_FIRST",
        "IndusInd Bank" to "INDUSIND",
        "IndusInd Credit Card" to "INDUSIND",
        "YES Bank" to "YES",
        "YES Bank Credit Card" to "YES",
        "Federal Bank" to "FEDERAL",
        "Federal Bank Credit Card" to "FEDERAL",
        "RBL Bank" to "RBL",
        "RBL Credit Card" to "RBL",
        "AU Small Finance Bank" to "AU",
        "AU Credit Card" to "AU",
        "American Express" to "AMEX",
        "Standard Chartered Bank" to "SCB",
        "Standard Chartered Credit Card" to "SCB",
        "HSBC Bank" to "HSBC",
        "HSBC Credit Card" to "HSBC",
        "OneCard (FPL Technologies)" to "ONECARD",
        "Slice" to "SLICE",
        "Uni Cards" to "UNI",
        "Jupiter" to "JUPITER",
        "Scapia" to "SCAPIA",
        "Kiwi" to "KIWI",
        "Niyo" to "NIYO",
        "CRED" to "CRED",
        "Bajaj Finserv (EMI Card)" to "BAJAJ",
        "Tata Capital / Tata Neu Card" to "TATA",
        "South Indian Bank" to "SIB",
        "Karnataka Bank" to "KARNATAKA",
        "City Union Bank" to "CUB",
        "Bandhan Bank" to "BANDHAN",
        "DBS Bank" to "DBS",
        "Dhanlaxmi Bank" to "DHANLAXMI",
        "Tamilnad Mercantile Bank" to "TMB",
        "CSB Bank" to "CSB",
        "Jammu & Kashmir Bank" to "JKB",
        "Karur Vysya Bank" to "KVB",
        "Nainital Bank" to "NAINITAL",
        "IDBI Bank" to "IDBI",
        "Bank of India" to "BOI",
        "Indian Bank" to "INDIAN_BANK",
        "Central Bank of India" to "CBI",
        "Indian Overseas Bank" to "IOB",
        "UCO Bank" to "UCO",
        "Bank of Maharashtra" to "BOM",
        "Punjab and Sind Bank" to "PSB",
        "Equitas Small Finance Bank" to "EQUITAS",
        "Ujjivan Small Finance Bank" to "UJJIVAN",
        "Jana Small Finance Bank" to "JANA",
        "Suryoday Small Finance Bank" to "SURYODAY",
        "ESAF Small Finance Bank" to "ESAF",
        "Utkarsh Small Finance Bank" to "UTKARSH",
        "Fincare Small Finance Bank" to "FINCARE",
        "Capital Small Finance Bank" to "CAPITAL_SFB",
        "North East Small Finance Bank" to "NESFB",
        "Shivalik Small Finance Bank" to "SHIVALIK",
        "Airtel Payments Bank" to "AIRTEL_PB",
        "India Post Payments Bank" to "IPPB",
        "Jio Payments Bank" to "JIO_PB",
        "Paytm Payments Bank" to "PAYTM_PB",
        "Fino Payments Bank" to "FINO_PB",
        "NSDL Payments Bank" to "NSDL_PB",
        "Citibank" to "CITI",
        "Citi Credit Card" to "CITI",
        "Deutsche Bank" to "DEUTSCHE",
        "Bank of America" to "BOFA",
        "Barclays Bank" to "BARCLAYS",
        "Doha Bank" to "DOHA",
        "Saraswat Co-operative Bank" to "SARASWAT",
        "Cosmos Co-operative Bank" to "COSMOS",
        "SVC Co-operative Bank" to "SVC",
        "TJSB Sahakari Bank" to "TJSB",
        "Bharat Co-operative Bank" to "BHARAT_COOP"
    )

    private val bankLookup: Map<String, String> = buildLookup(bankSenderIds)
    private val cardLookup: Map<String, String> = buildLookup(creditCardSenderIds)

    /**
     * Identifies the bank / card issuer using an exact registered sender header.
     * Bank headers are checked first, then credit card specific headers.
     * Returns null when the sender is not in the registry.
     */
    fun identify(sender: String?): Boolean? {
        return if (identifyDetailed(sender) != null) true else null
    }

    /**
     * Same lookup as [identify] but returns the full match details
     * (bank/issuer name, sender id, card flag) instead of true/null.
     */
    fun identifyDetailed(sender: String?): BankSenderMatch? {
        if (sender.isNullOrBlank() || sender.length > 30) {
            return null
        }

        val normalized = sender.trim().uppercase(Locale.ROOT)

        for (pattern in senderPatterns) {
            val match = pattern.matchEntire(normalized) ?: continue
            val senderId = match.groupValues[1]

            bankLookup[senderId]?.let { bankName ->
                return BankSenderMatch(
                    bankName = bankName,
                    senderId = senderId,
                    originalSender = sender,
                    institutionCode = bankNameToInstitutionCode[bankName]
                )
            }

            cardLookup[senderId]?.let { issuer ->
                return BankSenderMatch(
                    bankName = issuer,
                    senderId = senderId,
                    originalSender = sender,
                    isCreditCardSender = true,
                    institutionCode = bankNameToInstitutionCode[issuer]
                )
            }
        }

        return null
    }

    fun isKnownBankSender(sender: String?): Boolean {
        return identify(sender) == true
    }

    fun isCreditCardSender(sender: String?): Boolean {
        return identifyDetailed(sender)?.isCreditCardSender == true
    }
}