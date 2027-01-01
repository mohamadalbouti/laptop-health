# 0008 — تقوية Tauri وسلسلة التوريد وسجل التبعيات

**الحالة:** مقبول — 2026-11-07
**المرجع:** SPEC-SECURITY §5، §6، §7، §9، §11

## القرار

### الواجهة (§5)

- قاعدة ESLint تفشل البناء عند: `innerHTML`، `outerHTML`،
  `insertAdjacentHTML`، `dangerouslySetInnerHTML`، `document.write`،
  `document.writeln`، `eval`، `new Function`، و `setTimeout` /
  `setInterval` بسلسلة نصية. اختبار يثبت أن ملفاً مخالفاً يُرفض.
- كل سلسلة من النظام تمر عبر `safeText()` قبل العرض: تُزال أحرف التحكم
  وغير القابلة للطبع ومحارف الاتجاه (`U+202A–U+202E`، `U+2066–U+2069`،
  `U+200E`، `U+200F`، `U+061C`)، وتُقصّ بطول أقصى.

### Tauri (§6)

- CSP: `default-src 'self'` فقط. لا `unsafe-inline`، لا `unsafe-eval`،
  لا أصل خارجي.
- قائمة القدرات في أضيق حد. ممنوع أمر عام يستقبل اسم عملية أو مساراً.
- **ممنوع `shell` plugin.**
- الروابط الخارجية (مثل Notebookcheck) ثابتة في الكود فقط. لا يُفتح أي
  رابط أو مسار قُرئ من النظام.
- المحدّث التلقائي (لاحقاً): توقيع إلزامي بمفتاح عام مدمج، والمفتاح
  الخاص في خزانة أسرار CI لا في المستودع أبداً.

### لا شبكة — مفروض (§9)

`npm run check:no-network` يفشل إن ظهر في `src/engine` أو `src-tauri`:
`reqwest`، `hyper`، `ureq`، `fetch(`، `XMLHttpRequest`، `WebSocket`،
`http::Client`، أو أي URL خارج قائمة روابط الواجهة الثابتة. المحدّث
لاحقاً هو الاستثناء الوحيد، في وحدة واحدة مسماة، مستثناة بتعليق.

### سلسلة التوريد (§7)

- `package-lock.json` و `Cargo.lock` في git.
- `npm audit --audit-level=high` و `cargo audit` في CI، يفشلان عند ثغرة
  عالية.
- `cargo clippy -- -D warnings` في CI.
- **أقل عدد تبعيات ممكن. كل تبعية مباشرة جديدة تُضاف إلى السجل أدناه
  بسطر تبرير في نفس الـ commit.** أي crate يستخدم `unsafe` أو FFI يُذكر
  صراحة.

## سجل التبعيات

### npm — تشغيل

| الحزمة | التبرير |
|---|---|
| `@sinclair/typebox` | مصدر العقد والتحقق لكل حقل (ADR 0004). بلا تبعيات فرعية |
| `preact` | الواجهة (ADR 0001). نحو 4 ك.ب، بلا تبعيات فرعية. JSX يهرّب النص دائماً، و`dangerouslySetInnerHTML` ممنوع بقاعدة ESLint (§5) |
| `@tauri-apps/api` | `invoke` و`listen` وحدهما (ADR 0014، 0015). الجسر الرسمي إلى IPC الخاص بـ Tauri؛ بلا تبعيات فرعية |

### npm — تطوير فقط (لا تُشحن)

| الحزمة | التبرير |
|---|---|
| `typescript` | مدقق الأنواع |
| `vitest` | إطار الاختبار |
| `@types/node` | أنواع Node لأدوات `tools/` |
| `tsx` | تشغيل أدوات `tools/*.ts` في Node بلا خطوة بناء |
| `eslint`، `@eslint/js`، `typescript-eslint` | قواعد الأمن §5 وفحص الكود |
| `@typescript-eslint/parser` | المحلل وحده، لإعداد ESLint الخفيف في بوابة ما قبل الـ commit (`eslint.security.config.js`). كان موجوداً عبر `typescript-eslint` بالإصدار نفسه؛ إعلانه مباشراً يمنع الاعتماد على رفع npm للحزم الفرعية، واستيراده وحده أسرع بنحو ثانية من استيراد `typescript-eslint` كاملاً. لا تبعيات فرعية جديدة |

| `vite` | بناء الواجهة إلى `dist/` (ADR 0001). لا خادم تطوير يُستخدم (ADR 0014 §ب) |
| `@preact/preset-vite` | تحويل JSX لـ Preact في Vite |
| `overrides: node-html-parser ^9` (2026-12-26) | تبعية بناء فقط عبر `@preact/preset-vite`. الإصدار 6 يجلب `domutils` و`css-what` بثغرات أوقفت `npm audit` في CI. لا يدخل التطبيق. يُحذف حين يحدّثها `vite-prerender-plugin` |
| `@tauri-apps/cli` | `tauri build` في CI (ADR 0011 §1) وتشغيل التطبيق محلياً |
| `happy-dom` | DOM لاختبارات المكوّنات في vitest (ADR 0014 §أ.4) |
| `@testing-library/preact` | تصيير المكوّنات والاستعلام عنها في الاختبارات (ADR 0014 §أ.4) |

### Rust

الجامع القياسي (`src-tauri/collector-standard`، ADR 0011):

| الحزمة | السبب |
|---|---|
| `serde` (derive) | مرآة المخطط في `model.rs` |
| `serde_json` | كتابة اللقطة |
| `windows` (`cfg(windows)`، ميزات محددة) | FFI لكل واجهات النظام، محصور في `src/ffi/`. حزمة مايكروسوفت الرسمية؛ الميزات مذكورة واحدة واحدة في `Cargo.toml` |
| `jsonschema` (تطوير فقط، `default-features = false`) | التحقق من مخرجات الجامع مقابل `schema/snapshot.json`. بلا الميزات الافتراضية لأنها تجلب عميل HTTP لحل `$ref` البعيدة |

لا `wmi`: طبقة WMI رقيقة فوق `windows` بدلاً منه، لأن واجهته المتزامنة
تنتظر بلا حد (ADR 0011 §3).

التطبيق (`src-tauri`، حزمة `laptop-health`، ADR 0014):

| الحزمة | السبب |
|---|---|
| `tauri` (`default-features = false`؛ `wry` و`compression` و`common-controls-v6`، و`custom-protocol` للإصدار) | الإطار نفسه (ADR 0001). يستخدم FFI و`unsafe` كثيراً (WebView2 عبر `webview2-com`، Win32 عبر `windows`)؛ هذا سطح لا نملكه ونقبله لأجل الإطار. بلا أي plugin، وبلا `dynamic-acl`. يعلن `reqwest` لأندرويد وiOS وحدهما؛ لا يُبنى لويندوز (ADR 0014 §هـ) |
| `tauri-build` (بناء فقط) | يولّد السياق وصلاحيات الأوامر من `build.rs` |
| `serde`، `serde_json` | الأوامر وملفات البيانات |
| `windows` (ميزات `Win32_Foundation` و`Win32_Globalization` و`Win32_Security` و`Win32_Security_Authorization` و`Win32_Storage_FileSystem` و`Win32_Storage_Packaging_Appx` و`Win32_UI_WindowsAndMessaging`) | `src-tauri/src/ffi.rs` وحده: صندوق رسالة الرفض (ADR 0009) وإنشاء ملف بـ ACL المستخدم وحده (ADR 0007)، و`GetCurrentPackageFullName` بسؤال الحجم فقط لمعرفة هل يعمل من حزمة المتجر (ADR 0020 §4) |

#### ميزات `windows` أُضيفت بعد ADR 0011

ليست تبعيات جديدة: ميزات من الحزمة نفسها، تُسجَّل هنا لأن كل ميزة تفتح
سطح واجهات جديداً.

| الميزة | ما تستدعيه | السبب |
|---|---|---|
| `Win32_System_RemoteDesktop` | `ProcessIdToSessionId` فقط | `process.sessionId` و `collector.sessionId` في المخطط v3 (ADR 0012 §5) |
| `Win32_Storage_Packaging_Appx` (التطبيق وحده) | `GetCurrentPackageFullName` بسؤال الحجم فقط | هل يعمل التطبيق من حزمة المتجر، لنص نسخة المتجر (ADR 0020 §4) |
| `Win32_System_TpmBaseServices` | `Tbsi_GetDeviceInfo` فقط | وجود TPM وإصداره بلا رفع (ADR 0030 §1) |
| `Win32_Globalization` (التطبيق وحده) | `GetUserDefaultUILanguage` فقط | لغة صندوق الرسالة الأصلي واتجاهه (ADR 0023 §2) |

#### أدوات البناء (لا تُشحن)

| الأداة | السبب |
|---|---|
| `makeappx.exe` من Windows SDK (مايكروسوفت، مجاني) | تغليف MSIX وفك الحزمة للتحقق من محتواها (ADR 0020). ليست تبعية npm ولا cargo؛ يُستدعى من `tools/build-msix.ts` بمسار مطلق |
| NSIS و`nsis_tauri_utils` (ينزّلهما Tauri CLI عند أول `tauri bundle`) | بناء المثبّت المباشر (ADR 0028). يُشحن الناتج مثبّتاً فقط؛ لا شيء منهما في ملفات التطبيق المثبّتة |
| `signpath/github-action-submit-signing-request` (GitHub Action، مثبّتة بـ SHA) | إرسال طلبات التوقيع إلى SignPath في `release.yml` (ADR 0028 §4). تعمل في CI وحده |
