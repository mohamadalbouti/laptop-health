# 0017 — الاسم المعروض SpecFit، والأيقونة، وسطر التذييل

**الحالة:** مقبول — 2026-12-01. **عُدّل في ADR 0019 (2026-12-02):** سطر التذييل (§3)، ومجلد البيانات صار `SpecFit` (§1).
**يعدّل:** ADR 0014 (اسم التطبيق المعروض فقط)

## السياق

قرار المستخدم (2026-12-01): يتغير اسم التطبيق المعروض من "Laptop Health /
صحة اللابتوب" إلى **SpecFit**، بالحروف اللاتينية في اللغتين. ومعه أيقونة
جديدة وسطر تذييل يحمل الإصدار وحقوق Zinad.

## القرار

### 1. ما يتغير وما يبقى

| يتغير | يبقى `laptop-health` |
|---|---|
| `productName` و `app.windows[].title` في `tauri.conf.json`: SpecFit | اسم المستودع، و `name` في `package.json` و `Cargo.toml` |
| `<title>` في `src/ui/index.html`: SpecFit | الثنائية `laptop-health.exe` |
| `app.title` وكل نص معروض يذكر الاسم في `ar.json` و `en.json`: SpecFit | |
| `identifier`: `dev.laptop-health.app` ← `com.zinadsec.specfit` | |

- **`identifier` يتغير الآن** (قرار المستخدم، 2026-12-01): هويّة التطبيق
  عند Windows، ومنه يُشتق مجلد بيانات WebView2
  (`%LOCALAPPDATA%\com.zinadsec.specfit\EBWebView`). لا مستخدمين بعد، فكلفة
  التغيير الآن صفر. **لا يتغير مرة أخرى بعد أول إصدار عام.** مجلد
  `dev.laptop-health.app` على أجهزة التطوير يبقى يتيماً (بيانات WebView2
  تجريبية).
- **تصحيح (2026-12-01):** ملفات التطبيق نفسه (`prefs.json` والسجل) **لا**
  تُشتق من `identifier`؛ مكانها ثابت في `%LOCALAPPDATA%\laptop-health\`
  (`src-tauri/src/data.rs`). فتغيير `identifier` لم يمسّها، وبقيت تفضيلات
  المستخدم كما هي. **حُسم (2026-12-02، ADR 0019 §6):** المجلد صار
  `%LOCALAPPDATA%\SpecFit\`، والقديم يبقى يتيماً على أجهزة التطوير. ذكر المسار القديم في ADR 0014
  يبقى كما هو كسجل تاريخي؛ `docs/security-review.md` حُدّث.
- **`mainBinaryName` = `laptop-health`:** حين يُفعَّل التغليف (المرحلة 6)
  يسمّي Tauri الثنائية باسم `productName` ما لم يُحدَّد غير ذلك، فتصير
  `SpecFit.exe`. الثنائية مذكورة باسمها في حارس ADR 0009، و
  `check:dev-fallback`، و ADR 0014 §د (`CLIENT_NAMES`)، و
  `docs/security-review.md`. تثبيت الاسم يُبقي كل ذلك صحيحاً ولا يمس
  المساعد المرتفع.

### 2. الأيقونة

- المصدر: `src-tauri/icons/source/specfit-icon-1024.png` (1024×1024، بلا
  بيانات وصفية نصية). مأخوذ من `specfit-icon.png` في مجلد أصول المستخدم.
- كل الأحجام مولّدة بـ `npx tauri icon` من هذا الملف وحده. لإعادة التوليد:

      npx tauri icon src-tauri/icons/source/specfit-icon-1024.png -o src-tauri/icons

  ثم احذف `android/` و `ios/` (ليسا هدفين).
- يبقى: `icon.ico` (النافذة وشريط المهام ومورد الثنائية)، `icon.icns`
  (ماك، المرحلة 4)، `32x32` و `64x64` و `128x128` و `128x128@2x` و
  `icon.png`، و `Square*Logo.png` و `StoreLogo.png` (أحجام حزمة المتجر).
- **حزمة MSIX لم تُبنَ بعد:** `bundle.active` = `false`، وبناء MSIX من
  نطاق المرحلة 6. أحجام المتجر جاهزة في `icons/`، والتحقق من ظهورها في
  الحزمة بند في المرحلة 6.

### 3. سطر التذييل

- مفتاح واحد `ui.app_footer` في اللغتين، بمعامل `{version}`:
  - ~~EN: `SpecFit v{version} · © 2026 Zinad · …`~~ — **عُدّل في ADR 0019 §5:**
    صاحب الحقوق Mohamad Samer Albouti باللاتينية في اللغتين، لا Zinad.
- **مصدر الإصدار واحد:** `version` في `package.json`. الواجهة تستورده
  باستيراد مسمّى (`src/ui/version.ts`)، فلا يدخل الحزمة من الملف إلا هذا
  الحقل. و `tauri.conf.json` يأخذ `"version": "../package.json"`. لا
  استدعاء `getVersion()` عبر IPC، فلا إذن جديد في `capabilities`.
- عقدة نص واحدة داخل `<p class="app-footer">`. لا محارف تحكم اتجاه (يمنعها
  `check:source-chars`)؛ خوارزمية الاتجاه تُبقي `SpecFit` و `zinadsec.com`
  والأرقام من اليسار إلى اليمين داخل السطر العربي.
- شريط رفيع ثابت أسفل النافذة (`position: fixed`؛ و `.wrap` تترك له
  مساحة 60px في أسفلها) في كل التبويبات، وفي
  شاشات التقدّم والفشل أيضاً. منفصل عن `ui.footer` (جملة حدود الأداة) وعن
  سطر "لا متاجر ولا عمولة" في جدول الترقية.
