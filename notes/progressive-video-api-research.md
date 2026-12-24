# تحقق الواجهة الرسمية لنطاقات الفيديو

تمت المراجعة في 20 أغسطس 2026. تدعم واجهة Google الرسمية تمرير رابط فيديو يوتيوب عام مباشرةً كمدخل فيديو، وتوضح كذلك أن تحليل الفيديو يمكن أن يستخدم طوابع زمنية في السؤال. مرجع `generateContent` يعرّف `videoMetadata` مع `startOffset` و`endOffset` و`fps`، ويشترط أن تُرفق بيانات الميتاداتا في الجزء نفسه الذي يحتوي على الفيديو عبر `inlineData` أو `fileData`.

مرجع Interactions المستخدم حاليًا في التطبيق يعرّف مدخل فيديو بالرابط والـ MIME والدقة، لكنه لا يوثق حقول إزاحة زمنية لعنصر `input` من نوع `video`. لذلك سيظل المسار الحالي على Interactions، مع نطاق زمني صريح في التعليمات وإجبار التحقق من الطوابع المسترجعة. يظل تصميم الـ API المتدرج متسلسلًا ومخزنًا مؤقتًا لكل نطاق، ولا يطلق استدعاءات متوازية.

## مصادر

- [فهم الفيديو في Gemini API](https://ai.google.dev/gemini-api/docs/generate-content/video-understanding)
- [مرجع Interactions API](https://ai.google.dev/api/interactions-api)
- [مرجع Google للطلب متعدد الوسائط و`videoMetadata`](https://docs.cloud.google.com/gemini-enterprise-agent-platform/reference/models/inference)
- [مرجع `Content` وقيود `videoMetadata`](https://docs.cloud.google.com/gemini-enterprise-agent-platform/reference/rest/v1/Content)
