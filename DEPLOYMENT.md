# نشر Understand من مستودع جديد إلى Render

هذا المشروع يُنشر كـ **Render Web Service واحدة**: الخادم نفسه يقدم الواجهة وواجهات API والبث. لكنه يحتاج قاعدة MySQL أو TiDB خارجية ليعمل دفتر الحصص الدائم بأمان.

## 1. رفع الحزمة إلى GitHub

فك ضغط الحزمة، ثم في GitHub اختر **New repository**، واكتب اسمًا مثل `understand`، وحدد **Private**. لا تضف README أو `.gitignore` أو License عند الإنشاء، لأن الحزمة تتضمن الملفات اللازمة وقد يسبب إنشاء ملفات إضافية تعارضًا عند أول رفع. المستودع الخاص يخفي الكود عن غير المصرح لهم؛ لا يجعل الموقع المنشور على Render خاصًا تلقائيًا.

افتح الطرفية داخل مجلد المشروع الناتج من فك الضغط ثم نفذ:

```bash
git init
git add .
git status
git commit -m "Initial Understand release"
git branch -M main
git remote add origin https://github.com/YOUR_ACCOUNT/understand.git
git push -u origin main
```

قبل `git push`، تأكد أن `git status` لا يعرض `.env` أو ملفات ZIP أو أي مفتاح. لا تضع سرًا في اسم يبدأ بـ `VITE_` لأن Vite يرسله إلى المتصفح.

راجع [ENVIRONMENT_TEMPLATE.md](./ENVIRONMENT_TEMPLATE.md) لمعرفة أسماء المتغيرات والقيم النموذجية الآمنة، من دون تضمين أي سر داخل الحزمة.

## 2. إنشاء قاعدة البيانات وترحيل الجداول

أنشئ قاعدة MySQL 8 أو TiDB Serverless، ثم انسخ رابط الاتصال الآمن بصيغة `DATABASE_URL`. شغّل الترحيلات مرة واحدة من جهازك بعد وضع الرابط في `.env`:

```bash
pnpm install --frozen-lockfile
pnpm db:push
```

ينشئ ذلك الجداول الأساسية ودفتر الحصص الدائم (`quota_buckets` و`quota_reservations` و`provider_circuits`). لا تحذف هذه الجداول أثناء التشغيل لأنها تمنع تضارب الاستهلاك بين نسخ الخادم.

## 3. إنشاء خدمة Render واحدة من مستودع خاص

1. في لوحة Render اختر **New → Blueprint** ثم اختر **Connect GitHub** إذا لم يكن الحساب مربوطًا بعد.
2. في شاشة التفويض، امنح تطبيق Render حق الوصول إلى المستودع الخاص `understand` فقط، أو إلى كل المستودعات إذا كان هذا هو اختيارك المقصود. لا تمنح وصولًا أوسع من اللازم.
3. ارجع إلى Render، واختر المستودع الخاص والفرع `main`. إذا لم يظهر المستودع في القائمة، افتح إعدادات تطبيق Render في GitHub وأضفه ضمن **Repository access**، ثم أعد تحميل الصفحة.
4. اقبل ملف `render.yaml`. سينشئ خدمة Web Service واحدة باسم `understand` بخطة Free.
5. افتح **Environment** وأدخل القيم التالية، ثم احفظ وأعد النشر:

| المتغير | من أين تحصل عليه | هل هو سري؟ |
|---|---|---|
| `GEMINI_API_KEY` | لوحة مزوّد الترجمة | نعم |
| `DATABASE_URL` | قاعدة MySQL أو TiDB | نعم |
| `JWT_SECRET` | يولده Blueprint تلقائيًا؛ اتركه كما هو | نعم |

لا تغير القيم الوقائية الموجودة في `render.yaml` في البداية:

| المتغير | القيمة |
|---|---:|
| `FREE_VIDEO_RPM` | `1` |
| `FREE_VIDEO_TPM` | `120000` |
| `FREE_VIDEO_RPD` | `16` |
| `FREE_VIDEO_TPD` | `600000` |
| `FREE_VIDEO_MAX_OUTPUT_TOKENS` | `6144` |
| `FREE_VIDEO_FALLBACK_TOKENS` | `100000` |

يمكنك لاحقًا ضبط هذه القيم وفق الحدود الفعلية الظاهرة لحسابك، مع إبقاء هامش أمان. لا تحتاج `CORS_ORIGIN` عندما يكون الموقع وAPI على خدمة Render نفسها؛ أضفه فقط عند وجود واجهة من نطاق خارجي.

> يبقى المستودع خاصًا بعد ربطه بـRender. Render يحتاج فقط إذنًا لقراءة المستودع وبناء الخدمة، وسيعيد النشر تلقائيًا عند دفع تغييرات إلى فرع النشر المتصل.[1]

## 4. التحقق بعد النشر

1. افتح `https://YOUR-SERVICE.onrender.com/health` وتأكد من ظهور `{"status":"ok"}`.
2. افتح رابط الخدمة بلا `/health`.
3. ألصق رابط YouTube عامًا. يجب أن يفتح المشغل فورًا.
4. تأكد من وصول الترجمة تدريجيًا، ومن استمرار المشغل حتى لو انتظرت الترجمة السعة المتاحة.
5. في Render، راقب السجلات عند أول تجربة. لا تنسخ مفتاح API في رسالة أو سجل عام.

## ملاحظات الأمان

- احتفظ بـ `GEMINI_API_KEY` و`DATABASE_URL` في Render فقط، وليس في GitHub.
- فعّل التحقق بخطوتين وتنبيهات الأسرار في GitHub.
- استخدم رابط قاعدة بيانات مشفرًا وفق تعليمات مزودها.
- إذا انكشف أي مفتاح، أبطله من مزوّده وأنشئ آخر؛ لا تكتفِ بحذفه من Git.

## المراجع

[1]: https://render.com/docs/github "Render: Connect GitHub"
[2]: https://docs.github.com/en/repositories/creating-and-managing-repositories/creating-a-new-repository "GitHub Docs: Creating a new repository"
