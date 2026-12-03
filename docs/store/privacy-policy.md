# SpecFit — Privacy Policy / سياسة الخصوصية

Draft for publication on zinadsec.com (ADR 0019 §7). The English text comes
first and the Arabic text follows. Both say the same thing.

Effective date / تاريخ السريان: **YYYY-MM-DD** (the publisher writes the real
date on publication day; not published with this placeholder).

---

## English

### Who is responsible

SpecFit is published by **Mohamad Samer Albouti**, an individual developer.
He is responsible for this app and holds its rights. zinadsec.com is his
website; it is not a company.

Contact: **support@zinadsec.com**

### The short version

- SpecFit **does not connect to the internet**. It sends nothing to anyone:
  not to the publisher, not to analytics or advertising services, not to
  any other party. The app contains no network code. An automated check in
  every build enforces this.
- Everything it reads stays on your computer.
- Updates come only through the Microsoft Store. The app has no updater of
  its own.
- There are no accounts, no sign-in, no ads and no tracking.

### What SpecFit reads on your computer, and why

SpecFit reads this information to describe your laptop's hardware and to
point out indicators worth review. It reads only while it is open, and only
when it runs a scan.

- **Hardware and system:** processor, memory, graphics, storage, battery,
  Windows version, and device uptime. Used to judge how well the laptop
  suits the kind of work you choose.
- **Running programs:** program names, file paths, command lines, and the
  memory, processor, and disk use of each program. Used for the "Program
  usage" tab and for the mining and stealth indicators.
- **Programs that start automatically:** startup entries, scheduled tasks,
  and services, with the paths they point to. Used for the "Running in
  background" tab.
- **Local network connections:** which programs hold connections, with the
  remote address and port of each. Only the port is used: it is compared
  against a list of ports that mining pools often use. Addresses are not
  shown, stored, or sent.
- **Digital signatures:** SpecFit checks whether program files are signed,
  using Windows' own offline check. It does not contact any certificate
  service.

**Note on the writability check.** To tell whether a program's folder can be
changed by a normal user, SpecFit asks Windows to open that file or folder
with write permission. It **never writes anything**: it closes the handle at
once, and the answer tells it only whether writing would be allowed. Some
security tools may log this as a write attempt.

**Your user name and device name may appear in what SpecFit reads.** File
paths often contain your Windows user name (for example,
`C:\Users\<your name>\...`), and a program's command line can contain your
user name, device name, folder names, or other values that program was
started with. SpecFit reads these to show them to you in its window. They
**stay on your computer**: they are not sent anywhere, and they are **not
saved** to disk. When you close SpecFit, they are gone. The only things
SpecFit saves are listed in the next section, and none of them holds paths,
command lines, program names, or user names.

SpecFit does not read your documents, photos, browser history, passwords, or
messages. It does not read the memory of other programs and does not inject
into them.

### What SpecFit stores, and where

All of these stay on your computer, in your own user folders:

- **Preferences:** language, theme, the work profile you chose, and your AI
  usage choice.
- **Measurement history:** numbers only, such as memory use percentage,
  processor load, disk activity, battery health, uptime, the number of
  running programs, and counts of indicators. It holds **no** program
  names, paths, user names, or device names. It has a fixed size cap.
- **The display engine's data:** Microsoft WebView2, which draws the app's
  window, keeps its own working files (such as caches) in the app's folder.
- **A temporary battery report:** Windows' battery report is written to a
  temporary file, read, and **deleted right away**.

In the Microsoft Store version, Windows keeps these files in the app's
private package storage.

### How to delete your data

- **In the app:** the "Delete all data" button removes your preferences and
  your measurement history. It does not remove WebView2's temporary files.
- **Uninstall:** uninstalling SpecFit from Windows removes the app and the
  data Windows keeps for it, including WebView2's temporary files.

### Copying a report

SpecFit can copy a diagnostics report to your clipboard, but only when you
press the button. The report holds no program names, paths, or command
lines, and SpecFit always removes your user name, network addresses,
account identifiers, and device names or serial numbers from it. The
report goes only where you paste it.

### Children

SpecFit collects no personal information from anyone, including children.

### What SpecFit is not

SpecFit is a diagnosis and triage tool, not an antivirus. It shows
indicators worth review. It does not promise that a device is clean or
protected.

### Future changes

If a future version ever offers an optional feature that needs a network
connection (for example, looking up a file's fingerprint in an online
service), it will:

- be off by default and turned on only by you;
- use a key you provide;
- send only the file's fingerprint (hash), never the file itself;
- be described in an updated version of this policy before it ships.

Any change to this policy will be published on zinadsec.com with a new
effective date.

### If you contact us

If you write to **support@zinadsec.com**, the publisher receives your email
address and your message. They are used only to reply to you, and are
deleted when they are no longer needed. You can ask for them to be deleted
at any time, by writing to the same address. The app itself sends no email.

---

## العربية

### الجهة المسؤولة

ينشر SpecFit المطوّر المستقل **Mohamad Samer Albouti**، وهو المسؤول عن
التطبيق وصاحب حقوقه. موقع zinadsec.com موقعه الشخصي، وليس شركة.

للتواصل: **support@zinadsec.com**

### باختصار

- SpecFit **لا يتصل بالإنترنت**، ولا يرسل أي شيء إلى أي جهة: لا إلى الناشر،
  ولا إلى خدمات تحليل أو إعلانات، ولا إلى أي طرف آخر. لا يحتوي التطبيق على
  أي كود اتصال بالشبكة، وفحص آلي في كل بناء يضمن ذلك.
- كل ما يقرؤه يبقى على جهازك.
- التحديثات تأتي عبر متجر مايكروسوفت فقط، وليس في التطبيق محدِّث خاص به.
- لا حسابات، ولا تسجيل دخول، ولا إعلانات، ولا تتبّع.

### ما يقرؤه SpecFit من جهازك، ولماذا

يقرأ SpecFit هذه المعلومات ليصف عتاد اللابتوب، وليعرض مؤشرات تستحق
المراجعة. لا يقرأ إلا وهو مفتوح، وحين يُجري فحصاً فقط.

- **العتاد والنظام:** المعالج والذاكرة والرسوميات والتخزين والبطارية وإصدار
  ويندوز ومدة تشغيل الجهاز. يستخدمها ليقيّم ملاءمة الجهاز لنوع العمل الذي
  تختاره.
- **البرامج العاملة:** أسماؤها ومساراتها وأسطر أوامرها، واستهلاك كل منها من
  الذاكرة والمعالج والقرص. يستخدمها لتبويب "استهلاك البرامج" ولمؤشرات
  التعدين والتخفّي.
- **البرامج التي تبدأ تلقائياً:** عناصر بدء التشغيل والمهام المجدولة
  والخدمات، والمسارات التي تشير إليها. يستخدمها لتبويب "يعمل في الخلفية".
- **اتصالات الشبكة المحلية:** أي البرامج تحمل اتصالات، مع العنوان والمنفذ
  البعيدين لكل منها. لا يُستخدم إلا المنفذ: يُقارن بقائمة منافذ تستخدمها
  مجمّعات التعدين عادةً. لا تُعرض العناوين ولا تُحفظ ولا تُرسل.
- **التواقيع الرقمية:** يتحقق SpecFit من توقيع ملفات البرامج بفحص ويندوز
  نفسه دون اتصال، ولا يتصل بأي خدمة شهادات.

**ملاحظة عن فحص قابلية الكتابة.** ليعرف SpecFit إن كان مستخدم عادي يستطيع
تعديل مجلد برنامج، يطلب من ويندوز فتح الملف أو المجلد بصلاحية كتابة. **لا
يكتب شيئاً أبداً**: يغلق المقبض فوراً، والجواب يخبره فقط إن كانت الكتابة
مسموحة. قد تسجّل بعض أدوات الحماية هذا كمحاولة كتابة.

**قد يظهر اسم المستخدم واسم الجهاز فيما يقرؤه SpecFit.** مسارات الملفات
تحوي غالباً اسم المستخدم في ويندوز (مثل `C:\Users\<اسمك>\...`)، وسطر أوامر
البرنامج قد يحوي اسم المستخدم أو اسم الجهاز أو أسماء مجلدات أو قيماً أخرى
شُغّل بها ذلك البرنامج. يقرؤها SpecFit ليعرضها لك في نافذته. **تبقى على
جهازك**: لا تُرسل إلى أي جهة، و**لا تُحفظ** على القرص، وتزول حين تغلق
SpecFit. كل ما يحفظه SpecFit مذكور في القسم التالي، وليس فيه مسارات ولا أسطر
أوامر ولا أسماء برامج ولا أسماء مستخدمين.

لا يقرأ SpecFit مستنداتك ولا صورك ولا سجل متصفحك ولا كلمات مرورك ولا
رسائلك. ولا يقرأ ذاكرة البرامج الأخرى ولا يحقن فيها شيئاً.

### ما يحفظه SpecFit، وأين

كل ما يلي يبقى على جهازك، في مجلدات حسابك:

- **التفضيلات:** اللغة والمظهر ونوع العمل الذي اخترته وخيار استخدام الذكاء
  الاصطناعي.
- **سجل القياسات:** أرقام فقط، مثل نسبة استخدام الذاكرة وحمل المعالج ونشاط
  القرص وصحة البطارية ومدة التشغيل وعدد البرامج العاملة وأعداد المؤشرات.
  **لا** يحوي أسماء برامج ولا مسارات ولا أسماء مستخدمين أو أجهزة، وله حدّ
  أقصى ثابت للحجم.
- **بيانات محرك العرض:** يحفظ Microsoft WebView2، الذي يرسم نافذة التطبيق،
  ملفات عمله (مثل الذاكرة المؤقتة) في مجلد التطبيق.
- **تقرير بطارية مؤقت:** يُكتب تقرير البطارية من ويندوز في ملف مؤقت، يُقرأ،
  ثم **يُحذف فوراً**.

في نسخة متجر مايكروسوفت، يحفظ ويندوز هذه الملفات في مساحة التخزين الخاصة
بحزمة التطبيق.

### كيف تحذف بياناتك

- **من داخل التطبيق:** زر "حذف كل البيانات" يحذف تفضيلاتك وسجل القياسات. ولا
  يحذف ملفات WebView2 المؤقتة.
- **إلغاء التثبيت:** إلغاء تثبيت SpecFit من ويندوز يحذف التطبيق والبيانات
  التي يحفظها ويندوز له، ومنها ملفات WebView2 المؤقتة.

### نسخ التقرير

يستطيع SpecFit نسخ تقرير تشخيص إلى الحافظة، حين تضغط الزر فقط. لا يحوي
التقرير أسماء برامج ولا مسارات ولا أسطر أوامر، ويحذف منه SpecFit دائماً اسم
المستخدم، وعناوين الشبكة، ومعرّفات الحسابات، وأسماء الأجهزة وأرقامها
التسلسلية. ولا يذهب التقرير إلا حيث تلصقه أنت.

### الأطفال

لا يجمع SpecFit أي معلومات شخصية من أي أحد، والأطفال منهم.

### ما ليس عليه SpecFit

SpecFit أداة تشخيص وفرز، وليس مضاد فيروسات. يعرض مؤشرات تستحق المراجعة،
ولا يعِد بأن الجهاز نظيف أو محمي.

### التغييرات المستقبلية

إن قدّم إصدار لاحق ميزة اختيارية تحتاج اتصالاً بالشبكة (مثل البحث عن بصمة
ملف في خدمة على الإنترنت)، فستكون:

- معطّلة افتراضياً، ولا تعمل إلا إن فعّلتها أنت؛
- بمفتاح توفّره أنت؛
- ترسل بصمة الملف (التجزئة) فقط، لا الملف نفسه؛
- موصوفة في نسخة محدّثة من هذه السياسة قبل صدورها.

أي تغيير في هذه السياسة يُنشر على zinadsec.com مع تاريخ سريان جديد.

### إن تواصلت معنا

إن راسلت **support@zinadsec.com** يستلم الناشر بريدك ورسالتك، ويستعملهما للرد
عليك فقط، ويحذفهما حين لا تعود حاجة إليهما. وتستطيع طلب حذفهما في أي وقت
بمراسلة العنوان نفسه. التطبيق نفسه لا يرسل أي بريد.
