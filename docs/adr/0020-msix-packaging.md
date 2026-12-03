# 0020 — تغليف MSIX لمتجر مايكروسوفت

**الحالة:** مقبول — 2026-12-02
**ينفّذ:** ADR 0019 (نسخة المتجر الأولى)، البريف §المرحلة 6
**يعتمد على:** 0008، 0013 §4، 0014، 0017، 0018

## السياق

Tauri 2 يُخرج MSI وNSIS، لا MSIX. والمتجر يقبل MSI/EXE أيضاً، لكن المسار
الذي يوفّر الشهادة (البريف §4.2: مايكروسوفت توقّع الحزمة) والذي يحتاجه
`allowElevation` لاحقاً هو MSIX. والحزمة يجب أن تحمل ما نختاره نحن فقط:
لا `lh-elevated.exe` في النسخة الأولى (ADR 0019 §2)، ولا بناء تطوير.

## القرار

### 1. الأداة: `makeappx.exe` وبيان مكتوب باليد

- `packaging/msix/AppxManifest.xml` في المستودع، بأربع قيم فقط تُملأ وقت
  البناء: `{{IDENTITY_NAME}}` و`{{PUBLISHER}}` و`{{PUBLISHER_DISPLAY_NAME}}`
  و`{{VERSION}}`. لا شيء آخر مولّد.
- `npm run build:msix` (`tools/build-msix.ts`): يبني التطبيق أولاً ثم يغلّفه (ADR 0025 §3).
  `makeappx.exe` من أحدث Windows SDK مثبّت (أو `MAKEAPPX`). أداة بناء لا
  تُشحن، مسجّلة في ADR 0008.
- **رُفض:** `bundle.targets` في Tauri (لا MSIX)، وMSIX Packaging Tool (تفاعلية
  لا تُعاد في CI)، وحزم npm تغلّف MSIX (تبعية جديدة لا حاجة لها؛ `makeappx`
  هو ما تستدعيه في النهاية).

### 2. الهوية

`packaging/msix/identity.json`: `name` و`publisher` قيم اختبار محلية
(`SpecFit.LocalTest`، `CN=SpecFit Local Test`) **حتى يحجز المستخدم الاسم في
Partner Center**، ثم تُنسخ من صفحة Product identity كما هي (علنية لا أسرار).
**حُجز الاسم (2026-12-02):** `MohamadSamerAlbouti.SpecFit` و
`CN=2795EF76-FDD0-436E-BB9D-E8509CA0F55C`، في PR الإصدار 1.0.0.
`publisherDisplayName` = Mohamad Samer Albouti (ADR 0019 §5). الإصدار من
`package.json` (`1.0.0` ← `1.0.0.0`؛ الجزء الرابع صفر لأن المتجر يحجزه).

### 3. ما في الحزمة: قائمة ثابتة، ومحقَّقة بعد البناء

`tools/lib/msix.ts` `PACKAGE_FILES` هي محتوى الحزمة كله:

| في الحزمة | المصدر |
|---|---|
| `laptop-health.exe` | `src-tauri/target/release/` |
| `Assets/StoreLogo.png` (50) | `src-tauri/icons/` (ADR 0017 §2) |
| `Assets/Square150x150Logo.png` | كذلك |
| `Assets/Square44x44Logo.png` | كذلك |
| `Assets/Square71x71Logo.png` | كذلك |
| `THIRD-PARTY-NOTICES.txt` | جذر المستودع، يولّده كل بناء (ADR 0027) |
| `AppxManifest.xml` | مُصيَّر من القالب |

- **الأيقونات داخل الحزمة:** السكربت يفك الحزمة بعد بنائها
  (`makeappx unpack`) ويقارن تجزئة SHA-256 لكل ملف بما وُضع، ويرفض أي ملف
  ناقص أو مختلف أو زائد، وأي `lh-elevated.exe` أو `lh-unlock.exe` أو
  `lh-collect.exe`. والبيان لا يُقبل إن ذكر أصلاً ليس في القائمة.
- **لا `Square310x310Logo` ولا `Wide310x150Logo`:** الأول يشترط الثاني، ولا
  أيقونة عريضة. البلاطات الصغيرة والمتوسطة تكفي لتطبيق سطح مكتب.
- **لا `resources.pri`:** الأصول تُذكر بأسمائها مباشرة، بلا متغيّرات مقياس.
  `makeappx` لا يحتاجه. إن طلبه WACK أو المتجر، يُضاف `makepri` (أداة SDK
  أيضاً) بتعديل هذا الـ ADR.
- **بناء الإصدار وحده:** السكربت يرفض `laptop-health.exe` يحمل علامة
  `dev_unlock` (ADR 0014 §ج.2، نفس فحص `check:dev-fallback`).

### 4. البيان

- `runFullTrust` وحدها (ADR 0019 §4). `checkManifest` يرفض `allowElevation`
  وأي قدرة أخرى وأي `DeviceCapability`. **لا `internetClient`:** صفر شبكة.
- `TargetDeviceFamily` Windows.Desktop، `MinVersion` 10.0.17763.0 (ويندوز 10
  1809، أدنى ما يدعمه WebView2 وTauri 2)، `MaxVersionTested` 10.0.26100.0.
  x64 وحدها في النسخة الأولى.
- اللغتان `en-us` و`ar`: يحددان لغات صفحة المتجر.
- **WebView2:** لا يُضمَّن ولا يُثبَّت من الحزمة. موجود في ويندوز 11 وفي
  ويندوز 10 المحدَّث. جهاز بلا WebView2: التطبيق لا يفتح نافذة. يُذكر في صفحة
  المتجر كمتطلب.
- **التطبيق يعرف أنه من الحزمة:** `ffi::is_packaged()`
  (`GetCurrentPackageFullName` بسؤال الحجم، لا يقرأ الاسم). حين يكون من
  الحزمة وبلا مساعد، تعرض الواجهة نصوص `ui.store.*` بدل "اضغط Unlock" و"غير
  مثبّت معه"، وفي تبويب التعدين أن خدمات النظام لا تُفحص (ADR 0019 §2).
  نصوص المحرك التي تذكر Unlock تُستبدل في هذه النسخة (`STORE_SWAPS`). اختبار
  يمر على التبويبات كلها ويرفض كلمة Unlock.

### 5. التثبيت المحلي للاختبار

الحزمة غير موقّعة، والمتجر يوقّعها. للاختبار المحلي قبل ذلك (من Developer
Mode في إعدادات ويندوز):

    Add-AppxPackage -Register src-tauri\target\msix\unpacked\AppxManifest.xml

ثم يظهر SpecFit في قائمة ابدأ. إزالته: `Get-AppxPackage MohamadSamerAlbouti.SpecFit | Remove-AppxPackage` (وقبل 1.0.0: `SpecFit.LocalTest`).
توقيع ذاتي بشهادة اختبار ممكن لكنه يضيف شهادة إلى مخزن الجهاز الموثوق؛ لا
نفعله ولا نوصي به.

### 6. ما يُتحقق منه على الحزمة المثبّتة (قبل الإرسال)

- **مجلد البيانات:** في الحزمة يُعاد توجيه الكتابة تحت `%LOCALAPPDATA%`
  (`SpecFit\` ومجلد WebView2) إلى
  `%LOCALAPPDATA%\Packages\<family>\LocalCache\Local\`، وتُحذف مع إزالة
  التطبيق. يُتحقق أن التفضيلات تبقى بعد إعادة الفتح، وأن سعة البطارية تُقرأ
  (`powercfg` عملية ابنة داخل سياق الحزمة نفسه، يكتب تقريره في المسار المعاد
  توجيهه).
- **رفض التشغيل المرتفع** من قائمة ابدأ ← تشغيل كمسؤول (ADR 0018).
- **WACK:** `appcert.exe` (Windows App Certification Kit) على الحزمة. يحتاج
  صلاحيات مسؤول؛ يشغّله المستخدم.
- لا زر Unlock، ونصوص `ui.store.*` ظاهرة.

## العواقب

- أي ملف جديد في الحزمة يحتاج سطراً في `PACKAGE_FILES` وفي هذا الـ ADR.
- تحديث Unlock (بعد موافقة `allowElevation`): يُضاف `lh-elevated.exe` إلى
  `PACKAGE_FILES`، وتُرفع من `FORBIDDEN_FILES`، وتُضاف `allowElevation` إلى
  `ALLOWED_CAPABILITIES`، بـ ADR جديد يعدّل هذا. فحص التوقيع المتبادل في
  الحزمة يُصمَّم حينها: **المتجر يوقّع الحزمة لا الثنائيات داخلها** (ADR 0021
  §5)، فالتحقق يكون بهوية الحزمة للطرفين، لا بتطابق التوقيع المضمَّن.
- CI لا يبني MSIX بعد (يحتاج بناء الإصدار كاملاً، وهو بطيء)؛ اختبارات
  `tools/lib/msix.test.ts` في `npm test` تحرس البيان والقائمة.
