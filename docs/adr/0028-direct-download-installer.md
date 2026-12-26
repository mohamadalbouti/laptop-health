# 0028 — قناة تنزيل مباشر: مثبّت NSIS موقّع عبر SignPath، ورخصة MIT

**الحالة:** مقبول — 2026-12-15. القرارات من المستخدم: نسخة EXE كاملة بدل نسخة
المتجر وحدها، وبلا أي تكلفة (لا شهادة مدفوعة)، وSignPath Foundation مع رخصة MIT.
**يعدّل:** ADR 0019 §3 (يُعاد النظر في المحدّث "إن فُتحت قناة تنزيل مباشر، وبـ
ADR خاص": هذا هو)، وADR 0019 §5 (الحقوق: الكود صار مفتوح المصدر)
**يعتمد على:** 0002، 0008، 0009، 0013، 0018، 0020، 0026، 0027

## السياق

نسخة المتجر 1.0.0 بلا المساعد المرتفع، لأن `allowElevation` تحتاج موافقة
مايكروسوفت (ADR 0019 §2). المستخدم يريد نسخة تنزيل مباشر فيها Unlock. ثلاثة
أشياء في الكود والمواصفات تحدد شكلها:

1. **المساعد يرفض عميلاً غير موقّع** في بناء الإصدار (`judge_signed`،
   ADR 0013 §5): التوقيعان موثوقان وبصمتهما واحدة، وإلا رفض. `dev_peer` لا
   يوجد في بناء الإصدار. فنسخة EXE غير موقّعة لا يعمل فيها Unlock أصلاً.
2. **المساعد يرفض العمل من مجلد يكتب فيه مستخدم عادي** (SPEC-SECURITY §4،
   ADR 0013 §6). فلا نسخة محمولة تُشغَّل من التنزيلات: مثبّت إلى `Program Files`.
3. **المساعد لا يدخل أي حزمة قبل توقيع §4** (ADR 0026).

والتوقيع: Azure Artifact Signing يقبل الأفراد في الولايات المتحدة وكندا فقط،
والمستخدم فرد في ألمانيا بلا شركة. الشهادات التجارية مدفوعة، والمستخدم رفض أي
تكلفة. الطريق المجاني الوحيد الذي يعطي توقيعاً موثوقاً: **SignPath Foundation**
للمشاريع مفتوحة المصدر. شهادة ذاتية التوقيع تحتاج تثبيتها جذراً موثوقاً عند
كل مستخدم: لا نطلبها من أحد (كما ADR 0020 §5).

## القرار

### 1. الرخصة: MIT

`LICENSE` نص MIT، و`package.json` و`Cargo.toml` (`license = "MIT"`). شرط
SignPath (رخصة معتمدة من OSI). سطر التذييل في التطبيق ("All rights reserved")
وسطر الحقوق في صفحة المتجر يبقيان كما هما في 1.0.0: صيغة حقوق النشر لا
تناقض MIT، وتغييرها يذهب للتحديث الجاي إن أراده المستخدم.

### 2. المثبّت: NSIS من Tauri، بإعداد منفصل

- `packaging/nsis/tauri.installer.json` يُدمج فوق `tauri.conf.json` **في
  `build:installer` وحده** (`tauri bundle --config`). `tauri.conf.json` يبقى
  `bundle.active: false` بلا `resources`: أي `tauri build` آخر (وCI) لا يصنع
  مثبّتاً. ولا `tauri.windows.conf.json`: Tauri يدمجه في كل بناء.
  `checkMainConfig` يفرض الأمرين في `npm test`.
- `installMode: perMachine` (`Program Files\SpecFit`). إن اختار المستخدم
  مجلداً آخر يكتب فيه، يرفض المساعد العمل ويقول السبب: الحارس في المساعد لا في
  المثبّت.
- المحتوى قائمة ثابتة `INSTALLER_FILES` في `tools/lib/installer.ts`:
  `laptop-health.exe`، و`lh-elevated.exe` بجانبه، و`THIRD-PARTY-NOTICES.txt`.
  ممنوع `lh-unlock.exe` و`lh-collect.exe`. لا `externalBin` (يغيّر الاسم).
- `languages: English, Arabic`. لا قالب NSIS خاص ولا hooks.
- التشغيل بعد التثبيت: قالب Tauri يشغّل التطبيق بـ `RunAsUser` لا مرتفعاً،
  فلا يصطدم بـ ADR 0018. يُتحقق منه يدوياً (§6).
- `allowDowngrades: false`.

### 3. صفر شبكة يشمل المثبّت

`webviewInstallMode: skip`، ولا `minimumWebview2Version`: المثبّت لا ينزّل
شيئاً. WebView2 متطلب كما في المتجر (ADR 0020 §4، ADR 0022). **لا محدّث**:
ADR 0019 §3 يبقى، والإصدارات الجديدة تُنزَّل يدوياً من Releases. أدوات البناء
(NSIS وإضافة `nsis_tauri_utils`) ينزّلها Tauri CLI وقت البناء على جهاز البناء
فقط، ولا تُشحن إلا كمثبّت. تُسجَّل في سجل ADR 0008 كأداة بناء.

### 4. التوقيع: SignPath Foundation، في GitHub Actions فقط

- `.github/workflows/release.yml`، يدوي (`workflow_dispatch`) ومن `main` فقط،
  بلا cache و`npm ci --ignore-scripts`. أربع وظائف: `build` (بلا أسرار:
  `npm run check` ثم `build:installer --no-bundle`)، ثم `sign-binaries` (SignPath
  الجولة 1 على `laptop-health.exe` و`lh-elevated.exe`)، ثم `bundle` (بلا أسرار:
  `build:installer --bundle-only --require-signed`)، ثم `sign-installer` (الجولة
  2، ثم فحص أن توقيع المثبّت صالح وبشهادة التطبيق نفسها). الناتج artifact في الـ
  run. **إنشاء Release منه خطوة المستخدم.**
- وظيفتا التوقيع وحدهما في environment اسمه `release`، يحمل الرمز والمتغيّرات
  ويقبل `main` وحده (deployment branch policy). ولا تشغّلان أي كود من المستودع
  أو تبعياته، فقط Action التوقيع. وسياسة SignPath تُقيَّد بالمستودع والفرع
  `main` وهذا الـ workflow (origin verification).
- **Tauri لا يعدّل الثنائيات الموقّعة:** `tauri bundle` يكتب نوع الحزمة في
  الثنائية الرئيسية في مكانها فيُبطل توقيعها، إلا مع `--no-binary-patching`.
  نوع الحزمة لا يقرؤه إلا المحدّث، ولا محدّث (ADR 0019 §3). `build:installer`
  يمرّر الخيار ويتحقق أن تجزئة الثنائيتين لم تتغيّر بعد التغليف.
- قبل قبول SignPath وضبط environment `release`، وظيفة التوقيع الأولى تفشل فلا
  يُصنع مثبّت: لا مثبّت غير موقّع يُصنع هنا.
- Tauri لا يوقّع (`signCommand` ممنوع في الإعداد). أداة إلغاء التثبيت التي
  يولّدها NSIS داخل المثبّت تبقى غير موقّعة: لا تُوقَّع من خارج المثبّت. إن
  رفضها SignPath يُعاد النظر بهذا الـ ADR.
- `CODE_SIGNING_POLICY.md` في جذر المستودع: شرط SignPath (ما يُوقَّع، الأدوار،
  الخصوصية).
- البناء على جهاز المستخدم لا يُوقَّع ولا يُنشر. `build:installer` محلياً
  للاختبار فقط، وUnlock فيه يرفض (غير موقّع)، وهذا متوقع.

### 5. الإشعارات تغطي المساعد

`build:installer` يرفض إن ربط المساعد حزمة ليست في شجرة `laptop-health`
(`cargo tree`). يوم كتابة هذا الـ ADR: لا شيء خارجها.

### 6. قبل أول إصدار مباشر (لا يُنشر قبلها)

1. توقيع §4 من `docs/security-review.md` (المستخدم).
2. قبول SignPath، وإنشاء environment `release` في إعدادات المستودع مقيّد بـ
   `main`، وفيه `SIGNPATH_API_TOKEN` (secret) و`SIGNPATH_ORGANIZATION_ID` و
   `SIGNPATH_PROJECT_SLUG` و`SIGNPATH_POLICY_SLUG` (variables)، وartifact
   configurations باسمي `binaries` و`installer` في SignPath.
3. تحقق يدوي على المثبّت الموقّع: يثبّت في `Program Files\SpecFit`، والتطبيق
   يفتح بلا صلاحيات بعد التثبيت، وUnlock يعمل ويرفع التغطية (كما ملحق ADR
   0013)، ونسخ المجلد إلى التنزيلات وتشغيل المساعد منه يرفض (معيار §4)،
   وإلغاء التثبيت يزيل الملفات.
4. سياسة الخصوصية وصفحة zinadsec.com: سطر عن نسخة التنزيل المباشر (لا تتصل
   بالإنترنت أيضاً، والتحديث يدوي من Releases). المستخدم ينشرها.

## المراجعة الباردة (2026-12-15)

ست ملاحظات: واحدة عالية (Tauri يعدّل الثنائية الموقّعة) أُصلحت بـ
`--no-binary-patching` وفحص التجزئة؛ واثنتان متوسطتان (الرمز خارج environment،
وكود التبعيات مع الرمز في وظيفة واحدة) أُصلحتا بالـ environment وفصل الوظائف؛
ومن الثلاث المنخفضة أُصلح فحص توقيع المثبّت النهائي. رُفضتا: إمكان تشغيل
`tauri build --config` على إعداد المثبّت يدوياً (الفحص يمنع السهو لا من يتعمّد،
كما ADR 0026)؛ وتثبيت إصدار Rust (CI يبني بـ stable أيضاً، والإصدار الدقيق
يُطبع في سجل البناء).

## العواقب

- الموعد مرهون بقبول SignPath، وهو غير مضمون ولا مدته.
- حتى مع التوقيع قد يظهر تحذير SmartScreen في الأسابيع الأولى حتى تتكوّن سمعة
  الشهادة.
- مربع "حذف بيانات التطبيق" عند إلغاء التثبيت في قالب Tauri يحذف
  `%LOCALAPPDATA%\com.zinadsec.specfit` لا `%LOCALAPPDATA%\SpecFit`. زر "حذف كل
  البيانات" في التطبيق يبقى الطريق. للتحديث الجاي.
- `lh-elevated.exe` في المتجر ما زال ممنوعاً (`FORBIDDEN_FILES`) حتى موافقة
  `allowElevation` وADR يعدّل 0020.
