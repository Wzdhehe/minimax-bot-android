// SPDX-License-Identifier: AGPL-3.0-only
package io.github.ccch1mneyyy.dsh_app.bot

import android.text.InputType
import java.text.Normalizer

/** App policy is local. The task receives only one explicitly selected package. */
internal object PhoneSafety {
    private val restrictedIds = setOf(
        "com.icbc", "com.chinamworld.main", "com.chinamworld.bocmbci", "com.cmbchina.ccd.pluto.cmbactivity",
        "com.android.bankabc", "com.bankcomm", "com.psbc", "com.pingan", "com.cib.cibmb",
        "com.unionpay", "com.eg.android.alipaygphone", "com.tencent.wepay", "com.wise",
        "com.eastmoney.android.berlin", "com.hexin.plat.android", "com.xueqiu.android",
        "com.jingdong.app.mall.finance", "com.chase.sig.android", "com.venmo", "com.squareup.cash",
        "com.robinhood.android", "com.coinbase.android", "com.binance.dev",
        "com.google.android.gms", "com.android.vending", "com.android.phone",
        "com.android.documentsui", "com.google.android.documentsui", "com.android.shell"
    )
    private val restrictedNames = Regex(
        "systemui|permissioncontroller|packageinstaller|settings|keychain|keyguard|authenticator|bitwarden|" +
        "keepass|lastpass|1password|securitycenter|launcher|credential|网银|網銀|云闪付|银联|銀聯|招商银行|" +
        "同花顺|东方财富|马上消费|网贷|财付通|股票|券商|期權|期权|信托|外汇|借贷|借錢|借钱|信用社|基金|储蓄|" +
        "银行|银行业|icbc|cmbchina|unionpay|wechatpay|googlepay|gpay|samsungpay|cashapp|revolut|monzo|" +
        "coinbase|binance|metamask|venmo|robinhood|fidelity|schwab|wellsfargo|hsbc|wealth|forex|stockexchange"
    )
    private val secret = Regex("(?i)(?:\\b(?:bearer|token|secret|api[_ -]?key)\\b|sk-[a-z0-9]|\\d{4,}|\\S+@\\S+)")
    fun secretText(text: String) = secret.containsMatchIn(Normalizer.normalize(text, Normalizer.Form.NFKC))
    fun sensitiveValue(text: String) = protected(text) || secretText(text) ||
        Normalizer.normalize(text, Normalizer.Form.NFKC).all { it.isDigit() || it in " -." }

    private val separators = Regex("[^\\p{L}\\p{N}]")
    private val privateWords = Regex(
        "登录|登入|登錄|注册|註冊|账号|帐号|账户|帐户|帳號|賬號|帳戶|賬戶|用户名|用戶名|密码|密碼|口令|通行密钥|" +
        "验证码|驗證碼|动态码|短信码|身份验证|身份驗證|生物识别|人脸识别|指纹|解锁|安全码|手机号码|手机号|邮箱|" +
        "银行|銀行|金融|证券|證券|基金|理财|理財|股票|保险|保險|期货|借款|贷款|借记卡|信用卡|钱包|錢包|" +
        "付款|支付|收款|转账|轉帳|交易|充值|提现|余额|餘額|银行卡|投资|数字货币|加密货币|" +
        "login|logon|signin|signup|register|account|username|userid|email|mobilephone|phonenumber|password|passwd|" +
        "passcode|passkey|credential|verification|authenticat|onetime|otpcode|securitycode|biometric|fingerprint|unlock|" +
        "bank|financ|payment|wallet|alipay|paypal|creditcard|debitcard|cardnumber|checkout|transfer|invest|broker|" +
        "securities|trading|crypto|loan|mortgage|insurance|stockmarket|balance|deposit|withdraw"
    )
    private val shortWords = Regex("(?<![a-z0-9])(pin|otp|cvv|cvc|2fa|mfa|pwd|iban|upi)(?![a-z0-9])")
    fun protected(text: CharSequence?): Boolean {
        if (text.isNullOrBlank()) return false
        if (text.length > 4096) return true
        val normalized = Normalizer.normalize(text, Normalizer.Form.NFKC).lowercase()
        val joined = normalized.replace(separators,"")
        return privateWords.containsMatchIn(joined) || shortWords.containsMatchIn(normalized) ||
            joined in setOf("pin","otp","pwd","cvv","cvc","2fa","mfa") ||
            joined.startsWith("pinentry") || joined.startsWith("otpinput")
    }

    private fun restrictedName(value: String): Boolean {
        val clean = Normalizer.normalize(value, Normalizer.Form.NFKC).lowercase().replace(separators,"")
        return clean.isEmpty() || restrictedNames.containsMatchIn(clean) || protected(value)
    }

    fun allowed(app: String, label: String, launcher: String): Boolean =
        app.length <= 120 && app.matches(Regex("[A-Za-z][A-Za-z0-9_]*([.][A-Za-z0-9_]+)+")) &&
            app.lowercase() !in restrictedIds && !restrictedName(app) && !restrictedName(label) && !restrictedName(launcher)

    fun protectedInput(password: Boolean, type: Int): Boolean {
        if (password) return true
        val variation = type and InputType.TYPE_MASK_VARIATION
        return when (type and InputType.TYPE_MASK_CLASS) {
            InputType.TYPE_CLASS_PHONE -> true
            InputType.TYPE_CLASS_NUMBER -> variation == InputType.TYPE_NUMBER_VARIATION_PASSWORD
            InputType.TYPE_CLASS_TEXT -> when (variation) {
                InputType.TYPE_TEXT_VARIATION_PASSWORD, InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD,
                InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD, InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS,
                InputType.TYPE_TEXT_VARIATION_WEB_EMAIL_ADDRESS -> true
                else -> false
            }
            else -> false
        }
    }
}

internal data class PhoneRestrictions(val blocked: Set<String>, val selected: String?) {
    fun change(app: String, deny: Boolean): PhoneRestrictions {
        val next = if (deny) blocked + app else blocked - app
        return PhoneRestrictions(next,selected?.takeUnless { it in next })
    }
}
