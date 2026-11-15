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

### npm — تطوير فقط (لا تُشحن)

| الحزمة | التبرير |
|---|---|
| `typescript` | مدقق الأنواع |
| `vitest` | إطار الاختبار |
| `@types/node` | أنواع Node لأدوات `tools/` |
| `tsx` | تشغيل أدوات `tools/*.ts` في Node بلا خطوة بناء |
| `eslint`، `@eslint/js`، `typescript-eslint` | قواعد الأمن §5 وفحص الكود |
| `@typescript-eslint/parser` | المحلل وحده، لإعداد ESLint الخفيف في بوابة ما قبل الـ commit (`eslint.security.config.js`). كان موجوداً عبر `typescript-eslint` بالإصدار نفسه؛ إعلانه مباشراً يمنع الاعتماد على رفع npm للحزم الفرعية، واستيراده وحده أسرع بنحو ثانية من استيراد `typescript-eslint` كاملاً. لا تبعيات فرعية جديدة |

(Preact و Vite و happy-dom و Tauri CLI تُضاف هنا في مرحلة الواجهة.)

### Rust

الجامع القياسي (`src-tauri/collector-standard`، ADR 0011):

| الحزمة | السبب |
|---|---|
| `serde` (derive) | مرآة المخطط في `model.rs` |
| `serde_json` | كتابة اللقطة |
| `windows` (`cfg(windows)`، ميزات محددة) | FFI لكل واجهات النظام، محصور في `src/ffi/`. حزمة مايكروسوفت الرسمية؛ الميزات مذكورة واحدة واحدة في `Cargo.toml` |
| `jsonschema` (تطوير فقط، `default-features = false`) | التحقق من مخرجات الجامع مقابل `schema/snapshot.json`. بلا الميزات الافتراضية لأنها تجلب عميل HTTP لحل `$ref` البعيدة |

لا `wmi`: طبقة WMI رقيقة فوق `windows` بدلاً منه، لأن واجهته المتزامنة
تنتظر بلا حد (ADR 0011 §3). `tauri` يُضاف في مرحلة الواجهة.

#### ميزات `windows` أُضيفت بعد ADR 0011

ليست تبعيات جديدة: ميزات من الحزمة نفسها، تُسجَّل هنا لأن كل ميزة تفتح
سطح واجهات جديداً.

| الميزة | ما تستدعيه | السبب |
|---|---|---|
| `Win32_System_RemoteDesktop` | `ProcessIdToSessionId` فقط | `process.sessionId` و `collector.sessionId` في المخطط v3 (ADR 0012 §5) |
