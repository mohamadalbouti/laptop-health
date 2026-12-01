# 0016 — تحذيرات `cargo audit` في تبعيات Tauri

**الحالة:** مقبول — 2026-12-01
**يكمّل:** ADR 0008 (سلسلة التوريد: `cargo audit` يفشل CI عند ثغرة)، ADR 0014 §B
**موعد إعادة الفحص:** 2027-03-01، ومع كل ترقية لـ Tauri أو `plist` أو `cookie`.

## السياق

دخول Tauri في PR #5 أدخل ثلاث حزم جديدة إلى `src-tauri/Cargo.lock` لم تكن
في `main`، ففشل `cargo audit` في CI (2026-11-29):

| الحزمة | النسخة | التحذير | الخطورة | مصدرها |
|---|---|---|---|---|
| quick-xml | 0.38.4 | RUSTSEC-2026-0194، RUSTSEC-2026-0195 | عالية 7.5 | `plist` ← `tauri-utils` ← `tauri`، `tauri-build` |
| time | 0.3.45 | RUSTSEC-2026-0009 | متوسطة 6.8 | `cookie` ← `tauri`، `wry`؛ و `plist` |
| chrono | 0.4.45 | RUSTSEC-2026-0543 (غير مُصان) | تحذير، بلا إصلاح | تبعية اختيارية لـ `serde_with` |

## القرار

### 1. الترقية، لا التجاهل

- `plist` 1.8.0 → 1.10.5، فصارت `quick-xml` 0.42.0 (المطلوب ≥ 0.41.0).
- `time` 0.3.45 → 0.3.55 (المطلوب ≥ 0.3.47).

النتيجة: `cargo audit` يخرج بصفر ثغرات. **لا تجاهل** في هذا الـ ADR، ولا
ملف `audit.toml`.

**لماذا `--precise`:** المساحة تعلن `rust-version = "1.85"` للجامعين،
والمحلّل (resolver 3) يختار نسخاً تتوافق مع أدنى `rust-version` في
المساحة. `plist` 1.10 و `time` 0.3.47+ تطلبان Rust 1.88، فأبقاهما
`cargo update` العادي على النسختين المصابتين. رُقّيتا بـ:

    cargo update -p plist --precise 1.10.5
    cargo update -p time  --precise 0.3.55

هذا سليم: الحزمتان لا يبنيهما إلا التطبيق (`laptop-health`، `rust-version
= "1.92"`)، لا الجامعان. **تحذير:** `cargo update` كامل بلا `--precise`
قد يعيدهما إلى النسختين القديمتين، و `cargo audit` في CI سيلتقط ذلك ويفشل.
إن تكرر، فالحل رفع `rust-version` المساحة إلى 1.88، لا التجاهل.

**تحقق فعلي على 1.85 (2026-12-01):** بُني الجامعان واختُبرا بـ Rust 1.85.1
على ملف القفل الجديد:

    cargo +1.85 test --locked -p lh-collector-standard -p lh-collector-elevated

نجح كله (147 اختباراً، صفر فشل). و `cargo tree -p <جامع> -i time|plist|quick-xml
--target all -e all` لا يجد أياً منها في شجرة أيّ من الجامعين. فإعلان 1.85
للجامعين ما زال صادقاً، و**لم يُرفع `rust-version`**. التطبيق نفسه لا يُبنى
على 1.85 (يطلب 1.92 لأجل Tauri، ومعه `cargo_metadata` 1.86)، وهذا سابق لهذا
التغيير ومُعلن في `Cargo.toml`.

ملاحظة: CI يبني بـ `stable` فقط، فلا شيء فيه يحرس ادّعاء 1.85 للجامعين.

### 2. `chrono`: يبقى ظاهراً، لا يُتجاهل

`cargo audit` يعدّه تحذيراً مسموحاً (unmaintained) لا ثغرة، فلا يُفشل CI،
ولذلك لا حاجة لإدراجه في قائمة تجاهل؛ يبقى ظاهراً في كل تشغيل.

ومكانه: `chrono` في `Cargo.lock` فقط كتبعية اختيارية لـ `serde_with`.
`cargo tree -i chrono --target all -e all` لا يطبع شيئاً، أي **لا يُبنى في
أي ثنائية** (لا التطبيق ولا الجامعان ولا البناء). لا بديل مُصان متاح
(«No fixed upgrade is available»).

إن صار يوماً يُبنى في ملف التطبيق، أو تحوّل التحذير إلى ثغرة، يُعاد القرار.

## إعادة الفحص

عند الموعد أعلاه أو مع كل ترقية لـ Tauri:

    cd src-tauri
    cargo audit
    cargo tree -i chrono --target all -e all
    cargo tree -i quick-xml --target all
    cargo tree -i time --target all

إن ظهرت ثغرة عالية في حزمة تدخل ملف التطبيق وتعالج بيانات من الجهاز ولا
ترقية لها: لا تُتجاهل، بل تُرفع للمستخدم وتُضاف إلى حواجز الإصدار في
`docs/security-review.md` §1.

## ملحق: `npm audit` في اليوم نفسه (2026-12-01)

أول تشغيل لـ CI بعد الترقية فشل قبل `cargo audit`، عند `npm audit`:
تحذير جديد حرج على `cross-spawn` 7.0.6 (GHSA-ghv9-86vm-4v8m، حقن أوامر عند
تشغيل ملفات batch على ويندوز)، ومعه تحذيرات متوسطة على `minimatch` وسلسلة
`typescript-eslint`. كلها أدوات تطوير: `cross-spawn` يدخل عبر `eslint` فقط،
ولا شيء منها في حزمة الواجهة ولا في ملف التطبيق.

الحل ترقية لا تجاهل: `npm audit fix` بلا `--force` (ملف القفل فقط، داخل
نطاقات `package.json`): `cross-spawn` 7.1.2، `eslint` 10.16.0،
`typescript-eslint` 8.74.0، `minimatch` 11.0.10. النتيجة: `npm audit` صفر
ثغرات، و `npm run check` كاملاً ناجح محلياً.
