# SpecFit — Microsoft Store listing / صفحة المتجر

Draft texts for Partner Center (ADR 0019 §7). Each field is given in English,
then in Arabic.

Wording rule (CLAUDE.md "No claim of protection"): the listing says
"indicators worth review". It never says "protection", "antivirus",
"threat detected", "removes", or "cleans". The limits section is part of
the product and stays in the description.

Partner Center limits, checked against these texts: description up to
10,000 characters; short description up to 1,000; product features up to
20, each up to 200 characters; search terms up to 7, together up to 21
words.

---

## Publisher

- Publisher display name: **Mohamad Samer Albouti**
- Copyright and trademark info: `© 2026 Mohamad Samer Albouti. All rights reserved.`
- Website: zinadsec.com
- Support contact: support@zinadsec.com
- Privacy policy: https://zinadsec.com/specfit/privacy/ (published
  2026-12-06 from `docs/store/privacy-policy.md`)

---

## English (en-us)

### Product name

SpecFit

### Short description

Find out if your laptop is right for your work: development, design, AI,
gaming, study and more. See what limits it, what to upgrade, and what to buy
next. Everything stays on your computer.

### Description

SpecFit reads your laptop's hardware and tells you, in plain language, how
well it suits the work you do: study, office and web, software development,
virtualization and security labs, creative and media work, 3D and CAD, data
science, or gaming.

What SpecFit shows you:

- How well the laptop fits your work: a clear rating for the work profile
  you choose, with the reasons behind it.
- Hardware age: when your processor was released, and what that means for
  everyday use.
- AI readiness: whether the laptop can run local AI tools, and which ones.
- Program usage: which programs use the most memory, processor, and disk.
- Running in background: programs that start with Windows, scheduled tasks,
  and services.
- Mining and stealth check: indicators worth review, such as programs that
  look like cryptocurrency miners, connections to ports that mining pools
  often use, unsigned programs in folders any user can change, and names
  that hide their real file type.
- Storage and battery: your disks and their free space, and how much of the
  battery's original capacity is left.
- Upgrade and buying advice: what is worth upgrading, and what to look for
  in your next laptop.

Arabic and English, with a full right-to-left interface.

Private by design:

- SpecFit does not connect to the internet. It sends nothing to anyone.
- No account, no ads, no tracking.
- Updates come through the Microsoft Store.

Limits of the check (please read):

- SpecFit is a diagnosis and triage tool, not an antivirus. It shows
  indicators worth review. An indicator is not proof of a threat, and no
  indicator is not proof that a device is clean.
- This version runs without administrator rights. The mining and stealth
  check does not cover programs that run as Windows services or with
  administrator rights, and some readings, such as disk wear and
  temperature, are not available. The app says so wherever this
  applies.
- Each scan shows the moment it runs. A program that runs only at other
  times, or that hides from Windows itself, may not appear.
- Signatures are checked offline, so SpecFit cannot tell whether a
  certificate was revoked after the program was signed.
- Ratings for your kind of work and for AI readiness are estimates from the
  hardware. They are not benchmark results.
- SpecFit does not remove or change anything on your computer.

Requirements:

- Windows 10 (version 1809 or later) or Windows 11, on 64-bit (x64)
  computers.
- Microsoft Edge WebView2 Runtime. It is included in Windows 11 and in
  up-to-date Windows 10. If it is missing, SpecFit says so when it starts.
- SpecFit does not run with administrator rights. If you start it with "Run
  as administrator", it shows a message and closes. Start it normally.

### Product features (up to 20, each up to 200 characters)

1. Rates how well your laptop fits your kind of work, with the reasons
2. Shows when your processor was released and what that means today
3. Checks whether your laptop can run local AI tools
4. Lists the programs that use the most memory, processor, and disk
5. Shows what starts with Windows and runs in the background
6. Points out indicators of hidden mining worth review
7. Flags unsigned programs in folders any user can change
8. Shows your disks, their free space, and battery wear
9. Gives upgrade and buying advice for your next laptop
10. Arabic and English, with a full right-to-left interface
11. Works fully offline: no internet connection, nothing sent anywhere
12. A diagnosis and triage tool, not an antivirus

### Search terms (7)

1. is my laptop enough
2. laptop for programming
3. laptop requirements
4. laptop hardware check
5. laptop for AI
6. laptop upgrade advice
7. laptop diagnostics

### What's new in this version

First release.

---

## العربية (ar)

### اسم المنتج

SpecFit

### الوصف المختصر

اعرف إن كان لابتوبك مناسباً لعملك: البرمجة، أو التصميم، أو الذكاء الاصطناعي،
أو الألعاب، أو الدراسة، وغيرها. واعرف ما الذي يحدّه، وما يستحق الترقية، وماذا
تشتري لاحقاً. كل شيء يبقى على جهازك.

### الوصف

يقرأ SpecFit عتاد لابتوبك ويخبرك بلغة واضحة عن مدى ملاءمته لعملك: الدراسة،
أو العمل المكتبي والويب، أو تطوير البرمجيات، أو مختبرات الأنظمة الافتراضية
والأمن، أو الإنتاج الإبداعي والوسائط، أو التصميم ثلاثي الأبعاد والهندسة، أو
علم البيانات، أو الألعاب.

ما يعرضه لك SpecFit:

- ملاءمة الجهاز لعملك: تقييم واضح لنوع العمل الذي تختاره، مع أسبابه.
- جيل العتاد وعمره: متى صدر معالجك، وماذا يعني ذلك في الاستخدام اليومي.
- جاهزية الذكاء الاصطناعي: هل يستطيع الجهاز تشغيل أدوات الذكاء الاصطناعي
  محلياً، وأيها.
- استهلاك البرامج: أي البرامج تستهلك الذاكرة والمعالج والقرص أكثر.
- يعمل في الخلفية: البرامج التي تبدأ مع ويندوز، والمهام المجدولة، والخدمات.
- فحص التعدين والتخفّي: مؤشرات تستحق المراجعة، مثل برامج تشبه برامج تعدين
  العملات الرقمية، واتصالات بمنافذ تستخدمها مجمّعات التعدين عادةً، وبرامج غير
  موقّعة في مجلدات يستطيع أي مستخدم تعديلها، وأسماء تخفي نوع ملفها الحقيقي.
- التخزين والبطارية: أقراصك ومساحتها الفارغة، وكم بقي من سعة البطارية
  الأصلية.
- الترقية والشراء: ما يستحق الترقية، وما تبحث عنه في لابتوبك القادم.

بالعربية والإنجليزية، بواجهة كاملة من اليمين إلى اليسار.

خصوصيتك محفوظة بالتصميم:

- SpecFit لا يتصل بالإنترنت، ولا يرسل أي شيء إلى أي جهة.
- لا حساب، ولا إعلانات، ولا تتبّع.
- التحديثات تأتي عبر متجر مايكروسوفت.

حدود الفحص (يُرجى قراءتها):

- SpecFit أداة تشخيص وفرز، وليس مضاد فيروسات. يعرض مؤشرات تستحق المراجعة.
  وجود مؤشر ليس دليلاً على تهديد، وغياب المؤشرات ليس دليلاً على أن الجهاز
  نظيف.
- يعمل هذا الإصدار بلا صلاحيات المسؤول. فحص التعدين والتخفّي لا يشمل البرامج
  التي تعمل كخدمات ويندوز أو بصلاحيات المسؤول، وبعض القراءات، مثل تآكل القرص
  وحرارته، غير متاحة. ويذكر التطبيق ذلك حيثما ينطبق.
- كل فحص يعرض لحظة إجرائه. البرنامج الذي يعمل في أوقات أخرى فقط، أو الذي
  يختبئ من ويندوز نفسه، قد لا يظهر.
- تُفحص التواقيع دون اتصال، فلا يستطيع SpecFit معرفة إن أُلغيت شهادة بعد
  توقيع البرنامج.
- تقييم ملاءمة الجهاز لعملك وجاهزيته للذكاء الاصطناعي تقدير من العتاد، لا
  نتيجة اختبار أداء.
- SpecFit لا يحذف شيئاً من جهازك ولا يغيّر فيه شيئاً.

المتطلبات:

- ويندوز 10 (الإصدار 1809 أو أحدث) أو ويندوز 11، على أجهزة 64 بت (x64).
- Microsoft Edge WebView2 Runtime، وهو موجود في ويندوز 11 وفي ويندوز 10
  المحدَّث. إن لم يكن مثبّتاً، يقول SpecFit ذلك عند التشغيل.
- SpecFit لا يعمل بصلاحيات المسؤول. إن شغّلته بـ "تشغيل كمسؤول" يعرض رسالة
  ويُغلق. شغّله بالطريقة العادية.

### ميزات المنتج (حتى 20، كل منها حتى 200 حرف)

1. يقيّم ملاءمة لابتوبك لنوع عملك، مع الأسباب
2. يعرض متى صدر معالجك وماذا يعني ذلك اليوم
3. يتحقق إن كان لابتوبك يستطيع تشغيل أدوات الذكاء الاصطناعي محلياً
4. يسرد البرامج الأكثر استهلاكاً للذاكرة والمعالج والقرص
5. يعرض ما يبدأ مع ويندوز وما يعمل في الخلفية
6. يعرض مؤشرات تعدين خفي تستحق المراجعة
7. ينبّه إلى برامج غير موقّعة في مجلدات يستطيع أي مستخدم تعديلها
8. يعرض أقراصك ومساحتها الفارغة وتآكل البطارية
9. يقدّم نصائح للترقية ولشراء لابتوبك القادم
10. بالعربية والإنجليزية، بواجهة كاملة من اليمين إلى اليسار
11. يعمل دون إنترنت بالكامل: لا اتصال، ولا يُرسل شيء إلى أي جهة
12. أداة تشخيص وفرز، وليس مضاد فيروسات

### كلمات البحث (7)

1. هل لابتوبي مناسب
2. لابتوب للبرمجة
3. متطلبات اللابتوب
4. فحص عتاد اللابتوب
5. لابتوب للذكاء الاصطناعي
6. ترقية اللابتوب
7. تشخيص اللابتوب

### ما الجديد في هذا الإصدار

الإصدار الأول.

---

## Screenshots / لقطات الشاشة

Files in `docs/store/screenshots/`, taken from version 1.0.0 by the
publisher. Checked before commit: no user name, device name, path, serial
number or list of the publisher's programs is visible. What shows is the
processor model and the battery's model name, which are not personal. The
files carry no metadata beyond colour and size chunks.

Each caption starts with what SpecFit answers first: is the laptop right for
your work. Partner Center allows 200 characters per caption.

### English (en-us)

| File | Caption |
|---|---|
| `en/01-scan.png` | Is your laptop right for your work? SpecFit checks it by itself in about 20 seconds, and nothing leaves your computer. |
| `en/02-overview.png` | Is your laptop right for your work? Choose the kind of work you do and get a clear answer, item by item. |
| `en/03-hardware-age.png` | Is your laptop right for your work? See how old its hardware really is, from the processor's release date. |
| `en/04-ai-readiness.png` | Is your laptop right for your work with AI? Cloud AI apps, coding agents and local models, each judged on its own. |
| `en/05-upgrade-buying.png` | Is your laptop right for your work? If not, see what is worth upgrading and which class of laptop to look for next. |

### العربية (ar)

| الملف | العنوان |
|---|---|
| `ar/01-overview.png` | هل لابتوبك مناسب لعملك؟ اختر نوع عملك واحصل على جواب واضح، بنداً بنداً. |
| `ar/02-hardware-age.png` | هل لابتوبك مناسب لعملك؟ اعرف العمر الحقيقي لعتاده من تاريخ إصدار المعالج. |
| `ar/03-ai-readiness.png` | هل لابتوبك مناسب لعملك مع الذكاء الاصطناعي؟ التطبيقات السحابية ووكلاء البرمجة والنماذج المحلية، كلٌّ على حدة. |
| `ar/04-battery.png` | هل لابتوبك مناسب لعملك؟ اعرف صحة البطارية وسعتها الفعلية مقارنة بسعتها التصميمية. |
| `ar/05-upgrade-buying.png` | هل لابتوبك مناسب لعملك؟ إن لم يكن، اعرف ما يستحق الترقية وأي فئة تبحث عنها في جهازك القادم. |
