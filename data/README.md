# بيانات لوحة المعلومات

الصفحة تاخذ أرقامها من `GET /api/dashboard`، والسيرفر يقراها من ملف JSON واحد أو من قاعدة بيانات.

> **كل الأرقام في `dashboard.sample.json` وهمية**، والمؤشرات نفسها تخمين لحد ما تحدد الإدارة المؤشرات المطلوبة.
> المستودع عام على GitHub، فلا ترفع أرقام حقيقية. ملف `.gitignore` يتجاهل أي ملف ثاني بهذا المجلد.

## الطلب

```bash
curl http://localhost:3000/api/dashboard
```

إذا `ACCESS_CODE` مضبوط، لازم تسجيل دخول من المتصفح أول، والكوكي ينرسل تلقائياً وية طلبات الصفحة.

| الحالة | المعنى |
| --- | --- |
| 200 | البيانات بالصيغة الموضحة جوه |
| 401 | ماكو تسجيل دخول (`needCode: true`) |
| 500 | الملف مفقود أو بيه خطأ، والتفاصيل بسجل السيرفر |
| 503 | التطبيق مرفوع بدون `ACCESS_CODE` |

## الصيغة

```json
{
  "schemaVersion": 1,
  "sample": true,
  "title": "لوحة معلومات الإدارة",
  "asOf": "2026-11-30",
  "currency": "IQD",
  "kpis": [
    {
      "id": "revenue",
      "label": "الإيرادات",
      "unit": "currency",
      "value": 510000000,
      "previous": 492000000,
      "target": 500000000,
      "goodDirection": "up"
    }
  ],
  "charts": [
    {
      "id": "net_profit_trend",
      "title": "صافي الربح",
      "kind": "trend",
      "unit": "currency",
      "labels": ["2026-10", "2026-11"],
      "series": [{ "id": "net_profit", "label": "صافي الربح", "values": [126000000, 138000000] }]
    }
  ]
}
```

| الحقل | الوصف |
| --- | --- |
| `schemaVersion` | رقم إصدار الصيغة، حالياً `1` |
| `sample` | إلزامي. `true` للأرقام الوهمية، و`false` للحقيقية |
| `title` | عنوان اللوحة |
| `asOf` | البيانات لغاية هذا التاريخ، `YYYY-MM-DD` |
| `currency` | رمز العملة، مثل `IQD` |
| `unit` | `currency` بالدينار الكامل (مو بالملايين)، أو `percent` (الرقم 12.5 يعني 12.5%)، أو `count` |
| `kpis[].value` | قيمة الشهر الحالي |
| `kpis[].previous` و`target` | قيمة الشهر السابق والهدف. لازم ينكتبون، و`null` إذا ما موجودين |
| `kpis[].goodDirection` | `up` إذا الزيادة زينة، و`down` إذا النقصان زين |
| `charts[].kind` | `trend` لتغيّر عبر الأشهر، أو `breakdown` لتوزيع حسب الفئات |
| `charts[].labels` | بالـ `trend` أشهر `YYYY-MM` من الأقدم للأحدث، وبالـ `breakdown` أسماء الفئات |
| `charts[].series[].values` | رقم لكل عنصر بـ `labels` وبنفس الترتيب، و`null` للناقص |

كل `id` لازم يكون فريد ضمن قائمته. تگدر تضيف أو تشيل مؤشرات ورسوم بدون تغيير الكود.

## تبديل المصدر

**ملف ثاني:** سوّي `data/dashboard.json` بنفس الصيغة، وخلّي `sample` تساوي `false`، وضيف هذا السطر بملف `.env`:

```
DASHBOARD_DATA_FILE=data/dashboard.json
```

السيرفر يقرا الملف بكل طلب، فتبديل محتواه ما يحتاج إعادة تشغيل. تغيير `.env` نفسه يحتاج.

## قاعدة بيانات (قراءة فقط)

النوع المدعوم حالياً `oracle` (إصدار 12.1 أو أحدث، وما يحتاج Oracle Client). `DASHBOARD_DB_NAME` هو اسم الخدمة (service name)، والمنفذ 1521 إذا ما انكتب. لإضافة نوع ثاني، ضيفه بقائمة `DRIVERS` بملف `dashboard-db.js`.

1. اطلب من مسؤول قاعدة البيانات **حساب للقراءة فقط**، ويفضّل على الجداول المطلوبة وحدها. هذا هو الضمان الحقيقي. التطبيق يرفض أي استعلام مو `SELECT`، بس هذا حاجز إضافي وما يعوّض عن الحساب.
2. اكتب معلومات الاتصال بملف `.env` (المتغيرات موجودة بـ `.env.example`) وضيف `DASHBOARD_SOURCE=database`.
3. اكتب الاستعلامات بملف `data/dashboard.queries.json`.

الملفين يبقون على الجهاز وما ينرفعون لـ GitHub. لا تكتب عناوين سيرفرات أو أسماء جداول أو كلمات مرور بأي ملف ثاني.

مثال بأسماء وهمية:

```json
{
  "title": "لوحة معلومات الإدارة",
  "currency": "IQD",
  "asOfSql": "SELECT '2026-11-30' AS as_of FROM example_dates",
  "kpis": [
    {
      "id": "revenue",
      "label": "الإيرادات",
      "unit": "currency",
      "goodDirection": "up",
      "sql": "SELECT this_month AS value, last_month AS previous, NULL AS target FROM example_revenue"
    }
  ],
  "charts": [
    {
      "id": "revenue_vs_expenses",
      "title": "الإيرادات والمصروفات",
      "kind": "trend",
      "unit": "currency",
      "sql": "SELECT month_text AS label, revenue, expenses FROM example_months ORDER BY month_text",
      "series": [
        { "id": "revenue", "label": "الإيرادات", "column": "revenue" },
        { "id": "expenses", "label": "المصروفات", "column": "expenses" }
      ]
    }
  ]
}
```

- `asOfSql` يرجّع عمود `as_of` كنص `YYYY-MM-DD`.
- استعلام المؤشر يرجّع صف واحد بيه `value` و`previous` و`target`.
- استعلام الرسم يرجّع صف لكل عنصر: عمود `label` كنص، وعمود لكل سلسلة.
- كل استعلام جملة `SELECT` وحدة، بدون `;` وبدون تعليقات.
- الاستعلامات تشتغل وحدة ورا الثانية بمعاملة للقراءة فقط (`SET TRANSACTION READ ONLY`)، وكل انتظار لقاعدة البيانات حده 30 ثانية.
- النتيجة أكثر من 1000 صف تنرفض، فاجمع الأرقام داخل الاستعلام. وتجنب قراءة جداول الحركات الكبيرة كاملة.
- النتيجة تنحفظ بالذاكرة 5 دقايق، حتى ما يزيد الضغط على قاعدة البيانات.
