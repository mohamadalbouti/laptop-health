# 0011 — الجامع القياسي لويندوز: البنية والمهل والتبعيات

**الحالة:** مقبول — 2026-11-08
**يستبدل جزئياً:** ADR 0003 في بند واحد فقط: crate `wmi` لا يُستخدم (السبب في §3).
بقية 0003 قائمة كما هي.

## السياق

المرحلة 2 تبني الجامع القياسي (صلاحيات مستخدم عادي). المساعد المرتفع
`lh-elevated` يأخذ جلسة كاملة خاصة به لاحقاً، ولا يُبنى منه هنا أي هيكل:
مكوّن أمني نصف مبني يبدو جاهزاً، فتكمله جلسة لاحقة دون العودة إلى
SPEC-SECURITY §3.

وواجهة Tauri تنتمي إلى المرحلة 3. هذه المرحلة تنتهي بثنائية سطر أوامر
تطبع لقطة، ومعيار إنجازها (البريف §5): JSON من جهاز حقيقي يطابق المخطط
ويمر في المحرك.

## القرار

### 1. البنية

```
src-tauri/                 مساحة عمل Cargo
  Cargo.toml               [workspace]، و Cargo.lock مسجّل في git
  collector-standard/      المكتبة + الثنائية lh-collect
    src/lib.rs             #![forbid(unsafe_code)] على كل ما ليس ffi
    src/model.rs           بنى serde تطابق schema/snapshot.json
    src/stage.rs           منفّذ المراحل والمهل (§3)
    src/sources/*.rs       كل مصدر يملأ جزءاً من اللقطة، كود آمن فقط
    src/ffi/*.rs           الوحدة الوحيدة المسموح فيها unsafe
```

- **الجامع يقرأ ولا يحكم.** رموز خام (BusType، MediaType، HRESULT،
  حالة TCP) تُرسل كما هي، والتصنيف في المحرك. مثال: eMMC تُرسل بـ
  `busType` 12 أو 13 الخام وأي `mediaType` يبلغه ويندوز، ولا يُحوَّل
  شيء منها إلى "SSD" (عقد 0004).
- **ملف crate التطبيق (Tauri) يُضاف في المرحلة 3** ويعتمد على هذه
  المكتبة. خطوة بناء Tauri في CI تُشترط بوجود `tauri.conf.json`.
- **الحقول المرتفعة لا يقرأها الجامع القياسي أبداً**، حتى لو شغّل المستخدم
  التطبيق مرتفعاً: تُرسل `needs_admin`. خلط المستويين في عملية واحدة هو
  ما يمنعه البريف [3].

### 2. FFI معزول

`unsafe` محصور في `src/ffi/`، وكل ملف فيه يبدأ بتعليق يذكر الواجهات التي
ينادي عليها. كل ما عداه تحت `#![forbid(unsafe_code)]` على مستوى الوحدة.

| الملف | الواجهات |
|---|---|
| `ffi/dll.rs` | `SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32)`: أول سطر في `main` (ADR 0009) |
| `ffi/wmi.rs` | COM: `IWbemLocator`، `ExecQuery` شبه متزامن، `IEnumWbemClassObject::Next` بمهلة |
| `ffi/process.rs` | Toolhelp32، `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION)` فقط، `GetProcessTimes`، `QueryFullProcessImageNameW(0)`، `GetProcessIoCounters`، `GetProcessMemoryInfo` |
| `ffi/window.rs` | `EnumWindows`، `IsWindowVisible`، `GetWindowThreadProcessId` |
| `ffi/tcp.rs` | `GetExtendedTcpTable` لـ IPv4 و IPv6، `TCP_TABLE_OWNER_PID_ALL` |
| `ffi/pdh.rs` | PDH: GPU Engine، Processor Information، PhysicalDisk |
| `ffi/dxgi.rs` | `CreateDXGIFactory1`، `EnumAdapters1` |
| `ffi/registry.rs` | قراءة فقط: `RegOpenKeyExW(KEY_READ)` |
| `ffi/shell.rs` | مجلدا بدء التشغيل (`SHGetKnownFolderPath`)، قراءة `.lnk` بـ `IShellLinkW` و `IPersistFile::Load(STGM_READ)` |
| `ffi/tasks.rs` | Task Scheduler COM (`ITaskService`)، قراءة فقط |
| `ffi/trust.rs` | `WinVerifyTrust` ثم الكتالوج (§5) |
| `ffi/version.rs` | `GetFileVersionInfoW` للشركة والوصف: قراءة موارد الملف من القرص، لا ذاكرة العملية |
| `ffi/token.rs` | `GetTokenInformation(TokenElevation)` للحقل `collector.elevated` |

ممنوع كما في 0003: `PROCESS_VM_READ`، قراءة أسطر أوامر العمليات الأخرى،
الحقن، أي مُحرّك سكربتات. الاستدعاء الخارجي الوحيد `powercfg` بمسار System32
المطلق (§6).

### 3. مهلة لكل مصدر — إلزامية

مستودع WMI المتضرر شائع، والأجهزة التي تحتاج أداة تشخيص هي بالضبط التي
يكون WMI فيها متعباً. استعلام واحد عالق يجب ألا يعلّق الفحص، وإلا سقط معيار
الستين ثانية ومعيار "لا تبويب فارغ" معاً.

**طبقتان:**

1. **مهلة أصلية حيث تسمح الواجهة**: WMI بـ `WBEM_FLAG_RETURN_IMMEDIATELY |
   WBEM_FLAG_FORWARD_ONLY` و `Next(timeout)` بموعد نهائي للاستعلام كله، ثم
   تحرير المعدِّد (يلغي الاستدعاء شبه المتزامن). `powercfg` بانتظار محدود
   ثم `kill`.
2. **حارس عام لكل مرحلة**: كل مرحلة تعمل في خيط عامل يهيّئ COM لنفسه،
   والمنفّذ ينتظر النتيجة بـ `recv_timeout`. عند انتهاء المهلة: تُهمل
   النتيجة، وكل حقول المرحلة `unavailable` بسبب `timeout`، وتُسجَّل المرحلة
   بحالة `timeout`، ويكمل الجمع.

**عاقبة مقبولة وموثّقة:** خيط ويندوز عالق في نداء COM لا يُقتل بأمان. يُترك
معلّقاً حتى انتهاء العملية. في الثنائية الحالية تنتهي العملية بعد الفحص. في
تطبيق المرحلة 3 قد يبقى خيط عالق حتى إغلاق التطبيق. يحمل مقابض قراءة فقط،
ولا يكتب شيئاً.

**لماذا لا crate `wmi`:** واجهته المتزامنة تنتظر بـ `WBEM_INFINITE`، فلا
تعطي مهلة لكل استعلام إلا بالحارس وحده. وطبقة رقيقة فوق `windows` (التبعية
موجودة أصلاً) تحذف تبعيات `wmi` الفرعية (`chrono`، `futures`،
`thiserror`...).

**سبب الغياب في المخطط (v2):** `Field` و `ListField` يأخذان حقلاً اختيارياً
`reason` بقيم ثابتة: `timeout`، `access_denied`، `not_present`،
`query_failed`، `not_supported`. وكل عنصر في `collector.stageTimings` يحمل
`status`: `ok`، `partial`، `timeout`، `failed`. تبويب التشخيص يعرض المدة
والحالة لكل مرحلة (SPEC-WINDOWS-V1 §6).

اختبار إلزامي: مرحلة تنام أطول من مهلتها، فيكتمل الجمع في زمن المهلة،
والمرحلة `timeout`، وحقولها `unavailable/timeout`، واللقطة تطابق المخطط.

### 4. التسلسل

- كل قائمة `Vec<T>` مع `#[serde(default)]`. **ممنوع `Option<Vec<T>>`**.
- اختبارا `jsonschema` (0003): بنية ممتلئة وبنية فارغة، مقابل
  `schema/snapshot.json`.
- الأوقات: FILETIME → ISO 8601 بتوقيت UTC و `Z`، بتحويل التاريخ المدني
  يدوياً (بلا `chrono`). FILETIME صفري أو قبل 1990 → `null`، لا تاريخ رمزي.
- `collectedAt` من الساعة نفسها التي تُقرأ بها أوقات بدء العمليات، عند
  نهاية العيّنة.

### 5. التوقيع الرقمي بلا شبكة

`WinVerifyTrust` يحاول افتراضياً جلب قوائم الإبطال من الشبكة. هذا نداء شبكة
يخالف §9. لذلك دائماً:
`fdwRevocationChecks = WTD_REVOKE_NONE` و
`dwProvFlags = WTD_CACHE_ONLY_URL_RETRIEVAL | WTD_REVOCATION_CHECK_NONE`
و `dwUIChoice = WTD_UI_NONE`.

- التوقيع المضمّن أولاً. إن عاد `TRUST_E_NOSIGNATURE` يُبحث في الكتالوج
  (`CryptCATAdminCalcHashFromFileHandle2` ثم
  `CryptCATAdminEnumCatalogFromHash`)، لأن ملفات كثيرة موقّعة بالكتالوج فقط،
  وفحص التوقيع المضمّن وحده يجعلها "غير موقّعة".
- ما تحت `%SystemRoot%` → `skipped_system_dir`. الحد الأقصى 90 ملفاً
  (كما في v3)، وما بعده `skipped_budget`. نتيجة واحدة لكل مسار، بالتوازي
  بحد أقصى أربعة خيوط، وتحت مهلة المرحلة.

### 6. الخصوصية في الجامع

- لا اسم جهاز، ولا اسم مستخدم، ولا أرقام تسلسلية (المخطط).
- **`startupEntries.location` تسمية معيارية من تعداد ثابت**، لا مسار خام.
  مسار مجلد بدء التشغيل الخاص بالمستخدم يحتوي اسمه. `startupEntries.user`
  حُذف: كان يكرّر ما في `location` (HKLM = كل المستخدمين، HKCU = الحالي).
  والجامع القياسي لا يقرأ خلايا مستخدمين آخرين أصلاً.
- المواقع المغطّاة فقط: Run و RunOnce في HKLM و HKCU، ونسخ Wow6432Node منها،
  ومجلد بدء التشغيل العام ومجلد المستخدم. **ليس** جرد استمرارية كاملاً: لا
  Winlogon ولا IFEO ولا AppInit ولا الخدمات. وصف المخطط يقول ذلك.
- `command` يحمل مسارات فيها اسم المستخدم بطبيعته. يتولاه التنقيح عند
  التصدير (`redactText`)، ولذلك اختبار.
- تقرير `powercfg` يحتوي اسم الجهاز: يُكتب باسم عشوائي في
  `%LOCALAPPDATA%\laptop-health\tmp\` ويُحذف فور قراءته، وفي حالة الفشل
  أيضاً.

### 7. `core::net` مسموح، والمقابس ممنوعة بالاسم

تنسيق العناوين يستخدم `core::net::{Ipv4Addr, Ipv6Addr}` (RFC 5952 لضغط
الأصفار). منسّق IPv6 يدوي مصدر أخطاء دقيقة، وهي المشكلة نفسها التي دفعت
لاستبدال نمط IPv6 المكتوب يدوياً بمحلل حقيقي في TS.

`check:no-network` يمنع بالاسم ما يفتح اتصالاً، لا سلسلة `std::net`:
`TcpStream`، `TcpListener`، `UdpSocket`، `ToSocketAddrs`، `tokio::net`،
`async_std::net`، `socket2`، `reqwest`، `hyper`، `ureq`، `curl`، `isahc`،
`attohttpc`. أنواع العناوين (`Ipv4Addr`، `Ipv6Addr`، `IpAddr`، `SocketAddr`)
مسموحة من أي وحدة لأنها خاملة. **والضمانة الأقوى شجرة التبعيات**: الفحص يقرأ
أسماء الحزم في `Cargo.lock` ويفشل إن ظهر عميل HTTP أو مكتبة مقابس.

### 8. قرارات فرضها البناء والتشغيل الأول على عتاد حقيقي

- **CRT ثابت** (`src-tauri/.cargo/config.toml`: `+crt-static` لـ MSVC).
  `/DEPENDENTLOADFLAG:0x800` (في `build.rs`) يقصر بحث محمّل ويندوز عن
  تبعيات الثنائية على System32، و `VCRUNTIME140.dll` ليس فيه على جهاز بلا
  Visual C++ Redistributable. مع CRT ديناميكي يفشل التشغيل؛ مع CRT ثابت لا
  تبقى إلا DLLs النظام (تُحقّق بـ `dumpbin /dependents`). هذا يسدّ ثغرة
  ADR 0009: تبعيات الاستيراد تُحمَّل قبل أول سطر في `main`، فلا يحميها
  `SetDefaultDllDirectories` وحده.
- **`volumes`: `WHERE DriveType = 3 AND DriveLetter IS NOT NULL`.** بلا شرط
  الحرف تظهر أقسام الاسترداد و EFI بمعرّفات GUID لا يعرفها المستخدم ولا
  يملؤها. المؤشر (مساحة منخفضة) يخصّ ما يراه المستخدم.
- **`scheduledTasks.path` هو المجلد** (`\Microsoft\Windows\SMB\`)، كما في
  `TaskPath` في PowerShell والـ fixtures والمحرك الذي يضمّ `path + name`.
  `IRegisteredTask::Path` يعيد المسار كاملاً مع الاسم، فيُقصّ
  (`parse::task_folder`). التشغيل الأول أظهر الاسم مكرّراً في قائمة
  الاستمرارية.
- **`lastRunTime`: قيمة "لم تعمل قط" تُرسل `null`.** Task Scheduler يعيد
  1999-11-30 00:00 (تاريخ OLE 36494) لمهمة لم تعمل؛ 82 مهمة من 216 على
  الجهاز الحقيقي. الحقل يعني "متى عملت آخر مرة" ولا يُملأ بتاريخ لم يحدث
  (`parse::task_never_ran`).
- **SID الحساب في أسماء المهام.** ويندوز يسمّي مهاماً لكل مستخدم بـ SID
  الحساب (`OneDrive Reporting Task-S-1-5-21-<a>-<b>-<c>-1002`). المقاطع
  الثلاثة تعرّف الجهاز أو النطاق. الجامع يرسل الاسم كما هو (هو اسم المهمة
  فعلاً، ومهاجم يختاره)، والتنقيح عند التصدير وفاحص الـ fixtures يستبدلان
  الجزء المعرِّف (`ACCOUNT_SID_SOURCE` في `redact.ts`، مشترك مع
  `leak-patterns.ts` و `sanitize.ts`). الـ RID و SIDs المعروفة تبقى.
- **زمن المرحلة يقيسه الخيط العامل** ويرسله مع النتيجة. القياس عند
  `join` نسب لكل مرحلة متوازية زمن أبطأ شقيقاتها (ظهرت storage و volumes و
  battery بالزمن نفسه).

## بنود مفتوحة — لا تنتمي لهذه المرحلة ولا تُنسى

- **رفض العمل مرتفعاً من مجلد قابل للكتابة** (SPEC-SECURITY §4، ADR 0009):
  الجامع القياسي لا يعمل مرتفعاً عن قصد، فلا يرفض شيئاً. يُنفَّذ في
  ثنائية التطبيق (المرحلة 3) وفي `lh-elevated` (جلسة المساعد)، مع الاختبار
  اليدوي الموثّق في `docs/security-review.md`. أما `SetDefaultDllDirectories`
  فيُنفَّذ هنا من الآن في `lh-collect`.
- **المساعد المرتفع** بكل بنود 0002: جلسة خاصة.
- **`cargo audit` محلياً**: يعمل في CI فقط (تثبيته يتطلب شبكة).

## العواقب

- لا crate خارجي لـ WMI. الثمن: طبقة WMI الرقيقة كود FFI نكتبه ونراجعه
  بأنفسنا.
- المخطط ينتقل إلى `schemaVersion` 2 (حذف حقل، وتعداد في `location`، و
  `reason`، و `status` للمراحل). المحرك يتعامل مع v1 بتدرّج كما في 0004.
