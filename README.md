# SpecFit

**Is your laptop right for your work?** · [العربية](#بالعربية)

SpecFit is a Windows desktop app that reads your laptop's hardware and tells
you, in plain language, how well it suits the work you do: study, office and
web, software development, virtualization and security labs, creative work,
3D and CAD, data science, or gaming. It shows what limits the laptop, what is
worth upgrading, and what to look for in the next one.

It also shows which programs use the laptop's resources, what runs in the
background, and indicators of hidden mining that are worth review.

- **Microsoft Store:** [SpecFit](https://apps.microsoft.com/detail/9PC7T1764NWW).
  It runs with standard user rights, so it does not scan system services.
- **Full version (direct download):** adds an optional, one-time admin scan
  (system services, disk health, TPM). It will be published under
  [Releases](https://github.com/mohamadalbouti/laptop-health/releases),
  signed, once its security review is done. See the
  [code signing policy](CODE_SIGNING_POLICY.md).
- **No internet connection.** SpecFit sends nothing to anyone. An automated
  check on every push looks for network code.
- **A diagnosis and triage tool, not an antivirus.** It shows indicators
  worth review. An indicator is not proof of a threat, and no indicator is
  not proof that a device is clean.
- **English and Arabic**, with a full right-to-left interface.

## Documentation

The documentation and the architecture decisions (ADRs) are in
[`docs/`](docs/), written in **Arabic**. The privacy policy and the Store
texts, in [`docs/store/`](docs/store/), are in English and Arabic; the
certification notes there are in English only.

## Building from source

Windows, Node.js (the version in `.nvmrc`) and Rust:

```
npm ci
npm run check
npm run tauri -- build --no-bundle
```

## Security

Report vulnerabilities privately: see [SECURITY.md](SECURITY.md).

## License

SpecFit is made by **Mohamad Samer Albouti** · [zinadsec.com](https://zinadsec.com)

SpecFit is open source under the [MIT License](LICENSE).
© 2026 Mohamad Samer Albouti.
Third-party components keep their own licenses:
[THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt).

---

<div dir="rtl">

## بالعربية

**هل لابتوبك مناسب لعملك؟**

SpecFit تطبيق سطح مكتب لويندوز يقرأ عتاد لابتوبك ويخبرك بلغة واضحة عن مدى
ملاءمته لعملك: الدراسة، أو العمل المكتبي والويب، أو تطوير البرمجيات، أو
مختبرات الأنظمة الافتراضية والأمن، أو الإنتاج الإبداعي، أو التصميم ثلاثي
الأبعاد والهندسة، أو علم البيانات، أو الألعاب. ويعرض ما يحدّ الجهاز، وما يستحق
الترقية، وما تبحث عنه في لابتوبك القادم.

ويعرض أيضاً البرامج التي تستهلك موارد الجهاز، وما يعمل في الخلفية، ومؤشرات
تعدين خفي تستحق المراجعة.

- **متجر مايكروسوفت:** [SpecFit](https://apps.microsoft.com/detail/9PC7T1764NWW).
  يعمل بصلاحيات المستخدم العادي، فلا يفحص خدمات النظام.
- **النسخة الكاملة (تنزيل مباشر):** تضيف فحصاً اختيارياً لمرة واحدة بصلاحيات
  المسؤول (خدمات النظام، وصحة القرص، وTPM). تُنشر موقّعة في
  [Releases](https://github.com/mohamadalbouti/laptop-health/releases) بعد
  انتهاء مراجعتها الأمنية. راجع [سياسة التوقيع](CODE_SIGNING_POLICY.md).
- **لا يتصل بالإنترنت**، ولا يرسل أي شيء إلى أي جهة. فحص آلي على كل push يبحث
  عن أي كود شبكة.
- **أداة تشخيص وفرز، لا مضاد فيروسات.** يعرض مؤشرات تستحق المراجعة. وجود مؤشر
  ليس دليلاً على تهديد، وغياب المؤشرات ليس دليلاً على أن الجهاز نظيف.
- **بالعربية والإنجليزية**، بواجهة كاملة من اليمين إلى اليسار.

### الوثائق

الوثائق والقرارات المعمارية (ADR) **بالعربية** في [`docs/`](docs/). سياسة
الخصوصية ونصوص المتجر في [`docs/store/`](docs/store/) باللغتين، وملاحظات
الشهادة فيها بالإنجليزية وحدها.

### الأمن

أبلغ عن الثغرات بسرية: راجع [SECURITY.md](SECURITY.md).

### الرخصة

SpecFit من إنتاج **Mohamad Samer Albouti** · [zinadsec.com](https://zinadsec.com)

SpecFit مفتوح المصدر برخصة [MIT](LICENSE).
© 2026 Mohamad Samer Albouti. ومكوّنات الأطراف الأخرى برخصها:
[THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt).

</div>
