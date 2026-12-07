<div align="center">
  <img src="docs/assets/logo.jpg" alt="لوگوی ArchWeave" width="160" />
  <h1>ArchWeave</h1>
  <p dir="rtl">
    <strong>پلتفرم محلی و قطعی برای تحلیل معماری، اعمال مرزهای ماژول، و ایندکس‌گذاری پایدار پروژه‌های JavaScript و TypeScript</strong>
  </p>
  <p>
    <a href="README.md"><strong>English</strong></a> &nbsp;·&nbsp; <a href="README.fa.md"><strong>فارسی (Persian)</strong></a>
  </p>
  <p>
    <a href="https://www.npmjs.com/org/archweave"><img src="https://img.shields.io/npm/v/@archweave/cli?style=flat-square&label=npm&color=cb3837" alt="npm @archweave/cli" /></a>
    <img src="https://img.shields.io/badge/status-active%20preview-indigo?style=flat-square" alt="وضعیت: پیش‌نمایش فعال" />
    <img src="https://img.shields.io/badge/node-%3E%3D22-teal?style=flat-square" alt="Node >= 22" />
    <img src="https://img.shields.io/badge/typescript-~5.9.2-blue?style=flat-square" alt="TypeScript ~5.9.2" />
    <img src="https://img.shields.io/badge/MCP-21%20read--only%20tools-2dd4bf?style=flat-square" alt="۲۱ ابزار فقط‌خواندنی MCP" />
    <img src="https://img.shields.io/badge/license-MIT-slate?style=flat-square" alt="مجوز MIT" />
  </p>
</div>

---

<div dir="rtl">

**ArchWeave** کد منبع، گراف وابستگی‌ها و پکیج‌های ورک‌اسپیس را **به‌صورت کاملاً محلی و قطعی (Deterministic)** تحلیل می‌کند — بدون اجرای کد پروژه هدف، بدون نصب وابستگی‌ها یا اجرای اسکریپت‌های `npm` آن پروژه، و بدون نیاز به کلید API یا سرویس هوش مصنوعی خارجی.

> **توضیح شفاف درباره وضعیت نسخه**: ArchWeave هم‌اکنون یک **نسخه پیش‌نمایش فعال (Preview)** است و هنوز به نسخه پایدار `v1.0.0` نرسیده است. **فاز ۳ و فاز ۴ هنوز تکمیل نشده‌اند.** پشتیبانی کامل از فریم‌ورک‌های **React، Next.js، Vue.js، Nuxt، NestJS و Angular** (تحلیل معنایی و AST اختصاصی و قوانین فریم‌ورکی) هنوز **پیاده‌سازی نشده است** و پیش‌نیاز اجباری نسخه `v1.0.0` محسوب می‌شود (فعلاً فقط تشخیص وجود فریم‌ورک و قرارداد آداپتر وجود دارد).

---

## فهرست مطالب

- [اصول طراحی](#اصول-طراحی)
- [جدول وضعیت کامل فازها (پیاده‌سازی‌شده و پیاده‌سازی‌نشده)](#جدول-وضعیت-کامل-فازها-پیادهسازی‌شده-و-پیادهسازی‌نشده)
- [شروع سریع و تست روی پروژه](#شروع-سریع-و-تست-روی-پروژه)
- [پریست‌ها و قوانین معماری](#پریست‌ها-و-قوانین-معماری)
- [مرجع کامل دستورات CLI](#مرجع-کامل-دستورات-cli)
- [کش پایدار (فاز ۴.۴) و مدل اعتماد امنیتی](#کش-پایدار-فاز-۴۴-و-مدل-اعتماد-امنیتی)
- [سرور MCP و کار با ایجنت‌های کدنویسی](#سرور-mcp-و-کار-با-ایجنت‌های-کدنویسی)
- [پکیج‌های مونوریپو](#پکیج‌های-مونوریپو)
- [بنچمارک‌ها و تایید محلی](#بنچمارک‌ها-و-تایید-محلی)
- [محدودیت‌های شناخته‌شده](#محدودیت‌های-شناخته‌شده)
- [مستندات و ADRها](#مستندات-و-adrها)

---

## اصول طراحی

- **بدون اجرای کد هدف**: فایل‌های سورس، تنظیمات و اسکریپت‌های پروژه مورد تحلیل هرگز اجرا نمی‌شوند. فایل `archweave.config.json` صرفاً داده JSON است (نه اسکریپت یا پلاگین اجرایی).
- **جدایی کامل «مشاهده» از «اجبار»**: ابزار الگوهای ساختاری پروژه (`feature-based`، `layered` و...) را به‌عنوان مشاهده گزارش می‌دهد، اما هیچ قانونی را بدون پیکربندی صریح شما تحمیل نمی‌کند.
- **توقف امن در برابر ابهام (Fail Closed)**: اگر ورودی ناقص باشد (فایل بزرگ‌تر از حد مجاز، مسیر غیرقابل خواندن، لینک نمادین خارج از پروژه، کانفیگ خراب)، به جای گزارش تایید کاذب، تشخیص صریح `incomplete` با کد خروجی `2` برمی‌گرداند.
- **رفتار بدبینانه با کش دیسک**: تمام داده‌های ذخیره شده در `.archweave/cache/` به‌عنوان ورودی غیرقابل اعتماد تلقی می‌شوند؛ تطابق checksum (`SHA-256`) فقط نشانه سالم بودن فایل است، نه مجوز رد شدن از قوانین معماری.

---

## جدول وضعیت کامل فازها (پیاده‌سازی‌شده و پیاده‌سازی‌نشده)

در این جدول به‌صورت شفاف مشخص شده کدام بخش‌ها قابل استفاده هستند و کدام بخش‌ها **هنوز کامل نیستند یا پیاده‌سازی نشده‌اند**:

| فاز / بخش | قابلیت‌ها | وضعیت فعلی | توضیحات و محدودیت‌ها |
| --- | --- | --- | --- |
| **فاز ۱ — هسته تحلیلگر** | کشف فایل‌های JS/TS، اعمال `.gitignore` تودرتو، محدودسازی `.env*` و Symlink، استخراج `import`/`export`/`require`/type-only، ارجاع‌های نیمه‌معنایی TypeScript، رزولوشن ورک‌اسپیس و `exports` / `outDir`، گراف جهت‌دار `GraphSnapshot` و تشخیص چرخه‌ها | **پیاده‌سازی‌شده (پیش‌نمایش)** | ایمپورت‌های داینامیک پیچیده، برخی حالت‌های خاص `exports`، و assetهای غیرکدی (`.css`/`.svg` در Vite/React) هنوز پوشش کامل ندارند. |
| **فاز ۲ و ۵ — CLI، پیشرفت اجرا و حاکمیت معماری** | ۹ پریست معماری، ۱۳ قانون داخلی، Baseline در `.archweave/baseline.json`، گزارش لحظه‌ای مراحل تحلیل روی `stderr` (`--no-progress`، ایزوله‌سازی خروجی JSON روی `stdout`)، خلاصه‌های متنی ساختاریافته و خروجی گراف JSON/HTML آفلاین (`graph --output`، `graph --html`) | **پیاده‌سازی‌شده (پیش‌نمایش)** | غیرفعال‌سازی خودکار پیشرفت در محیط‌های CI/غیر-TTY/`NO_COLOR`/`--json`؛ خروجی HTML یک نمایشگر تک‌فایلی آفلاین است (رابط کامل Studio هنوز پیاده‌سازی نشده). |
| **فاز ۳ و ۵ — هوش ایجنت، کانتکست و MCP** | دستور `context` با پروفایل‌های `compact`/`standard`/`detailed` و `--task`/`--no-tests`، `suggest-location`، `agents init`/`sync`، گزارش گیت، و سرور MCP با ۲۱ ابزار (`--tool-profile all\|core`، سطوح `detail`، و اعلان‌های `notifications/progress`) | **در حال انجام (پیش‌نمایش)** | گیت فقط لیست مسیرها را انتخاب می‌کند و تحلیل روی **فایل‌های فعلی دیسک** انجام می‌شود (`accepted: null` بدون Baseline سازگار و کامل). |
| **فاز ۴.۱ تا ۴.۳ — نشست و بازتحلیل درون‌حافظه‌ای** | اثرانگشت لحظه‌ای دیسک، `AnalysisInputManifest` صراحتاً ناقص (`complete: false`)، برنامه‌ریز ابطال وابستگی معکوس و استفاده مجدد از درخت نحوی (`oldProgram`) درون یک نشست برای ویرایش‌های ساده | **در حال انجام (ناقص)** | استخراج ارجاع‌های معنایی، گراف و قوانین همچنان کامل دوباره اجرا می‌شوند؛ تغییرات پشتیبانی‌نشده به تحلیل کامل برمی‌گردند. |
| **فاز ۴.۴ — کش پایدار بین‌پردازشی و ایندکس** | ذخیره‌سازی نسخه‌دار `.archweave/cache/` (`metadata.json` و حداکثر ۵ نسل در `generations/`)، قفل هماهنگ همزمان، دستورات CLI (`index`, `index rebuild`, `index status`, `cache status`, `cache clear`) و ابزارهای MCP (`get_index_status`, `get_cache_status`) | **پیاده‌سازی‌شده در پیش‌نمایش ۴.۴** | با مدل امنیتی `recompute-semantic-and-architecture`: کشف فایل، ساختار ورک‌اسپیس، نگاشت `tsconfig` و هش ورودی‌ها پس از راستی‌آزمایی بین پردازش‌ها دوباره استفاده می‌شوند، اما تحلیل معنایی و قوانین دوباره اجرا می‌گردند. **فاز ۴ هنوز تمام نشده است.** |
| **بخش‌های باقی‌مانده فاز ۴** | کش پایدار نتایج معنایی/گراف بین پردازش‌ها، دستورات `snapshot` و `drift` در CLI/MCP، حالت `watch` زنده و تحلیل تاریخی گیت | **پیاده‌سازی نشده ❌** | یک پیش‌نمونه ذخیره‌سازی داخلی برای snapshot در هسته وجود دارد ولی به CLI/MCP متصل و نهایی نشده است. |
| **فریم‌ورک‌های v1.0.0** | تحلیل AST/معنایی اختصاصی، نقاط ورود و قوانین معماری برای **React، Next.js، Vue.js، Nuxt، NestJS و Angular** | **پیاده‌سازی نشده ❌ (فقط تشخیص وجود)** | فعلاً فایل‌های `.vue` پارس نمی‌شوند و قوانین تخصصی مثل مرز `"use client"`/`"use server"` در Next.js یا گراف DI در NestJS/Angular وجود ندارد. |
| **ابزارهای جانبی و انتشار** | پکیج‌های npm ([`@archweave`](https://www.npmjs.com/org/archweave)) و **ArchWeave Studio** (رابط گرافیکی) | **منتشرشده در npm (`0.1.0`) / Studio پیاده‌سازی‌نشده** | هر ۵ پکیج پیش‌نمایش `@archweave/*` در نسخه `0.1.0` روی npm منتشر شده‌اند؛ رابط گرافیکی کامل Studio هنوز پیاده‌سازی نشده ❌. |

---

## شروع سریع و تست روی پروژه

### روش الف: استفاده از طریق npm (`npx` یا نصب سراسری)

نیازمند **Node.js** نسخه `22` یا بالاتر:

</div>

```bash
# اجرا بدون نیاز به نصب سراسری
npx @archweave/cli doctor /path/to/your-project
npx @archweave/cli check /path/to/your-project
npx @archweave/cli graph /path/to/your-project --html

# یا نصب سراسری
npm install -g @archweave/cli
archweave --help
```

<div dir="rtl">

### روش ب: بیلد محلی از سورس مخزن

- **Node.js** نسخه `22` یا بالاتر
- **pnpm** نسخه `10.15.1`

</div>

```bash
pnpm install --frozen-lockfile
pnpm build
node packages/cli/dist/index.js check
```

<div dir="rtl">

### تست روی یک پروژه دلخواه (مثلاً پروژه خودتان)

</div>

```powershell
$ARCHWEAVE = "C:\path\to\ArchWeave\packages\cli\dist\index.js"
$TARGET = "D:\path\to\your-project"

# ۱. بررسی اولیه بدون تغییر فایل‌ها در پروژه
node $ARCHWEAVE doctor $TARGET

# ۲. (اختیاری) ساخت فایل کانفیگ با یک پریست آماده
node $ARCHWEAVE init $TARGET --preset feature-based --yes

# ۳. بررسی کامل معماری پروژه
node $ARCHWEAVE check $TARGET

# ۴. ثبت خطاهای قدیمی در Baseline تا فقط خطاهای جدید مسدود شوند
node $ARCHWEAVE baseline create $TARGET
node $ARCHWEAVE check $TARGET --baseline

# ۵. تست ایندکس و کش پایدار فاز ۴.۴
node $ARCHWEAVE index $TARGET
node $ARCHWEAVE cache status $TARGET
node $ARCHWEAVE index status $TARGET

# ۶. خروجی گرفتن فایل JSON گراف و ساخت نمایشگر آفلاین HTML برای مرورگر
node $ARCHWEAVE graph $TARGET --html
node $ARCHWEAVE graph $TARGET --output reports/graph.json --html reports/graph.html
```

<div dir="rtl">

> **نکته برای پروژه‌های Vite / React**: ایمپورت فایل‌های استاتیک مثل `.css`، `.svg`، `.png` و `.json` در دستور `doctor` (یا در صورت فعال‌سازی دستی `no-unresolved-imports`) ممکن است به‌عنوان `Unresolved module` نمایش داده شوند، زیرا تحلیلگر اختصاصی asset bundlerهای React/Vite هنوز پیاده‌سازی نشده است. این موارد باعث خطا شدن پریست‌هایی مثل `feature-based` در `check` نمی‌شوند.

---

## پریست‌ها و قوانین معماری

### ۹ پریست موجود
- `feature-based` (`app`، `features/*`، `shared` — ایزوله‌سازی فیچرها و اجبار `publicApi`)
- `domain-based` (`app`، `domains/*`، `shared`/`kernel`)
- `feature-sliced-design` (`app`، `pages`، `widgets`، `features`، `entities`، `shared`)
- `layered` (`presentation`، `application`، `domain`، `infrastructure`)
- `clean` (`frameworks`، `adapters`، `use-cases`، `entities`)
- `hexagonal` (`adapters`، `application`، `ports`، `domain`)
- `atomic-design` (`pages`، `templates`، `organisms`، `molecules`، `atoms`)
- `type-based` (ساختار مبتنی بر نقش فنی مثل `controllers`/`services`/`models`)
- `custom` (تعریف کامل ماژول‌ها، لایه‌ها و مرزهای دلخواه)

### ۱۳ قانون داخلی
- **مرزها (`boundaries`)**: `no-forbidden-imports`، `no-layer-violations`، `no-cross-feature-imports`، `no-cross-domain-imports`، `enforce-public-api`، `no-deep-imports`، `restricted-external-dependencies`
- **وابستگی و پیچیدگی**: `no-circular-dependencies`، `no-unresolved-imports`، `max-file-dependencies`، `max-module-dependencies`
- **نام‌گذاری (موتور خطی امن RE2JS)**: `file-naming-convention`، `directory-naming-convention`

نمونه ساده `archweave.config.json` برای قوانین سفارشی:

</div>

```json
{
  "schemaVersion": 1,
  "architecture": {
    "preset": "custom",
    "modules": {
      "ui": ["src/ui/**"],
      "domain": ["src/domain/**"],
      "infra": ["src/infra/**"]
    },
    "boundaries": [
      {
        "from": "domain",
        "disallow": ["ui", "infra"],
        "message": "لایه Domain نباید به UI یا زیرساخت وابسته باشد."
      }
    ]
  },
  "rules": {
    "no-circular-dependencies": "error",
    "no-forbidden-imports": "error",
    "enforce-public-api": "warn"
  }
}
```

<div dir="rtl">

---

## مرجع کامل دستورات CLI

تمام دستورات تحلیلی از سرویس‌های مشترک `@archweave/core` استفاده می‌کنند، با فلگ `--json` خروجی JSON خالص روی `stdout` می‌دهند (پیام‌های خطا و گزارش روی `stderr` می‌روند) و کدهای خروج استاندارد دارند:
- `0`: موفق (بدون خطای `error`، یا در حالت `--baseline` بدون خطای جدید)
- `1`: وجود خطای مسدودکننده معماری (`error`)
- `2`: خطای اجرا، کانفیگ/آرگومان نامعتبر، نبود Baseline، قانون ناشناخته، مسیر کش ناامن (در `index*`/`cache*`) یا تحلیل ناقص

| دسته | دستور | عملکرد |
| --- | --- | --- |
| **راه‌اندازی و بررسی** | `init [directory]` | ساخت `archweave.config.json` بدون تغییر کد (`--preset`, `-y`/`--yes`/`--non-interactive`, `--json`) |
| | `doctor [directory]` | بررسی سلامت کانفیگ (`--config`)، Baseline، فایل‌های کشف‌شده و الگوهای مشاهده‌شده |
| | `rules list` / `rules explain <ruleId>` | نمایش لیست قوانین (`--category`, `--json`) و مستندات/اسکیمای هر قانون |
| **گراف و تحلیل اثر** | `scan [directory]` | خروجی کامل فایل‌ها، نمادها، چرخه‌ها، تشخیص‌ها و وضعیت کش (`--json`) |
| | `graph [directory]` | خروجی گراف وابستگی `GraphSnapshot` و چرخه‌ها (`--json`، `--output <path>`، `--html [path]` نمایشگر آفلاین) |
| | `search <query> [directory]` | جست‌وجوی نام نمادها (غیرحساس به حروف بزرگ/کوچک) |
| | `dependencies <file>` / `dependents <file>` / `impact <file>` | ردیابی وابستگی‌ها و فایل‌های متأثر با کوتاه‌ترین مسیر (`--depth`, `--runtime-only`, `--json`) |
| **اعمال قوانین** | `check [directory]` | اجرای قوانین (`--preset`, `--config`, `--baseline [path]`, `--changed`, `--staged`, `--base <ref>`, `--no-progress`, `--json`) |
| | `baseline create [directory]` / `baseline compare [directory]` | ساخت یا مقایسه با `.archweave/baseline.json` (`existing`, `new`, `resolved`, `stale`) |
| **کش پایدار (فاز ۴.۴)** | `index [directory]` | ساخت یا به‌روزرسانی کش `.archweave/cache/` از طریق `AnalysisSession` |
| | `index rebuild [directory]` | پاک‌سازی امن کش و بازسازی کامل از صفر |
| | `index status [directory]` | بررسی تازگی و وضعیت کش (`hit`, `partial-hit`, `miss`, `incompatible`, `corrupted`, `unsafe`) بدون نوشتن روی دیسک |
| | `cache status [directory]` | نمایش نسخه‌های اسکیما، اندازه کش، محدودیت‌ها و مدل اعتماد |
| | `cache clear [directory]` | حذف امن **فقط** فایل‌های معتبر داخل `.archweave/cache/` (حفظ `baseline.json`، `snapshots/`، `AGENTS.md` و سورس‌ها) |
| **ایجنت و MCP** | `context <query> [directory]` | بازیابی وظیفه‌محور و قطعی کانتکست (`--profile compact\|standard\|detailed`, `--task`, `--no-tests`, `--max-files`, `--max-tokens`, `--depth 0..5`, `--impact`, `--ranking-weights`) |
| | `suggest-location [directory]` | پیشنهاد مسیر مناسب برای ساخت فایل جدید (`--package`, `--module`, `--entity-type`, `--name`) |
| | `agents init` / `agents sync [directory]` | پیش‌نمایش (`--dry-run`) یا همگام‌سازی امن بخش مدیریت‌شده در `AGENTS.md` و اسکیل‌ها |
| | `mcp serve [directory]` | اجرای سرور MCP محلی فقط‌خواندنی روی `stdio` (`--tool-profile all\|core`) |

> **دستورات پیاده‌سازی‌نشده در CLI**: `snapshot`، `drift` و `watch`.

---

## کش پایدار (فاز ۴.۴) و مدل اعتماد امنیتی

ساختار فایل‌های کش در پروژه به این شکل است:

</div>

```text
.archweave/
├── cache/
│   ├── metadata.json
│   └── generations/
│       └── <generationId>.json   # حداکثر ۵ نسل نگه‌داری‌شده
├── snapshots/                    # پیش‌نمونه داخلی (در cache clear دست‌نخورده می‌ماند)
└── baseline.json                 # فایل Baseline پروژه (در cache clear دست‌نخورده می‌ماند)
```

<div dir="rtl">

### مدل اعتماد `recompute-semantic-and-architecture`
تمام محتوای `.archweave/cache/` به‌عنوان **داده غیرقابل اعتماد** پردازش می‌شود ([ADR 0006](docs/adr/0006-persistent-analysis-cache.md)). هش `payloadDigest` فقط خرابی/ناقص‌شدن فایل را تشخیص می‌دهد و هرگز اصالت یا مجوز عبور از قوانین را ثابت نمی‌کند:

- **بخش‌هایی که بین پردازش‌های جداگانه reuse می‌شوند (فقط پس از تطبیق با دیسک زنده)**:
  - شناسه‌های سازگاری (`workspaceId`, نسخه اسکیما، نسخه آنالایزر، نسخه TypeScript، نسخه گراف، `configDigest`, سازگاری آداپترها و قوانین)
  - لیست فایل‌های کشف‌شده (`discovery-inventory`)، ساختار پکیج‌های ورک‌اسپیس (`workspace-layout`)، نگاشت فایل‌ها به `tsconfig.json`/`jsconfig.json` (`compiler-config-mapping`) و هش ورودی‌ها (`input-manifest` با `complete: false` و `source-fingerprints`).
- **بخش‌هایی که بین پردازش‌ها همیشه از نو محاسبه می‌شوند**:
  - اشیای زنده `Program`، `TypeChecker` و `SourceFile` در TypeScript (هرگز در JSON ذخیره نمی‌شوند)
  - درخت نحو، رزولوشن ماژول‌ها، ارجاع‌های معنایی، گراف روابط، طبقه‌بندی معماری و ارزیابی قوانین (`check`) و مقایسه Baseline
  - متن کامل فایل‌های سورس هرگز روی دیسک در `.archweave/cache/` ذخیره نمی‌شود.

### محدودیت‌ها و محافظت‌های امنیتی
- سقف حجم: `2 MiB` برای `metadata.json`، `32 MiB` برای هر فایل نسل، `64 MiB` برای مجموع کل کش، حداکثر `256` ورودی در دایرکتوری کش و حداکثر `5` نسل نگهداری‌شده.
- اعتبارسنجی سخت‌گیرانه JSON در زمان اجرا (رد کلیدهای ناشناخته یا دستکاری `inputManifest.complete = true`).
- حفاظت در برابر خروج از مسیر پروژه (`realpathSync.native`، فلگ `O_NOFOLLOW` و رد لینک‌های نمادین/Junction).
- ایمنی همزمانی بین پردازش‌ها با قفل `.publish.lock` (انقضای قفل رهاشده پس از ۳۰ ثانیه) و نوشتن اتمیک فایل موقت (`.tmp-*` با پاک‌سازی ۶۰ ثانیه‌ای).
- دستور `cache clear` اگر ببیند `.archweave/cache` یک Symlink است یا فایل ناشناخته‌ای داخلش هست، با کد `2` متوقف می‌شود و چیزی حذف نمی‌کند.

جزئیات بیشتر: [docs/SECURITY.md](docs/SECURITY.md)

---

## سرور MCP و کار با ایجنت‌های کدنویسی

نمونه ثبت سرور در Codex CLI (از طریق npm یا بیلد محلی):

</div>

```bash
# از طریق پکیج منتشرشده روی npm
codex mcp add archweave -- npx -y @archweave/cli mcp serve "/absolute/path/to/workspace"
# یا مستقیم با پکیج @archweave/mcp:
codex mcp add archweave -- npx -y @archweave/mcp "/absolute/path/to/workspace"

# یا از بیلد محلی سورس (پس از pnpm build)
codex mcp add archweave -- node "/absolute/path/to/ArchWeave/packages/cli/dist/index.js" mcp serve "/absolute/path/to/workspace"
codex mcp list
```

<div dir="rtl">

### ۲۱ ابزار فقط‌خواندنی ثبت‌شده در MCP (`--tool-profile all|core`)
- **پروفایل هسته (۱۱ ابزار ضروری روزانه با `--tool-profile core`)**: `get_project_overview`، `refresh_project`، `get_architecture`، `get_violations`، `search_symbols`، `get_context_pack`، `get_dependencies`، `get_dependents`، `suggest_file_location`، `validate_changes`، `get_index_status`
- **ابزارهای تخصصی اضافی (فعال در حالت پیش‌فرض `all`)**: `get_workspace_packages`، `get_frameworks`، `get_rules`، `get_symbol`، `get_module_context`، `analyze_impact`، `get_dependency_path`، `get_baseline_status`، `get_similar_modules`، `get_cache_status`

ابزارهای پرحجم از `detail: "compact" | "standard" | "detailed"` (پیش‌فرض `"standard"`) پشتیبانی می‌کنند و ابزارهای متکی به نشست در صورت ارسال `_meta.progressToken` اعلان‌های استاندارد `notifications/progress` را به‌صورت صعودی ارسال می‌کنند. جزئیات بیشتر در [docs/MCP_SPEC.md](docs/MCP_SPEC.md).

> **نکته درباره نوشتن داخلی کش در MCP**: تمام ۲۱ ابزار دارای `readOnlyHint: true` هستند، ابزار حذف کش یا دستکاری کد در MCP وجود ندارد و هیچ سورس/کانفیگی تغییر نمی‌کند؛ اما اجرای ابزارهای تحلیلی از طریق `AnalysisSession` ممکن است نسل جدید کش را در `.archweave/cache/` بنویسد. ابزارهای `get_index_status` و `get_cache_status` بدون نوشتن یا تغییر فایل، وضعیت کش را گزارش می‌کنند.

---

## پکیج‌های مونوریپو (`npm`: [`@archweave`](https://www.npmjs.com/org/archweave))

| پکیج | مسیر | لینک npm | نقش |
| --- | --- | --- | --- |
| `@archweave/core` | [packages/core](packages/core) | [npm](https://www.npmjs.com/package/@archweave/core) | هسته کشف، گراف، موتور قوانین، Baseline، کانتکست، تغییرات گیت، `AnalysisSession`، کش پایدار و خروجی گراف HTML (مستقل از CLI و آداپترها) |
| `@archweave/language-adapters` | [packages/language-adapters](packages/language-adapters) | [npm](https://www.npmjs.com/package/@archweave/language-adapters) | آداپترهای JS/TS و رجیستری پیش‌فرض آداپترها |
| `@archweave/framework-adapters` | [packages/framework-adapters](packages/framework-adapters) | [npm](https://www.npmjs.com/package/@archweave/framework-adapters) | تشخیص فریم‌ورک‌ها (Detection-only) و قرارداد ثبت قوانین |
| `@archweave/cli` | [packages/cli](packages/cli) | [npm](https://www.npmjs.com/package/@archweave/cli) | رابط خط فرمان (`archweave`) و خروجی‌های متنی / JSON / HTML |
| `@archweave/mcp` | [packages/mcp](packages/mcp) | [npm](https://www.npmjs.com/package/@archweave/mcp) | سرور فقط‌خواندنی MCP روی `stdio` (`archweave-mcp`) با برش محدود و پنهان‌سازی مسیرهای حساس |

---

## بنچمارک‌ها و تایید محلی

نتایج تایید کامل محلی روی Windows x64 / Node `v22.18.0` / pnpm `10.15.1`:

</div>

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm typecheck
pnpm lint        # بررسی Biome روی ۲۰۰ فایل: ۰ خطا و ۰ هشدار
pnpm test        # ۴۲ فایل تست (۲۲۱ تست) با موفقیت پاس شد
node packages/cli/dist/index.js check
```

<div dir="rtl">

### خلاصه بنچمارک بهره‌وری توکن MCP و بازیابی کانتکست (فاز ۵)
اندازه‌گیری‌شده روی Windows x64 / Node `v22.18.0` با ورک‌اسپیس ۱۵-فایلی ([docs/BENCHMARKS.md](docs/BENCHMARKS.md)؛ شمارش توکن بر اساس تقریب `Math.ceil(chars / 4)` است، نه توکنایزر دقیق مدل):

- **خروجی‌های MCP (مجموعه ۲۲ فراخوانی)**: از `75,957 B` (`~18,999` توکن تقریبی، `160,110 B` wire) در خط‌پایه پیش از فاز ۵ به **`38,306 B`** (`~9,584`، **`-49.6%`**) در حالت پیش‌فرض `standard-all` و **`23,829 B`** (`~5,965`، **`-68.6%`**) در حالت `compact-all` کاهش یافت. همچنین `--tool-profile core` تعاریف ابزار را از ۲۱ (`11,167 B`) به ۱۱ (`6,303 B`، **`-44.2%`** نسبت به `11,293 B`) کاهش می‌دهد.
- **بازیابی کانتکست (`tasks.json`, `k=5`)**: `recall@5` از `0.917` به **`1.000`** (`precision@5`: از `0.600` به **`0.667`**) ارتقا یافت و `profile-compact` میانگین حجم را به **`2,448 B`** (`~612` توکن تقریبی، `-58.3%`) رساند؛ در ۷ سناریوی واقعی‌تر (`realistic-tasks.json`) نیز `profile-standard` به **`recall@5 = 1.000`** رسید.

<div dir="rtl">

### خلاصه بنچمارک بین‌پردازشی کش پایدار (فاز ۴.۴)
اندازه‌گیری‌شده در پردازش‌های جداگانه سیستم‌عامل روی ورک‌اسپیس مصنوعی ۸-پکیجی با ۱۲۰ و ۱٬۰۰۰ فایل سورس (۳ دور تکرار، هم‌ارزی کامل `equivalentToFullAnalysis: true` در تمام ۵ سناریو تایید شد — جزئیات کامل در [measurement-phase44-win32.json](benchmarks/persistent-cache/measurement-phase44-win32.json)):

| تعداد فایل | سناریو | میانه زمان نشست | ورودی reuse شده | ورودی باطل‌شده | ورودی بازمحاسبه‌شده | اندازه کش |
| --- | --- | --- | --- | --- | --- | --- |
| **۱۲۰ فایل** | اجرای سرد بدون کش (`disabled`) | `447.26 ms` | `0` | `0` | `120` | `0 B` |
| **۱۲۰ فایل** | کش پایدار معتبر (`hit`) | `457.87 ms` | `173` | `0` | `173` | `115,985 B` |
| **۱۲۰ فایل** | ابطال جزئی پس از ویرایش (`partial-hit`) | `537.96 ms` | `159` | `14` | `173` | `231,603 B` |
| **۱٬۰۰۰ فایل** | اجرای سرد بدون کش (`disabled`) | `2,216.58 ms` | `0` | `0` | `1,000` | `0 B` |
| **۱٬۰۰۰ فایل** | کش پایدار معتبر (`hit`) | `2,359.89 ms` | `1,053` | `0` | `1,053` | `870,953 B` |
| **۱٬۰۰۰ فایل** | ابطال جزئی پس از ویرایش (`partial-hit`) | `2,284.05 ms` | `929` | `124` | `1,053` | `1,741,539 B` |

> **تفسیر صادقانه بنچمارک**: چون مدل `recompute-semantic-and-architecture` در هر پردازش جدید برای جلوگیری از فریب کش، کامپایل TypeScript، روابط معنایی و قوانین را دوباره محاسبه می‌کند، زمان اجرای با کش گرم نزدیک به اجرای سرد می‌ماند و در عوض دوباره از کشف، ساختار ورک‌اسپیس، نگاشت `tsconfig` و اعتبارسنجی ورودی‌ها استفاده می‌کند. این اعداد بنچمارک مصنوعی هستند و ادعای افزایش سرعت عمومی در پروژه‌های واقعی نیستند.

---

## محدودیت‌های شناخته‌شده

- **پشتیبانی اختصاصی فریم‌ورک‌ها پیش از `v1.0.0` کامل نیست**: React، Next.js، Vue.js، Nuxt، NestJS و Angular فعلاً فقط شناسایی می‌شوند؛ پارس فایل‌های `.vue` و تحلیل قوانین اختصاصی هر فریم‌ورک هنوز پیاده‌سازی نشده است.
- **بازاستفاده پایدار تحلیل معنایی بین پردازش‌ها وجود ندارد**: تحلیل معنایی، گراف و قوانین بین دو پردازش جدا از دیسک خوانده نمی‌شوند و دوباره روی سورس زنده اجرا می‌شوند.
- **راستی‌آزمایی نقطه‌ای (Point-in-time)**: بررسی تازگی با محدودیت `2 MiB` برای هر فایل، `100,000` ورودی، عمق `64` و بودجه `256 MiB` انجام می‌شود و قفل اتمیک سیستم‌عامل نیست.
- **بررسی گیت روی working tree فعلی**: فلگ‌های `--changed`/`--staged`/`--base` فقط لیست فایل‌ها را از گیت می‌گیرند، اما تحلیل روی وضعیت فعلی دیسک انجام می‌شود.
- **امکانات پیاده‌سازی‌نشده**: دستورات CLI برای `snapshot` و `drift`، حالت `watch` و `Studio` هنوز پیاده‌سازی نشده‌اند.

---

## مستندات و ADRها

- **وضعیت و معماری کلی**: [Implementation Status](IMPLEMENTATION_STATUS.md) · [Roadmap](docs/ROADMAP.md) · [Product](docs/PRODUCT.md) · [Architecture](docs/ARCHITECTURE.md) · [Specification](docs/SPECIFICATION.md)
- **راهنماهای فنی**: [CLI Spec](docs/CLI_SPEC.md) · [Configuration](docs/CONFIGURATION.md) · [Rule Engine](docs/RULE_ENGINE.md) · [Graph Schema](docs/GRAPH_SCHEMA.md) · [Plugin & Adapter API](docs/PLUGIN_API.md)
- **امنیت، ایجنت و تست**: [Security](docs/SECURITY.md) · [MCP Spec](docs/MCP_SPEC.md) · [Context Retrieval](docs/CONTEXT.md) · [Agent Workflows](docs/AGENTS.md) · [Testing](docs/TESTING.md) · [Benchmarks](docs/BENCHMARKS.md)
- **تصمیمات معماری (ADR)**:
  - [0001 Adapter Boundary](docs/adr/0001-adapter-boundary.md)
  - [0002 Workspace Evidence](docs/adr/0002-workspace-evidence.md)
  - [0003 Architecture Enforcement & Baselines](docs/adr/0003-architecture-enforcement-and-baselines.md)
  - [0004 Agent Intelligence](docs/adr/0004-agent-intelligence.md)
  - [0005 Analysis Inputs](docs/adr/0005-analysis-inputs.md)
  - [0006 Persistent Analysis Cache](docs/adr/0006-persistent-analysis-cache.md)

منتشرشده تحت مجوز [MIT License](LICENSE).

</div>
