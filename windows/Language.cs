using System;
using System.Globalization;

// 安装器只用系统显示语言。应用还允许用户在设置里指定语言。
static class Language {
    public static string SystemLanguage {
        get {
            string tag = CultureInfo.CurrentUICulture.Name.ToLowerInvariant();
            if (tag != "zh" && !tag.StartsWith("zh-", StringComparison.Ordinal)) return "en";
            string[] parts = tag.Split('-');
            string region = parts.Length > 1 ? parts[1] : "";
            return region == "hant" || region == "tw" || region == "hk" || region == "mo" || region == "cht"
                ? "zh-Hant" : "zh-Hans";
        }
    }

    public static string Pick(string language, string simplified, string traditional, string english) {
        if (language == "zh-Hans") return simplified;
        if (language == "zh-Hant") return traditional;
        return english;
    }
}
