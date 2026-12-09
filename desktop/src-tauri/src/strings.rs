//! The shell's own words (menus, notifications), in the nine languages of the app. The language is the computer's.
use serde_json::Value;

const FILES: [(&str, &str); 9] = [
    ("en", include_str!("../i18n/en.json")),
    ("de", include_str!("../i18n/de.json")),
    ("es", include_str!("../i18n/es.json")),
    ("fr", include_str!("../i18n/fr.json")),
    ("it", include_str!("../i18n/it.json")),
    ("ja", include_str!("../i18n/ja.json")),
    ("ko", include_str!("../i18n/ko.json")),
    ("pt-BR", include_str!("../i18n/pt-BR.json")),
    ("zh-Hans", include_str!("../i18n/zh-Hans.json")),
];

pub fn pick(locale: &str) -> &'static str {
    let l = locale.to_ascii_lowercase();
    if l.starts_with("zh") {
        "zh-Hans"
    } else if l.starts_with("pt") {
        "pt-BR"
    } else {
        FILES.iter().map(|f| f.0).find(|c| l.starts_with(&c.to_ascii_lowercase())).unwrap_or("en")
    }
}

fn load(code: &str) -> Value {
    let text = FILES.iter().find(|f| f.0 == code).map(|f| f.1).unwrap_or(FILES[0].1);
    serde_json::from_str(text).unwrap_or(Value::Null)
}

pub struct Words {
    chosen: Value,
    english: Value,
}

impl Words {
    pub fn system() -> Self {
        Self::for_locale(&sys_locale::get_locale().unwrap_or_default())
    }
    pub fn for_locale(locale: &str) -> Self {
        Words { chosen: load(pick(locale)), english: load("en") }
    }
    /// The words for `key`, with {name} places filled in.
    pub fn get(&self, key: &str, fill: &[(&str, &str)]) -> String {
        let mut text = self.chosen[key].as_str().or(self.english[key].as_str()).unwrap_or(key).to_string();
        for (name, value) in fill {
            text = text.replace(&format!("{{{name}}}"), value);
        }
        text
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_language_has_every_key() {
        let english = load("en");
        for (code, _) in FILES {
            let other = load(code);
            for (key, _) in english.as_object().unwrap() {
                assert!(other[key].is_string(), "{code} is missing {key}");
            }
            assert_eq!(other.as_object().unwrap().len(), english.as_object().unwrap().len(), "{code} has extra keys");
        }
    }

    #[test]
    fn picks_the_closest_language() {
        assert_eq!(pick("pt-PT"), "pt-BR");
        assert_eq!(pick("zh-Hant-TW"), "zh-Hans");
        assert_eq!(pick("de-AT"), "de");
        assert_eq!(pick("sv-SE"), "en");
        assert_eq!(Words::for_locale("fr-CA").get("quit", &[]).is_empty(), false);
    }
}
